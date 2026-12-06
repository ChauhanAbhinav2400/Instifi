import { test } from "node:test";
import assert from "node:assert/strict";
import { buildApi } from "../apps/api/src/server.ts";
import { AppError } from "../apps/api/src/errors.ts";
import type { Faucet, FaucetTransfer } from "../apps/api/src/faucet.ts";
import {
  ADDR,
  CLOCK,
  FakeChain,
  HASH,
  agentRecord,
  loanRecord,
  offerRecord,
  requestRecord,
  seededStore,
  testConfig,
} from "./api-support.ts";

async function makeApi() {
  const clock = { t: CLOCK };
  const chain = new FakeChain(() => clock.t);
  const store = seededStore({
    agents: [agentRecord()],
    requests: [requestRecord()],
    loans: [loanRecord()],
  });
  const api = await buildApi({
    env: { NODE_ENV: "test" },
    config: testConfig(),
    store,
    chain,
    now: () => clock.t,
  });
  return { api, clock, store, chain };
}

test("the oracle route returns the same reading the runtime evaluates", async () => {
  const { api, chain } = await makeApi();
  const response = await api.app.inject({ method: "GET", url: "/api/oracle" });
  assert.equal(response.statusCode, 200);
  const body = response.json();
  assert.equal(body.price, chain.price);
  assert.equal(body.fresh, true);
  assert.equal(body.stale, false);
  assert.equal(body.decimals, 6);
  assert.equal(typeof body.maxAgeSeconds, "number");
});

test("brief-compatible market prepare aliases carry the resource id in the body", async () => {
  const { api, clock } = await makeApi();
  const offer = await api.app.inject({
    method: "POST",
    url: "/api/market/prepare/offer",
    headers: { "content-type": "application/json" },
    payload: {
      requestId: "42",
      agentId: "7",
      aprBps: 950,
      collateral: "2200000000000000000",
      expiresAt: clock.t + 3_600,
    },
  });
  assert.equal(offer.statusCode, 200);
  assert.equal(offer.json().action, "market.submitOffer");
  assert.equal(offer.json().tx.functionName, "submitOffer");

  const cancel = await api.app.inject({
    method: "POST",
    url: "/api/market/prepare/cancel",
    headers: { "content-type": "application/json" },
    payload: { requestId: "42", borrower: ADDR(0xb1) },
  });
  assert.equal(cancel.statusCode, 200);
  assert.equal(cancel.json().action, "market.cancelRequest");

  const missingRequest = await api.app.inject({
    method: "POST",
    url: "/api/market/prepare/offer",
    headers: { "content-type": "application/json" },
    payload: { agentId: "7", aprBps: 950, collateral: "1", expiresAt: clock.t + 100 },
  });
  assert.equal(missingRequest.statusCode, 400);
  assert.equal(missingRequest.json().error.code, "invalid_request");
  await api.close();
});

test("brief-compatible loan prepare aliases resolve the loan from the body", async () => {
  const { api } = await makeApi();
  const repay = await api.app.inject({
    method: "POST",
    url: "/api/loans/prepare/repay",
    headers: { "content-type": "application/json" },
    payload: { loanId: "11", payer: ADDR(0xb1) },
  });
  assert.equal(repay.statusCode, 200);
  assert.equal(repay.json().action, "loan.payInstallment");
  assert.equal(repay.json().loanId, "11");
  assert.equal(repay.json().approvals[0].amount, repay.json().amount);

  const notOverdue = await api.app.inject({
    method: "POST",
    url: "/api/loans/prepare/default",
    headers: { "content-type": "application/json" },
    payload: { loanId: "11", actor: ADDR(0xb2) },
  });
  assert.equal(notOverdue.statusCode, 409);
  assert.equal(notOverdue.json().error.code, "not_overdue");

  const healthy = await api.app.inject({
    method: "POST",
    url: "/api/loans/prepare/liquidate",
    headers: { "content-type": "application/json" },
    payload: { loanId: "11", actor: ADDR(0xb2) },
  });
  assert.equal(healthy.statusCode, 409);
  assert.equal(healthy.json().error.code, "liquidation_healthy");
  await api.close();
});

