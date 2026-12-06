import { test } from "node:test";
import assert from "node:assert/strict";
import { buildApi } from "../apps/api/src/server.ts";
import { MemoryStore } from "../apps/api/src/store.ts";
import { loadLoanRecord, loadOfferRecord, loadRequestRecord } from "../apps/api/src/service.ts";
import { ADDR, CLOCK, FakeChain, testConfig } from "./api-support.ts";

const REQUEST_TERMS = `0x${"33".repeat(32)}` as const;
const OFFER_TERMS = `0x${"44".repeat(32)}` as const;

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
    status: 2,
    createdAt: CLOCK,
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
  chain.getRequestOfferIds = async () => ["1"];
  chain.requestTermsHash = async () => REQUEST_TERMS;
  chain.offerTermsHash = async () => OFFER_TERMS;
  return chain;
}

async function apiWith(chain: FakeChain) {
  return buildApi({
    env: { NODE_ENV: "test" },
    config: testConfig(),
    store: new MemoryStore(),
    chain,
    now: () => CLOCK,
  });
}

test("a chain-synced request carries the contract's committed terms hash", async () => {
  const api = await apiWith(chainWithState());
  const record = await loadRequestRecord(api.ctx, "1");
  assert.equal(record.termsHash, REQUEST_TERMS);
  await api.close();
});

test("a chain-synced offer names its agent and keeps the offer terms hash", async () => {
  const api = await apiWith(chainWithState());
  const record = await loadOfferRecord(api.ctx, "1");
  assert.equal(record.agentAddress, ADDR(0xa1));
  assert.equal(record.termsHash, OFFER_TERMS);
  await api.close();
});

test("a chain-synced loan resolves its accepted offer and agent", async () => {
  const api = await apiWith(chainWithState());
  const record = await loadLoanRecord(api.ctx, "1");
  assert.equal(record.offerId, "1");
  assert.equal(record.agentId, "1");
  await api.close();
});

test("a request read from chain shows up in the open list without a restart", async () => {
  const api = await apiWith(chainWithState());

  const detail = await api.app.inject({ method: "GET", url: "/api/market/requests/1" });
  assert.equal(detail.statusCode, 200);

  const list = await api.app.inject({
    method: "GET",
    url: "/api/market/requests?status=OPEN",
  });
  const body = list.json() as { requests: Array<{ requestId: string }> };
  assert.deepEqual(
    body.requests.map((request) => request.requestId),
    ["1"],
  );
  await api.close();
});
