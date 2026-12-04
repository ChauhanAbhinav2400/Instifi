import { test } from "node:test";
import assert from "node:assert/strict";
import { buildApi } from "../apps/api/src/server.ts";
import { startChainSync, syncFromChain } from "../apps/api/src/sync.ts";
import { ADDR, CLOCK, FakeChain, seededStore, testConfig } from "./api-support.ts";

/**
 * A teammate running the app against a fresh database cannot see anything the
 * contracts already hold, and the registry then rejects decisions for an agent
 * the chain knows. The sync reads the on-chain counters and fills the gap.
 */
function chainWithState() {
  const chain = new FakeChain(() => CLOCK);
  chain.agents.set("1", {
    agentId: "1",
    operator: ADDR(0xa1),
    runtime: ADDR(0xa2),
    vault: ADDR(0xa3),
    status: 1,
    metadataURI: "http://127.0.0.1:4100/api/agents/onboard/1/registration.json",
    registeredAt: CLOCK,
    updatedAt: CLOCK,
  });
  chain.requests.set("1", {
    borrower: ADDR(0xb1),
    principal: "1000000000",
    durationMonths: 6,
    maxAprBps: 1000,
    maxMonthlyPayment: "200000000",
    maxCollateralAmount: "2000000000000000000",
    createdAt: CLOCK,
    expiresAt: CLOCK + 3_600,
    status: 1,
    loanId: 0,
  });
  chain.offers.set("1", {
    requestId: "1",
    agentId: "1",
    vault: ADDR(0xa3),
    aprBps: 900,
    installmentCount: 6,
    emiAmount: "180000000",
    collateralRequired: "1800000000000000000",
    expiresAt: CLOCK + 600,
    status: 1,
    createdAt: CLOCK,
  });
  chain.getRequestOfferIds = async () => ["1"];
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

async function emptyApi(chain: FakeChain) {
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

test("an empty database hydrates from the deployed contracts", async () => {
  const chain = chainWithState();
  const api = await emptyApi(chain);

  const result = await syncFromChain(api.ctx);
  assert.equal(result.skipped, false);
  assert.equal(result.agents, 1);
  assert.equal(result.requests, 1);
  assert.equal(result.offers, 1);
  assert.equal(result.loans, 1);

  const agent = await api.ctx.store.getAgent("1");
  assert.equal(agent?.status, "ACTIVE", "the numeric registry status maps to ACTIVE");
  assert.equal(agent?.runtime, ADDR(0xa2));

  const request = await api.ctx.store.getRequest("1");
  assert.equal(request?.borrower, ADDR(0xb1));
  assert.equal(request?.principal, "1000000000");

  const offer = await api.ctx.store.getOffer("1");
  assert.equal(offer?.agentId, "1");

  const loan = await api.ctx.store.getLoan("1");
  assert.equal(loan?.loanId, "1");
  assert.ok((loan?.schedule.length ?? 0) > 0);

  await api.close();
});

test("the sync converges an existing row to the on-chain status", async () => {
  const chain = chainWithState();
  const api = await emptyApi(chain);
  await syncFromChain(api.ctx);
  assert.equal((await api.ctx.store.getAgent("1"))?.status, "ACTIVE");

  // The operator retires the agent on chain; the row must follow.
  chain.agents.set("1", { ...chain.agents.get("1")!, status: 3 });
  const result = await syncFromChain(api.ctx);
  assert.equal(result.agents, 1);
  assert.equal((await api.ctx.store.getAgent("1"))?.status, "RETIRED");

  await api.close();
});

test("a second sync is a no-op and never duplicates rows", async () => {
  const chain = chainWithState();
  const api = await emptyApi(chain);

  await syncFromChain(api.ctx);
  const again = await syncFromChain(api.ctx);
  assert.deepEqual(
    { agents: again.agents, requests: again.requests, offers: again.offers, loans: again.loans },
    { agents: 0, requests: 0, offers: 0, loans: 0 },
  );
  const agents = await api.ctx.store.listAgents();
  assert.equal(agents.length, 1);

  await api.close();
});

test("a failing sync is visible in the worker status and in health", async () => {
  const chain = chainWithState();
  chain.counts = async () => {
    throw new Error("rpc down");
  };
  const api = await emptyApi(chain);

  const sync = startChainSync(api.ctx, { intervalMs: 60_000 });
  // `startChainSync` runs immediately; wait for that first pass to settle.
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(sync.status().lastError, "rpc down");

  api.ctx.chainSync = sync;
  const health = await api.app.inject({ method: "GET", url: "/api/health" });
  assert.equal(health.statusCode, 200);
  assert.equal(health.json().checks.indexer.status, "degraded");
  assert.match(health.json().checks.indexer.lastError, /rpc down/);

  sync.stop();
  await api.close();
});