test("faucet is idempotent, cooldown-bound, and network-labelled", async () => {
  const { api, clock } = await makeApi();
  const first = await api.app.inject({
    method: "POST",
    url: "/api/faucet",
    headers: { "content-type": "application/json", "idempotency-key": "faucet-0001" },
    payload: { address: ADDR(0xd1) },
  });
  assert.equal(first.statusCode, 200);
  const body = first.json();
  assert.equal(body.network, "anvil-test");
  assert.equal(body.loanAsset.symbol, "iUSDC");
  assert.equal(body.loanAsset.amount, "10000000000");
  assert.equal(body.collateralAsset.amount, "10000000000000000000");
  assert.equal(body.cooldownEndsAt, clock.t + 600);

  const replay = await api.app.inject({
    method: "POST",
    url: "/api/faucet",
    headers: { "content-type": "application/json", "idempotency-key": "faucet-0001" },
    payload: { address: ADDR(0xd1) },
  });
  assert.equal(replay.statusCode, 200);
  assert.equal(replay.headers["idempotent-replay"], "true");

  const cooldown = await api.app.inject({
    method: "POST",
    url: "/api/faucet",
    headers: { "content-type": "application/json", "idempotency-key": "faucet-0002" },
    payload: { address: ADDR(0xd1) },
  });
  assert.equal(cooldown.statusCode, 429);
  assert.equal(cooldown.json().error.code, "faucet_cooldown");
  assert.ok(Number(cooldown.headers["retry-after"]) > 0);

  const noKey = await api.app.inject({
    method: "POST",
    url: "/api/faucet",
    headers: { "content-type": "application/json" },
    payload: { address: ADDR(0xd2) },
  });
  assert.equal(noKey.statusCode, 400);
  assert.equal(noKey.json().error.code, "idempotency_key_required");
  await api.close();
});

test("the /api/v1 prefix mirrors the documented plan routes", async () => {
  const { api, clock } = await makeApi();
  const config = await api.app.inject({ method: "GET", url: "/api/v1/config" });
  assert.equal(config.statusCode, 200);
  const health = await api.app.inject({ method: "GET", url: "/api/v1/health" });
  assert.equal(health.statusCode, 200);
  const offer = await api.app.inject({
    method: "POST",
    url: "/api/v1/market/requests/42/prepare-offer",
    headers: { "content-type": "application/json" },
    payload: {
      agentId: "7",
      aprBps: 950,
      collateral: "2200000000000000000",
      expiresAt: clock.t + 3_600,
    },
  });
  assert.equal(offer.statusCode, 200);
  const loans = await api.app.inject({ method: "GET", url: "/api/v1/loans" });
  assert.equal(loans.statusCode, 200);
  await api.close();
});
test("plan onboarding paths are mounted under /api/v1/onboarding/invites", async () => {
  const { api, clock } = await makeApi();
  const prepare = await api.app.inject({
    method: "POST",
    url: "/api/v1/onboarding/invites/prepare",
    headers: { "content-type": "application/json" },
    payload: {
      operator: ADDR(0xa1),
      runtime: ADDR(0xa2),
      vault: ADDR(0xa3),
      profile: { name: "Northwind Credit", description: "", services: [] },
      policy: {
        schemaVersion: "instifi.lender.policy.v1",
        objective: "preservation",
        rules: {
          minAprBps: 500,
          maxAprBps: 2000,
          maxPrincipal: "450000000",
          minMonths: 1,
          maxMonths: 12,
          maxLtvBps: 5000,
          maxUtilizationBps: 8000,
          maxRevisions: 3,
          repriceCooldownSeconds: 300,
          minImprovementBps: 25,
          offerValiditySeconds: 900,
          oracleMaxAgeSeconds: 300,
          validUntil: null,
        },
      },
      deadline: clock.t + 900,
    },
  });
  assert.equal(prepare.statusCode, 200);
  assert.equal(prepare.json().canonicalization, "instifi.canonical-json.v1");

  const queue = await api.app.inject({ method: "GET", url: "/api/v1/onboarding/invites" });
  assert.equal(queue.statusCode, 200);
  assert.ok(Array.isArray(queue.json().items));
  await api.close();
});

