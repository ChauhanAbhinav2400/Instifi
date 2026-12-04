import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryStore } from "../apps/api/src/store.ts";
import { buildApi } from "../apps/api/src/server.ts";
import {
  FakeChain,
  ADDR,
  HASH,
  CLOCK,
  agentRecord,
  loanRecord,
  requestRecord,
  seededStore,
  testConfig,
} from "./api-support.ts";

async function makeApi(options: {
  nodeEnv?: string;
  store?: MemoryStore;
  chain?: FakeChain;
  configOverrides?: Parameters<typeof testConfig>[0];
} = {}) {
  const clock = { t: CLOCK };
  const chain = options.chain ?? new FakeChain(() => clock.t);
  const store = options.store ?? new MemoryStore();
  const config = testConfig(options.configOverrides);
  const api = await buildApi({
    env: { NODE_ENV: options.nodeEnv ?? "test" },
    config,
    store,
    chain,
    now: () => clock.t,
  });
  return { api, store, chain, clock, config };
}

test("config exposes capabilities and keeps ENS off when unset", async () => {
  const { api } = await makeApi();
  const response = await api.app.inject({ method: "GET", url: "/api/config" });
  assert.equal(response.statusCode, 200);
  const body = response.json();
  assert.equal(body.name, "InstiFi");
  assert.equal(body.chainId, 31337);
  assert.equal(body.protocolVersion, "instifi.lender");
  assert.equal(body.capabilities.ens, false);
  assert.equal(body.capabilities.postgres, false);
  assert.ok(body.missingCapabilities.includes("ens"));
  assert.equal(body.loanAsset.decimals, 6);
  assert.equal(body.collateralAsset.decimals, 18);
  assert.equal(body.schedule.maxInstallments, 36);
  assert.equal(String(response.headers["x-request-id"]).length >= 8, true);
  await api.close();
});

test("health reports every dependency and the database profile", async () => {
  const { api } = await makeApi();
  const response = await api.app.inject({ method: "GET", url: "/api/health" });
  const body = response.json();
  assert.ok([200, 503].includes(response.statusCode));
  assert.equal(body.checks.database.status, "ok");
  assert.equal(body.checks.manifest.chainId, 31337);
  assert.equal(body.checks.mcp.status, "ok");
  assert.equal(typeof body.checks.sse.clients, "number");
  await api.close();
});

test("agent directory never fabricates identity and marks identityConfigured false", async () => {
  const store = seededStore({ agents: [agentRecord()] });
  const { api } = await makeApi({ store });
  const response = await api.app.inject({ method: "GET", url: "/api/agents" });
  assert.equal(response.statusCode, 200);
  const body = response.json();
  assert.equal(body.items.length, 1);
  assert.equal(body.agents.length, 1);
  const agent = body.items[0];
  assert.equal(agent.name, "Northwind Credit");
  assert.equal(agent.identityConfigured, false);
  assert.equal(agent.identity.status, "NOT_CONFIGURED");
  for (const forbidden of ["workerStatus", "port", "discovery", "modelProvider", "modelName", "referrals"]) {
    assert.equal(forbidden in agent, false);
  }
  await api.close();
});

test("prepared actions return an unsigned payload with the required fields", async () => {
  const store = seededStore({
    agents: [agentRecord()],
    requests: [requestRecord()],
  });
  const { api, clock } = await makeApi({ store });
  const response = await api.app.inject({
    method: "POST",
    url: "/api/market/requests/42/prepare-offer",
    headers: { "content-type": "application/json" },
    payload: {
      agentId: "7",
      aprBps: 950,
      collateral: "2200000000000000000",
      expiresAt: clock.t + 3_600,
    },
  });
  assert.equal(response.statusCode, 200);
  const body = response.json();
  assert.equal(body.action, "market.submitOffer");
  assert.equal(body.chainId, 31337);
  assert.equal(body.tx.to, ADDR(1));
  assert.equal(body.tx.functionName, "submitOffer");
  assert.equal(body.tx.chainId, 31337);
  assert.equal(body.tx.value, "0");
  assert.equal(typeof body.tx.abi, "string");
  assert.deepEqual(body.tx.args, ["42", 950, "2200000000000000000", clock.t + 3_600]);
  assert.equal(body.checks.ltvWithin8000, true);
  assert.equal(body.checks.agentEligible, true);
  assert.equal(body.terms.reservation, "5000000000");
  assert.equal(typeof body.validUntil, "number");
  await api.close();
});

