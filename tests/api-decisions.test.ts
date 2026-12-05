import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { canonicalJson } from "../packages/protocol/src/index.ts";
import { buildApi } from "../apps/api/src/server.ts";
import { hashCanonicalJson } from "../apps/api/src/hashing.ts";
import {
  ADDR,
  CLOCK,
  HASH,
  RUNTIME_KEY,
  FakeChain,
  agentRecord,
  seededStore,
  testConfig,
} from "./api-support.ts";

const runtime = privateKeyToAccount(RUNTIME_KEY);

async function makeApi() {
  const clock = { t: CLOCK };
  const chain = new FakeChain(() => clock.t);
  const store = seededStore({ agents: [agentRecord({ runtime: runtime.address })] });
  const api = await buildApi({
    env: { NODE_ENV: "test" },
    config: testConfig(),
    store,
    chain,
    now: () => clock.t,
  });
  return { api, clock };
}

const unsigned = (overrides: Record<string, unknown> = {}) => ({
  schemaVersion: "instifi.decision.v1",
  decisionId: randomUUID(),
  chainId: 31337,
  registry: ADDR(3),
  agentId: "7",
  runtime: runtime.address,
  requestId: "42",
  kind: "OFFER_SUBMITTED",
  action: "SUBMIT",
  terms: { aprBps: 950, collateral: "2200000000000000000", expiresAt: CLOCK + 3_600 },
  policyHash: HASH(0x22),
  oracle: { price: "3200000000000000000000", updatedAt: CLOCK - 30 },
  observedAt: CLOCK,
  txHash: null,
  reason: "policy_preservation",
  ...overrides,
});

test("signed decision upload records once and replays with the same key", async () => {
  const { api } = await makeApi();
  const envelope = unsigned();
  const signature = await runtime.signMessage({ message: canonicalJson(envelope) });
  const body = { ...envelope, signature };

  const created = await api.app.inject({
    method: "POST",
    url: "/api/decisions",
    headers: { "content-type": "application/json", "idempotency-key": "decision-0001" },
    payload: body,
  });
  assert.equal(created.statusCode, 201);
  const createdBody = created.json();
  assert.equal(createdBody.status, "RECORDED");
  assert.equal(createdBody.decisionHash, hashCanonicalJson(envelope));
  assert.equal(createdBody.hcs, "NOT_CONFIGURED");

  const replay = await api.app.inject({
    method: "POST",
    url: "/api/decisions",
    headers: { "content-type": "application/json", "idempotency-key": "decision-0001" },
    payload: body,
  });
  assert.equal(replay.statusCode, 201);
  assert.equal(replay.headers["idempotent-replay"], "true");
  assert.equal(replay.json().decisionHash, createdBody.decisionHash);

  const list = await api.app.inject({ method: "GET", url: "/api/decisions?agentId=7" });
  assert.equal(list.statusCode, 200);
  assert.equal(list.json().items.length, 1);
  assert.equal(list.json().items[0].verified, true);
  assert.equal(list.json().items[0].signature, undefined);
  assert.equal(list.json().items[0].source, "API");

  const agent = await api.app.inject({ method: "GET", url: "/api/agents/7" });
  assert.equal(agent.json().lastDecision.requestId, "42");
  assert.equal(agent.json().lastDecision.action, "SUBMIT");
  await api.close();
});

test("decision uploads reject a wrong signer and a duplicate decisionId", async () => {
  const { api } = await makeApi();
  const envelope = unsigned();
  const wrongSigner = await privateKeyToAccount(
    generatePrivateKey(),
  ).signMessage({ message: canonicalJson(envelope) });
  const rejected = await api.app.inject({
    method: "POST",
    url: "/api/decisions",
    headers: { "content-type": "application/json", "idempotency-key": "decision-wrong" },
    payload: { ...envelope, signature: wrongSigner },
  });
  assert.equal(rejected.statusCode, 401);
  assert.equal(rejected.json().error.code, "decision_invalid_signature");

  const goodSignature = await runtime.signMessage({ message: canonicalJson(envelope) });
  const first = await api.app.inject({
    method: "POST",
    url: "/api/decisions",
    headers: { "content-type": "application/json", "idempotency-key": "decision-ok001" },
    payload: { ...envelope, signature: goodSignature },
  });
  assert.equal(first.statusCode, 201);

  const different = { ...envelope, reason: "different_reason" };
  const differentSignature = await runtime.signMessage({ message: canonicalJson(different) });
  const duplicate = await api.app.inject({
    method: "POST",
    url: "/api/decisions",
    headers: { "content-type": "application/json", "idempotency-key": "decision-ok002" },
    payload: { ...different, signature: differentSignature },
  });
  assert.equal(duplicate.statusCode, 409);
  assert.equal(duplicate.json().error.code, "decision_duplicate");
  await api.close();
});

test("an identical abstain inside five minutes is not stored again", async () => {
  const { api, clock } = await makeApi();
  const post = async (reason: string) => {
    const envelope = unsigned({
      decisionId: randomUUID(),
      kind: "ABSTAINED",
      action: "ABSTAIN",
      requestId: null,
      terms: null,
      observedAt: clock.t,
      reason,
    });
    const signature = await runtime.signMessage({ message: canonicalJson(envelope) });
    return api.app.inject({
      method: "POST",
      url: "/api/decisions",
      headers: { "content-type": "application/json", "idempotency-key": randomUUID() },
      payload: { ...envelope, signature },
    });
  };

  const first = await post("no open request");
  assert.equal(first.statusCode, 201);
  const stored = await api.ctx.store.listDecisions();
  assert.equal(stored.length, 1);

  clock.t += 60;
  const second = await post("no open request");
  assert.equal(second.statusCode, 200);
  assert.equal(second.json().deduped, true);
  assert.equal(second.json().decisionId, first.json().decisionId);
  assert.equal((await api.ctx.store.listDecisions()).length, 1);

  clock.t += 60;
  const changed = await post("oracle stale");
  assert.equal(changed.statusCode, 201);
  assert.equal((await api.ctx.store.listDecisions()).length, 2);
});