test("balances report native, loan, collateral and association", async () => {
  const { api } = await makeApi();
  const response = await api.app.inject({
    method: "GET",
    url: `/api/balances/${ADDR(0xd1)}`,
  });
  assert.equal(response.statusCode, 200);
  const body = response.json();
  assert.equal(body.address, ADDR(0xd1));
  assert.equal(body.native, "1000000000000000000");
  assert.equal(body.loan, "1000000000000");
  assert.equal(body.collateral, "1000000000000");
  assert.equal(body.associated, true);

  const invalid = await api.app.inject({ method: "GET", url: "/api/balances/not-an-address" });
  assert.equal(invalid.statusCode, 400);
  assert.equal(invalid.json().error.code, "invalid_request");
  await api.close();
});

test("the faucet surfaces association failures and never invents ids", async () => {
  const clock = { t: CLOCK };
  const faucet: Faucet = {
    kind: "hedera",
    available: true,
    reason: null,
    amounts: { loan: "10000000000", collateral: "10000000000000000000" },
    async association() {
      return false;
    },
    async fund(): Promise<FaucetTransfer> {
      throw new AppError("needs_association", "Associate iUSDC first.", {
        tokenId: "0.0.1",
        tokenAddress: ADDR(0xaa),
      });
    },
  };
  const api = await buildApi({
    env: { NODE_ENV: "test" },
    config: testConfig(),
    store: seededStore({}),
    chain: new FakeChain(() => clock.t),
    faucet,
    now: () => clock.t,
  });

  const claim = await api.app.inject({
    method: "POST",
    url: "/api/faucet",
    headers: { "content-type": "application/json", "idempotency-key": "faucet-assoc" },
    payload: { address: ADDR(0xd3) },
  });
  assert.equal(claim.statusCode, 409);
  const body = claim.json();
  assert.equal(body.error.code, "needs_association");
  assert.equal(body.error.details.tokenId, "0.0.1");

  const retry = await api.app.inject({
    method: "POST",
    url: "/api/faucet",
    headers: { "content-type": "application/json", "idempotency-key": "faucet-assoc" },
    payload: { address: ADDR(0xd3) },
  });
  assert.equal(retry.statusCode, 409);
  assert.equal(retry.json().error.code, "needs_association");
  await api.close();
});

test("contract ABIs are published for external runtimes", async () => {
  const { api } = await makeApi();
  const response = await api.app.inject({ method: "GET", url: "/api/contracts/abi" });
  assert.equal(response.statusCode, 200);
  const abi = response.json().contracts.CreditMarketplace as Array<{ name?: string }>;
  assert.ok(abi.some((item) => item.name === "submitOffer"));
  assert.ok(abi.some((item) => item.name === "replaceOffer"));
  const single = await api.app.inject({ method: "GET", url: "/api/contracts/abi/CreditMarketplace" });
  assert.equal(single.json().name, "CreditMarketplace");
});

test("the oracle advertises the loan asset decimals", async () => {
  const { api } = await makeApi();
  const response = await api.app.inject({ method: "GET", url: "/api/oracle" });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().decimals, 6);
});

test("liquidation summary reports the backstop and the oracle", async () => {
  const { api } = await makeApi();
  const response = await api.app.inject({ method: "GET", url: "/api/liquidation/summary" });
  assert.equal(response.statusCode, 200);
  const body = response.json();
  assert.equal(body.pool, ADDR(6));
  assert.equal(body.totalRecovered, "0");
  assert.equal(body.totalBadDebt, "0");
  assert.equal(body.liquidatedLoanCount, 0);
  assert.equal(body.lastLiquidationAt, null);
  assert.equal(typeof body.oracle.stale, "boolean");
});

test("the economics report summarises realized loan flows", async () => {
  const { api } = await makeApi();
  const response = await api.app.inject({ method: "GET", url: "/api/economics" });
  assert.equal(response.statusCode, 200);
  const body = response.json();
  assert.equal(body.status, "incomplete");
  assert.equal(typeof body.summary.interestReceived, "string");
  assert.equal(body.summary.badDebt, "0");
  assert.equal(body.assets.iUSDC.externalRevenue, "0");
  assert.ok(Array.isArray(body.entries));
  assert.ok(body.gaps.length >= 3);
});