test("prepared repayment carries an exact approval and never a private key", async () => {
  const store = seededStore({
    agents: [agentRecord()],
    requests: [requestRecord({ status: "FUNDED", loanId: "11" })],
    loans: [loanRecord()],
  });
  const { api } = await makeApi({ store });
  const response = await api.app.inject({
    method: "POST",
    url: "/api/loans/11/prepare-repayment",
    headers: { "content-type": "application/json" },
    payload: { payer: ADDR(0xb1) },
  });
  assert.equal(response.statusCode, 200);
  const body = response.json();
  assert.equal(body.action, "loan.payInstallment");
  assert.equal(body.tx.functionName, "payInstallment");
  assert.equal(body.approvals.length, 1);
  assert.equal(body.approvals[0].amount, body.amount);
  assert.equal(body.approvals[0].spender, ADDR(2));
  assert.equal(body.after.paidCount, 4);
  assert.equal(JSON.stringify(body).includes("privateKey"), false);
  await api.close();
});

test("fail-closed: product reads require a durable store outside the test profile", async () => {
  const store = seededStore({ requests: [requestRecord()] });
  const { api } = await makeApi({ store, nodeEnv: "production" });
  const read = await api.app.inject({ method: "GET", url: "/api/market/requests" });
  assert.equal(read.statusCode, 503);
  assert.equal(read.json().error.code, "not_configured");

  // config and health must still answer so an operator can diagnose.
  const config = await api.app.inject({ method: "GET", url: "/api/config" });
  assert.equal(config.statusCode, 200);
  const health = await api.app.inject({ method: "GET", url: "/api/health" });
  assert.equal(health.statusCode, 200);
  await api.close();
});

test("typed error envelope for unknown routes and bad bodies", async () => {
  const { api } = await makeApi();
  const missing = await api.app.inject({ method: "GET", url: "/api/nope" });
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.json().error.code, "not_found");
  assert.equal(missing.json().error.retryable, false);

  const invalid = await api.app.inject({
    method: "POST",
    url: "/api/market/requests/prepare-create",
    headers: { "content-type": "application/json" },
    payload: { borrower: "not-an-address" },
  });
  assert.equal(invalid.statusCode, 400);
  assert.equal(invalid.json().error.code, "invalid_request");
  assert.ok(Array.isArray(invalid.json().error.details.issues));

  const wrongType = await api.app.inject({
    method: "POST",
    url: "/api/faucet",
    headers: { "content-type": "text/plain" },
    payload: "hello",
  });
  assert.equal(wrongType.statusCode, 415);
  assert.equal(wrongType.json().error.code, "unsupported_media_type");
  await api.close();
});

test("loan read reconciles the immutable schedule and payment window", async () => {
  const store = seededStore({ loans: [loanRecord()] });
  const { api } = await makeApi({ store });
  const response = await api.app.inject({ method: "GET", url: "/api/loans/11" });
  assert.equal(response.statusCode, 200);
  const body = response.json();
  assert.equal(body.schedule.length, 12);
  const principal = body.schedule.reduce(
    (sum: bigint, row: { principal: string }) => sum + BigInt(row.principal),
    0n,
  );
  const amount = body.schedule.reduce(
    (sum: bigint, row: { amount: string }) => sum + BigInt(row.amount),
    0n,
  );
  assert.equal(principal, BigInt("5000000000"));
  assert.equal(amount, BigInt(body.loan.total));
  assert.equal(body.loan.payable, true);
  assert.equal(body.lastPayment.installmentIndex, 3);

  const closed = await api.app.inject({
    method: "POST",
    url: "/api/loans/11/prepare-repayment",
    headers: { "content-type": "application/json" },
    payload: { payer: ADDR(0xb1), amount: "1" },
  });
  assert.equal(closed.statusCode, 422);
  assert.equal(closed.json().error.code, "repayment_amount_mismatch");
  await api.close();
});

test("prepared accept fails closed when the oracle is stale", async () => {
  const store = seededStore({
    agents: [agentRecord()],
    requests: [requestRecord()],
    loans: [],
  });
  const clock = { t: CLOCK };
  const chain = new FakeChain(() => clock.t);
  chain.priceUpdatedAt = clock.t - 10_000;
  store.seed({
    offers: [
      {
        offerId: "17",
        requestId: "42",
        agentId: "7",
        agentAddress: ADDR(0xa2),
        vault: ADDR(0xa3),
        aprBps: 950,
        installmentCount: 12,
        installment: "438417559",
        finalInstallment: "438417563",
        totalRepayment: "5261010712",
        collateral: "2200000000000000000",
        reservedAmount: "5000000000",
        expiresAt: clock.t + 3_600,
        status: "RESERVED",
        termsHash: HASH(0x55),
        createdAt: clock.t - 60,
        txHash: null,
      },
    ],
  });
  const { api } = await makeApi({ store, chain });
  const response = await api.app.inject({
    method: "POST",
    url: "/api/market/offers/17/prepare-accept",
    headers: { "content-type": "application/json" },
    payload: { borrower: ADDR(0xb1) },
  });
  assert.equal(response.statusCode, 503);
  assert.equal(response.json().error.code, "oracle_stale");
  await api.close();
});