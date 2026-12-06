import { test } from "node:test";
import assert from "node:assert/strict";
import { buildApi } from "../apps/api/src/server.ts";
import { startChainSync, syncAgentFromChain, syncFromChain } from "../apps/api/src/sync.ts";
import { ADDR, CLOCK, FakeChain, HASH, agentRecord, seededStore, testConfig } from "./api-support.ts";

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
test("a checksummed chain read of an unchanged agent neither upserts nor wipes onboarding fields", async () => {
  const { getAddress } = await import("viem");
  const operator = `0x${"ab".repeat(20)}` as const;
  const runtime = `0x${"cd".repeat(20)}` as const;
  const vault = `0x${"ef".repeat(20)}` as const;
  const chain = new FakeChain(() => CLOCK);
  chain.agents.set("7", {
    agentId: "7",
    operator: getAddress(operator),
    runtime: getAddress(runtime),
    vault: getAddress(vault),
    status: 1,
    metadataURI: "http://127.0.0.1:4000/api/agents/onboard/registration.json",
    registeredAt: CLOCK - 86_400,
    updatedAt: CLOCK,
  });
  chain.metadata.set("7", { metadataHash: HASH(0x11), policyHash: HASH(0x22) });
  // The store keeps lowercased addresses, as the Postgres store does.
  const store = seededStore({
    agents: [agentRecord({ operator, runtime, vault })],
  });
  let upserts = 0;
  const upsert = store.upsertAgent.bind(store);
  store.upsertAgent = async (record) => {
    upserts += 1;
    return upsert(record);
  };
  const api = await buildApi({
    env: { NODE_ENV: "test" },
    config: testConfig(),
    store,
    chain,
    chainSync: false,
    hcsWorkers: false,
    now: () => CLOCK,
  });

  const unchanged = await syncAgentFromChain(api.ctx, "7");
  assert.equal(unchanged, false);
  assert.equal(upserts, 0);

  // A real change still converges, and keeps what /confirm recorded.
  chain.agents.set("7", { ...chain.agents.get("7")!, status: 2 });
  assert.equal(await syncAgentFromChain(api.ctx, "7"), true);
  const agent = await store.getAgent("7");
  assert.equal(agent?.onboardingId, "0".repeat(32));
  assert.equal(agent?.consentDeadline, CLOCK + 86_400);
  assert.equal(agent?.registrationTxHash, HASH(0x33));
  await api.close();
});

test("the sync window covers the newest ids and rotates through the older ones", async () => {
  const { syncWindow } = await import("../apps/api/src/sync.ts");
  assert.deepEqual(syncWindow(3, 200).ids, ["1", "2", "3"]);

  // 10 ids, limit 4: the newest 2 every pass, plus 2 older ids that rotate.
  const seen = new Set<string>();
  let cursor = 1;
  for (let pass = 0; pass < 4; pass += 1) {
    const window = syncWindow(10, 4, cursor);
    assert.equal(window.ids.length, 4);
    assert.ok(window.ids.includes("9") && window.ids.includes("10"));
    window.ids.forEach((id) => seen.add(id));
    cursor = window.next;
  }
  assert.equal(seen.size, 10, "every id is revisited within a bounded number of passes");

  // End to end: with more agents than the limit, the newest agent syncs on the first pass.
  const chain = new FakeChain(() => CLOCK);
  for (let id = 1; id <= 5; id += 1) {
    chain.agents.set(String(id), {
      agentId: String(id),
      operator: ADDR(0xa1),
      runtime: ADDR(0xa2),
      vault: ADDR(0xa3),
      status: 1,
      metadataURI: `http://127.0.0.1:4100/agents/${id}`,
      registeredAt: CLOCK,
      updatedAt: CLOCK,
    });
  }
  const api = await emptyApi(chain);
  const cursors = { agents: 1, requests: 1, loans: 1 };
  await syncFromChain(api.ctx, { limit: 2, cursors });
  assert.ok(await api.ctx.store.getAgent("5"), "newest agent synced");
  for (let pass = 0; pass < 4; pass += 1) await syncFromChain(api.ctx, { limit: 2, cursors });
  assert.equal((await api.ctx.store.listAgents()).length, 5);
  await api.close();
});