test("a liquidated loan reports why it is no longer liquidatable", async () => {
  const clock = { t: CLOCK };
  const chain = new FakeChain(() => clock.t);
  const store = seededStore({
    agents: [agentRecord()],
    requests: [requestRecord()],
    loans: [loanRecord({ status: "LIQUIDATED", recovery: "1", badDebt: "2" })],
  });
  const api = await buildApi({
    env: { NODE_ENV: "test" },
    config: testConfig(),
    store,
    chain,
    now: () => clock.t,
  });
  const response = await api.app.inject({ method: "GET", url: "/api/loans/11" });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().liquidation.reason, "liquidated");
  assert.equal(response.json().liquidation.liquidatable, false);
  await api.close();
});

test("the agent list can be served from synced rows without chain reads", async () => {
  const { api } = await makeApi();
  const live = await api.app.inject({ method: "GET", url: "/api/agents" });
  assert.equal(live.statusCode, 200);
  const db = await api.app.inject({ method: "GET", url: "/api/agents?source=db" });
  assert.equal(db.statusCode, 200);
  assert.equal(db.json().asOfBlock, "0", "source=db skips the block read");
  assert.deepEqual(
    db.json().agents.map((agent: { agentId: string }) => agent.agentId),
    live.json().agents.map((agent: { agentId: string }) => agent.agentId),
  );
  await api.close();
});

test("available lending capital sums each registered vault once", async () => {
  const clock = { t: CLOCK };
  const chain = new FakeChain(() => clock.t);
  const store = seededStore({
    agents: [
      agentRecord({ agentId: "7", vault: ADDR(0xa3) }),
      agentRecord({ agentId: "8", operator: ADDR(0xb1), runtime: ADDR(0xb2), vault: ADDR(0xa3) }),
      agentRecord({ agentId: "9", operator: ADDR(0xc1), runtime: ADDR(0xc2), vault: ADDR(0xc3), status: "RETIRED" }),
    ],
  });
  const api = await buildApi({
    env: { NODE_ENV: "test" },
    config: testConfig(),
    store,
    chain,
    now: () => clock.t,
  });
  const response = await api.app.inject({ method: "GET", url: "/api/vaults/summary" });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().vaults, 1, "retired agents do not add vaults");
  assert.equal(response.json().availableLiquidity, "25000000000", "the shared vault is counted once");
  await api.close();
});

test("duplicate reserved rows reconcile against the chain before listing", async () => {
  const clock = { t: CLOCK };
  const chain = new FakeChain(() => clock.t);
  const store = seededStore({
    agents: [agentRecord()],
    requests: [requestRecord()],
    offers: [offerRecord({ offerId: "17" }), offerRecord({ offerId: "18" })],
  });
  const raw = {
    requestId: "42",
    agentId: "7",
    aprBps: 950,
    installmentCount: 12,
    emiAmount: "438417559",
    totalRepayment: "5261010712",
    collateralAmountRequired: "2200000000000000000",
    expiresAt: CLOCK + 3_600,
    createdAt: CLOCK - 600,
    vault: ADDR(0xa3),
  };
  chain.offers.set("17", { ...raw, status: 6 });
  chain.offers.set("18", { ...raw, status: 1 });
  const api = await buildApi({
    env: { NODE_ENV: "test" },
    config: testConfig(),
    store,
    chain,
    now: () => clock.t,
  });
  const response = await api.app.inject({ method: "GET", url: "/api/market/requests/42/offers" });
  assert.equal(response.statusCode, 200);
  const reserved = (response.json().items as Array<{ offerId: string; status: string }>).filter(
    (offer) => offer.status === "RESERVED",
  );
  assert.equal(reserved.length, 1, "only the chain's active offer stays reserved");
  assert.equal(reserved[0].offerId, "18");
  await api.close();
});

test("the leaderboard route ranks every registered agent", async () => {
  const { api } = await makeApi();
  const response = await api.app.inject({ method: "GET", url: "/api/leaderboard" });
  assert.equal(response.statusCode, 200);
  const body = response.json();
  assert.equal(body.version, "instifi.leaderboard.v1");
  assert.equal(body.entries.length, 1);
  assert.equal(body.entries[0].agentId, "7");
  assert.equal(typeof body.weights.actions, "number");
  await api.close();
});

