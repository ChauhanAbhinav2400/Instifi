import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeAbiParameters, encodeEventTopics, type Log } from "viem";
import { buildApi } from "../apps/api/src/server.ts";
import { syncFromChain } from "../apps/api/src/sync.ts";
import { EVENT_ABIS } from "../apps/api/src/indexer/abis.ts";
import { ADDR, CLOCK, FakeChain, HASH, seededStore, testConfig } from "./api-support.ts";

/**
 * After a borrower pays an installment the console refetches immediately. The
 * background sync runs every 15 s, so without /sync/tx the loan card kept the
 * old paid count (the "progress bar is not responding" report).
 */
function chainWithLoan() {
  const chain = new FakeChain(() => CLOCK);
  chain.requests.set("1", {
    borrower: ADDR(0xb1),
    principal: "1000000000",
    durationMonths: 6,
    maxAprBps: 1000,
    maxMonthlyPayment: "200000000",
    maxCollateralAmount: "2000000000000000000",
    createdAt: CLOCK,
    expiresAt: CLOCK + 3_600,
    status: 2,
    loanId: 1,
  });
  chain.loans.set("1", {
    requestId: "1",
    borrower: ADDR(0xb1),
    vault: ADDR(0xa3),
    principal: "1000000000",
    aprBps: 900,
    installmentCount: 6,
    collateralAmount: "1800000000000000000",
    startedAt: CLOCK,
    paid: "0",
    paidCount: 0,
    principalPaid: "0",
    interestPaid: "0",
    status: 1,
    totalRepayment: "1044000000",
  });
  return chain;
}

function installmentPaidLog(loanId: bigint, loanContract: `0x${string}`, txHash: `0x${string}`): Log {
  const abi = EVENT_ABIS.InstallmentLoan as never;
  const topics = encodeEventTopics({ abi, eventName: "InstallmentPaid", args: { loanId } } as never);
  const data = encodeAbiParameters(
    [{ type: "uint32" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint64" }],
    [1, 174_000_000n, 166_000_000n, 8_000_000n, BigInt(CLOCK + 60)],
  );
  return {
    address: loanContract,
    topics: topics as never,
    data,
    blockNumber: 10n,
    blockHash: HASH(9),
    transactionHash: txHash,
    transactionIndex: 0,
    logIndex: 0,
    removed: false,
  } as Log;
}

async function api(chain: FakeChain) {
  return buildApi({
    env: { NODE_ENV: "test" },
    config: testConfig(),
    store: seededStore({}),
    chain,
    chainSync: false,
    hcsWorkers: false,
    now: () => CLOCK,
  });
}

test("POST /sync/tx re-reads the loan named in the receipt", async () => {
  const chain = chainWithLoan();
  const server = await api(chain);
  await syncFromChain(server.ctx);
  assert.equal((await server.ctx.store.getLoan("1"))?.paidCount, 0);

  // The installment lands on chain; the store still holds the old row.
  chain.loans.set("1", { ...chain.loans.get("1")!, paid: "174000000", paidCount: 1 });
  const txHash = HASH(0x51);
  const loanContract = server.ctx.config.contracts.InstallmentLoan as `0x${string}`;
  chain.receipts.set(txHash.toLowerCase(), {
    status: "success",
    blockNumber: "10",
    logs: [installmentPaidLog(1n, loanContract, txHash)],
  });

  const response = await server.app.inject({
    method: "POST",
    url: "/api/sync/tx",
    headers: { "idempotency-key": "sync-1" },
    payload: { hash: txHash },
  });
  assert.equal(response.statusCode, 200, response.body);
  const body = response.json();
  assert.equal(body.status, "success");
  assert.deepEqual(body.loans, ["1"]);
  assert.ok(body.requests.includes("1"), "the loan's request is refreshed too");
  assert.ok(body.kinds.includes("loans"));
  assert.equal((await server.ctx.store.getLoan("1"))?.paidCount, 1);

  await server.close();
});

test("POST /sync/tx answers 202 while the receipt is unknown", async () => {
  const server = await api(chainWithLoan());
  const response = await server.app.inject({
    method: "POST",
    url: "/api/sync/tx",
    headers: { "idempotency-key": "sync-2" },
    payload: { hash: HASH(0x52) },
  });
  assert.equal(response.statusCode, 202);
  assert.equal(response.json().status, "pending");
  await server.close();
});

test("POST /sync/tx rejects a malformed hash", async () => {
  const server = await api(chainWithLoan());
  const response = await server.app.inject({
    method: "POST",
    url: "/api/sync/tx",
    headers: { "idempotency-key": "sync-3" },
    payload: { hash: "0x1234" },
  });
  assert.equal(response.statusCode, 400);
  await server.close();
});

test("POST /sync/tx reads through the chain read cache", async () => {
  const { cachedChain } = await import("../apps/api/src/chain.ts");
  const fake = chainWithLoan();
  const chain = cachedChain(fake, 10_000);
  const server = await buildApi({
    env: { NODE_ENV: "test" },
    config: testConfig(),
    store: seededStore({}),
    chain,
    chainSync: false,
    hcsWorkers: false,
    now: () => CLOCK,
  });
  // A console poll (or the background sync) warms the cache with paidCount 0.
  await syncFromChain(server.ctx);
  assert.equal((await chain.getLoan("1"))?.paidCount, 0);

  fake.loans.set("1", { ...fake.loans.get("1")!, paid: "174000000", paidCount: 1 });
  assert.equal((await chain.getLoan("1"))?.paidCount, 0, "the cached read is still stale");
  const txHash = HASH(0x52);
  fake.receipts.set(txHash.toLowerCase(), {
    status: "success",
    blockNumber: "10",
    logs: [installmentPaidLog(1n, server.ctx.config.contracts.InstallmentLoan as `0x${string}`, txHash)],
  });
  const response = await server.app.inject({ method: "POST", url: "/api/sync/tx", payload: { hash: txHash } });
  assert.equal(response.statusCode, 200, response.body);
  assert.equal((await server.ctx.store.getLoan("1"))?.paidCount, 1);
  await server.close();
});