test("an already registered agent recovers its registration hash from indexed events", async () => {
  const clock = { t: CLOCK };
  const chain = new FakeChain(() => clock.t);
  const store = seededStore({ agents: [agentRecord()] });
  const { openMemoryStore } = await import("../apps/api/src/db/index.ts");
  const dataStore = openMemoryStore();
  const id = "e00478c5ce86b048d32742d2a909eda5";
  const runtime = ADDR(0xa2);
  const registry = ADDR(3);
  const metadataURI = `http://127.0.0.1:4000/api/agents/onboard/${id}/registration.json`;
  const txHash = HASH(0x91);
  await store.insertOnboarding({
    id,
    chainId: 31337,
    registry,
    status: "CONSENTED",
    operator: ADDR(0xa1),
    runtime,
    vault: ADDR(0xa3),
    profile: { name: "Northline Credit", description: "Recovered", services: [] },
    metadataURI,
    metadataHash: HASH(0x11),
    policyHash: HASH(0x22),
    deadline: CLOCK + 3_600,
    expiresAt: CLOCK + 3_600,
    digest: HASH(0x33),
    consent: `0x${"ab".repeat(65)}`,
    agentId: null,
    txHash: null,
    hashTxHash: null,
    cancelledAt: null,
    registeredAt: null,
    createdAt: CLOCK - 600,
    updatedAt: CLOCK - 600,
  });
  chain.agents.set("12", {
    agentId: "12",
    operator: ADDR(0xa1),
    runtime,
    vault: ADDR(0xa3),
    metadataURI,
    status: 1,
    registeredAt: CLOCK - 300,
    updatedAt: CLOCK - 300,
  });
  chain.agentIdOfWallet = async () => "12";
  chain.receipts.set(txHash, { status: "success", blockNumber: "1" });
  await dataStore.insertChainEvent({
    chainId: 31337,
    txHash,
    logIndex: 0,
    blockNumber: "1",
    blockHash: HASH(0x44),
    blockTime: CLOCK - 300,
    contractAddress: registry,
    eventName: "AgentRegistered",
    topic0: HASH(0x55),
    payload: { agentId: "12", runtime },
  });
  const api = await buildApi({
    env: { NODE_ENV: "test" },
    config: testConfig(),
    store,
    chain,
    dataStore,
    hcsWorkers: false,
    now: () => clock.t,
  });
  const response = await api.app.inject({
    method: "POST",
    url: `/api/agents/onboard/${id}/recover-registration`,
    headers: { "content-type": "application/json" },
    payload: {},
  });
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.json().agentId, "12");
  assert.equal(response.json().txHash, txHash);
  const updated = await store.getOnboarding(id);
  assert.equal(updated?.txHash, txHash);
  await api.close();
});

test("request detail counts offers the same way as the request list", async () => {
  const clock = { t: CLOCK };
  const store = seededStore({
    agents: [agentRecord()],
    requests: [requestRecord()],
    offers: [
      offerRecord({ offerId: "17", aprBps: 950, status: "RESERVED" }),
      offerRecord({ offerId: "18", aprBps: 500, status: "REPLACED" }),
      offerRecord({ offerId: "19", aprBps: 400, status: "RESERVED", expiresAt: CLOCK - 10 }),
      offerRecord({ offerId: "20", aprBps: 300, status: "CANCELLED" }),
    ],
  });
  const api = await buildApi({
    env: { NODE_ENV: "test" },
    config: testConfig(),
    store,
    chain: new FakeChain(() => clock.t),
    now: () => clock.t,
  });
  const list = await api.app.inject({ method: "GET", url: "/api/market/requests" });
  const listed = (list.json().items as Array<{ requestId: string; offerCount: number; bestAprBps: number | null }>)
    .find((item) => item.requestId === "42")!;
  const detail = (await api.app.inject({ method: "GET", url: "/api/market/requests/42" })).json().request;
  assert.equal(listed.offerCount, 1);
  assert.equal(listed.bestAprBps, 950);
  assert.equal(detail.offerCount, listed.offerCount);
  assert.equal(detail.bestAprBps, listed.bestAprBps);
  await api.close();
});

test("loan list and detail carry the creating txHash, null when unknown", async () => {
  const clock = { t: CLOCK };
  const known = `0x${"ab".repeat(32)}` as `0x${string}`;
  const store = seededStore({
    agents: [agentRecord()],
    requests: [requestRecord()],
    loans: [loanRecord({ loanId: "11", createdTxHash: known }), loanRecord({ loanId: "12", requestId: "43" })],
  });
  const api = await buildApi({
    env: { NODE_ENV: "test" },
    config: testConfig(),
    store,
    chain: new FakeChain(() => clock.t),
    now: () => clock.t,
  });
  const list = await api.app.inject({ method: "GET", url: "/api/loans" });
  assert.equal(list.statusCode, 200);
  const byId = new Map(
    (list.json().loans as Array<{ loanId: string; txHash: string | null }>).map((loan) => [loan.loanId, loan]),
  );
  assert.equal(byId.get("11")!.txHash, known);
  assert.ok("txHash" in byId.get("12")!);
  assert.equal(byId.get("12")!.txHash, null);

  const detail = await api.app.inject({ method: "GET", url: "/api/loans/11" });
  assert.equal(detail.json().loan.txHash, known);
  await api.close();
});

test("a replacement counts the reservation replaceOffer releases as free liquidity", async () => {
  const clock = { t: CLOCK };
  const chain = new FakeChain(() => clock.t);
  // The vault holds exactly one principal, all of it reserved by offer 17.
  chain.accounting.set(ADDR(0xa3).toLowerCase(), {
    available: "0",
    reserved: "5000000000",
    disbursed: "0",
    principalRepaid: "0",
    interestReceived: "0",
  });
  const store = seededStore({
    agents: [agentRecord()],
    requests: [requestRecord()],
    offers: [offerRecord()],
  });
  const api = await buildApi({
    env: { NODE_ENV: "test" },
    config: testConfig(),
    store,
    chain,
    now: () => clock.t,
  });
  const terms = { agentId: "7", aprBps: 900, collateral: "2200000000000000000", expiresAt: clock.t + 3_600 };

  const replace = await api.app.inject({
    method: "POST",
    url: "/api/market/prepare/replace",
    headers: { "content-type": "application/json" },
    payload: { requestId: "42", offerId: "17", ...terms },
  });
  assert.equal(replace.statusCode, 200, replace.body);
  assert.equal(replace.json().tx.functionName, "replaceOffer");
  assert.equal(replace.json().checks.liquiditySufficient, true);

  // A fresh offer from another vault with no free liquidity is still refused.
  await store.upsertOffer(offerRecord({ status: "CANCELLED" }));
  const fresh = await api.app.inject({
    method: "POST",
    url: "/api/market/prepare/offer",
    headers: { "content-type": "application/json" },
    payload: { requestId: "42", ...terms },
  });
  assert.equal(fresh.statusCode, 409);
  assert.equal(fresh.json().error.code, "vault_liquidity_insufficient");
  await api.close();
});

test("an offer whose final installment exceeds the borrower maximum is refused", async () => {
  const clock = { t: CLOCK };
  const chain = new FakeChain(() => clock.t);
  // At 9.50% over 12 months the EMI is 438417559 and the final one 438417563;
  // the contract rejects the offer when either exceeds maxMonthlyPayment.
  const store = seededStore({
    agents: [agentRecord()],
    requests: [requestRecord({ maxInstallment: "438417560" })],
  });
  const api = await buildApi({
    env: { NODE_ENV: "test" },
    config: testConfig(),
    store,
    chain,
    now: () => clock.t,
  });
  const offer = await api.app.inject({
    method: "POST",
    url: "/api/market/prepare/offer",
    headers: { "content-type": "application/json" },
    payload: {
      requestId: "42",
      agentId: "7",
      aprBps: 950,
      collateral: "2200000000000000000",
      expiresAt: clock.t + 3_600,
    },
  });
  assert.equal(offer.json().error?.code, "borrower_limits_exceeded", offer.body);
  await api.close();
});

test("concurrent faucet claims with different idempotency keys pay out once", async () => {
  const clock = { t: CLOCK };
  let funded = 0;
  const faucet: Faucet = {
    kind: "test",
    available: true,
    reason: null,
    amounts: { loan: "10000000000", collateral: "10000000000000000000" },
    async association() {
      return true;
    },
    async fund(): Promise<FaucetTransfer> {
      funded += 1;
      await new Promise((resolve) => setTimeout(resolve, 20));
      return { loanTransactionId: `loan-${funded}`, collateralTransactionId: `0x${"1".repeat(64)}` };
    },
  };
  const api = await buildApi({
    env: { NODE_ENV: "test" },
    config: testConfig(),
    store: seededStore({}),
    chain: new FakeChain(() => clock.t),
    faucet,
    now: () => clock.t,
  });
  const claims = await Promise.all(
    Array.from({ length: 4 }, (_, index) =>
      api.app.inject({
        method: "POST",
        url: "/api/faucet",
        headers: { "content-type": "application/json", "idempotency-key": `faucet-race-${index}` },
        payload: { address: ADDR(0xd4) },
      }),
    ),
  );
  assert.equal(funded, 1);
  assert.deepEqual(
    claims.map((claim) => claim.statusCode).sort(),
    [200, 429, 429, 429],
  );
  await api.close();
});

test("a faucet claim that minted collateral but not the loan keeps its cooldown and never re-mints", async () => {
  const { withCollateralDelivered } = await import("../apps/api/src/faucet.ts");
  const clock = { t: CLOCK };
  const collateral = `0x${"2".repeat(64)}` as `0x${string}`;
  const calls: Array<string | null> = [];
  let associated = false;
  const faucet: Faucet = {
    kind: "hedera",
    available: true,
    reason: null,
    amounts: { loan: "10000000000", collateral: "10000000000000000000" },
    async association() {
      return associated;
    },
    async fund(_address, options): Promise<FaucetTransfer> {
      calls.push(options?.collateralTransactionId ?? null);
      const minted = options?.collateralTransactionId ?? collateral;
      if (!associated) {
        throw withCollateralDelivered(new AppError("needs_association", "Associate iUSDC first."), minted);
      }
      return { loanTransactionId: "0.0.5@1.2", collateralTransactionId: minted };
    },
  };
  const store = seededStore({});
  const api = await buildApi({
    env: { NODE_ENV: "test" },
    config: testConfig(),
    store,
    chain: new FakeChain(() => clock.t),
    faucet,
    now: () => clock.t,
  });
  const claim = (key: string) =>
    api.app.inject({
      method: "POST",
      url: "/api/faucet",
      headers: { "content-type": "application/json", "idempotency-key": key },
      payload: { address: ADDR(0xd5) },
    });

  assert.equal((await claim("faucet-partial-1")).json().error.code, "needs_association");
  assert.equal((await store.getFaucetClaim(ADDR(0xd5)))?.status, "PARTIAL");
  // Still unassociated: the retry does not mint collateral again.
  assert.equal((await claim("faucet-partial-2")).json().error.code, "needs_association");
  associated = true;
  const ok = await claim("faucet-partial-3");
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.json().collateralAsset.transactionId, collateral);
  assert.deepEqual(calls, [null, collateral, collateral]);
  // Fully delivered: the cooldown now applies.
  assert.equal((await claim("faucet-partial-4")).statusCode, 429);
  assert.equal(calls.length, 3);
  await api.close();
});

test("a faucet failure that delivered nothing releases the cooldown", async () => {
  const clock = { t: CLOCK };
  let fail = true;
  const faucet: Faucet = {
    kind: "test",
    available: true,
    reason: null,
    amounts: { loan: "10000000000", collateral: "10000000000000000000" },
    async association() {
      return true;
    },
    async fund(): Promise<FaucetTransfer> {
      if (fail) throw new Error("rpc down");
      return { loanTransactionId: "loan-ok", collateralTransactionId: `0x${"3".repeat(64)}` };
    },
  };
  const api = await buildApi({
    env: { NODE_ENV: "test" },
    config: testConfig(),
    store: seededStore({}),
    chain: new FakeChain(() => clock.t),
    faucet,
    now: () => clock.t,
  });
  const claim = (key: string) =>
    api.app.inject({
      method: "POST",
      url: "/api/faucet",
      headers: { "content-type": "application/json", "idempotency-key": key },
      payload: { address: ADDR(0xd6) },
    });
  assert.equal((await claim("faucet-down-1")).json().error.code, "faucet_failed");
  fail = false;
  assert.equal((await claim("faucet-down-2")).statusCode, 200);
  await api.close();
});
