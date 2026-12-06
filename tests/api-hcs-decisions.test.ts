import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { privateKeyToAccount } from "viem/accounts";
import { canonicalJson } from "../packages/protocol/src/index.ts";
import { hashBytes, hashCanonicalJson } from "../apps/api/src/hashing.ts";
import { hydrateDecisionMessages } from "../apps/api/src/hcs/decisions.ts";
import type { HcsMessageRow } from "../apps/api/src/db/store.ts";
import {
  ADDR,
  CLOCK,
  FakeChain,
  HASH,
  RUNTIME_KEY,
  agentRecord,
  seededStore,
} from "./api-support.ts";

const runtime = privateKeyToAccount(RUNTIME_KEY);
const TOPIC = "0.0.1002";
const CONSENSUS = "1796358178.770272608";

function decisionBody(overrides: Record<string, unknown> = {}) {
  return {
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
  };
}

function row(payload: Record<string, unknown>, sequence = "1"): HcsMessageRow {
  return {
    chainId: 31337,
    topicId: TOPIC,
    sequenceNumber: sequence,
    topicKind: "decisions",
    consensusTimestamp: CONSENSUS,
    messageType: typeof payload.type === "string" ? payload.type : null,
    messageHash: HASH(0x99),
    payer: "0.0.11624437",
    payload,
    isChunked: false,
  };
}

async function signedMessage(overrides: Record<string, unknown> = {}) {
  const body = decisionBody(overrides);
  const signature = await runtime.signMessage({ message: canonicalJson(body) });
  return {
    body,
    signature,
    message: row({
      v: "instifi.hcs.v1",
      type: "decision.recorded",
      at: new Date(CLOCK * 1000).toISOString(),
      decisionId: body.decisionId,
      decisionHash: hashCanonicalJson(body),
      signature,
      body,
    }),
  };
}

test("a valid signed full message inserts a decision with HCS metadata", async () => {
  const apiStore = seededStore({ agents: [agentRecord({ runtime: runtime.address })] });
  const chain = new FakeChain(() => CLOCK);
  const { body, signature, message } = await signedMessage();

  const result = await hydrateDecisionMessages({
    apiStore,
    chain,
    messages: [message],
    chainId: 31337,
    now: () => CLOCK,
  });
  assert.deepEqual(result, { inserted: 1, skipped: 0 });

  const record = await apiStore.getDecision(body.decisionId);
  assert.ok(record);
  assert.equal(record.source, "HCS");
  assert.equal(record.decisionHash, hashCanonicalJson(body));
  assert.equal(record.signatureHash, hashBytes(signature));
  assert.equal(record.receivedAt, CLOCK);
  assert.deepEqual(record.hcs, {
    topicId: TOPIC,
    sequence: "1",
    consensusTimestamp: CONSENSUS,
  });
  assert.equal(record.requestId, "42");
  assert.deepEqual(record.terms, {
    aprBps: 950,
    collateral: "2200000000000000000",
    expiresAt: CLOCK + 3_600,
  });

  const agent = await apiStore.getAgent("7");
  assert.equal(agent?.lastDecision?.decisionId, record.decisionHash);
  assert.equal(agent?.lastDecision?.requestId, "42");
});

test("replaying the same HCS message inserts nothing", async () => {
  const apiStore = seededStore({ agents: [agentRecord({ runtime: runtime.address })] });
  const chain = new FakeChain(() => CLOCK);
  const { message } = await signedMessage();

  const first = await hydrateDecisionMessages({
    apiStore,
    chain,
    messages: [message],
    chainId: 31337,
    now: () => CLOCK,
  });
  const replay = await hydrateDecisionMessages({
    apiStore,
    chain,
    messages: [message],
    chainId: 31337,
    now: () => CLOCK,
  });

  assert.equal(first.inserted, 1);
  assert.equal(replay.inserted, 0);
  assert.equal((await apiStore.listDecisions()).length, 1);
});

test("a tampered body is skipped", async () => {
  const apiStore = seededStore({ agents: [agentRecord({ runtime: runtime.address })] });
  const chain = new FakeChain(() => CLOCK);
  const { body, signature, message } = await signedMessage();

  const tampered = { ...body, reason: "tampered_reason" };
  const payload = message.payload as Record<string, unknown>;
  payload.body = tampered;
  // Recompute the advertised hash so only the signature check can catch it.
  payload.decisionHash = hashCanonicalJson(tampered);

  const result = await hydrateDecisionMessages({
    apiStore,
    chain,
    messages: [message],
    chainId: 31337,
    now: () => CLOCK,
  });
  assert.equal(result.inserted, 0);
  assert.equal(await apiStore.getDecision(body.decisionId), null);
  // The original signature does not recover for the modified body.
  assert.equal(
    (await apiStore.listDecisions()).length,
    0,
    `signature ${signature.slice(0, 10)}… must not verify a tampered body`,
  );
});

test("a body whose hash does not match the committed hash is skipped", async () => {
  const apiStore = seededStore({ agents: [agentRecord({ runtime: runtime.address })] });
  const chain = new FakeChain(() => CLOCK);
  const { body, message } = await signedMessage();

  (message.payload as Record<string, unknown>).decisionHash = HASH(0x44);

  const result = await hydrateDecisionMessages({
    apiStore,
    chain,
    messages: [message],
    chainId: 31337,
    now: () => CLOCK,
  });
  assert.equal(result.inserted, 0);
  assert.equal(await apiStore.getDecision(body.decisionId), null);
});

test("a compact message without a body is skipped", async () => {
  const apiStore = seededStore({ agents: [agentRecord({ runtime: runtime.address })] });
  const chain = new FakeChain(() => CLOCK);
  const body = decisionBody();

  const result = await hydrateDecisionMessages({
    apiStore,
    chain,
    messages: [
      row({
        v: "instifi.hcs.v1",
        type: "decision.recorded",
        at: new Date(CLOCK * 1000).toISOString(),
        decisionId: body.decisionId,
        decisionHash: hashCanonicalJson(body),
        signature: `0x${"ab".repeat(65)}`,
        agentId: "7",
        requestId: "42",
        action: "SUBMIT",
      }),
    ],
    chainId: 31337,
    now: () => CLOCK,
  });

  assert.equal(result.inserted, 0);
  assert.equal((await apiStore.listDecisions()).length, 0);
});

test("a malformed signature is skipped", async () => {
  const apiStore = seededStore({ agents: [agentRecord({ runtime: runtime.address })] });
  const chain = new FakeChain(() => CLOCK);
  const body = decisionBody();

  const result = await hydrateDecisionMessages({
    apiStore,
    chain,
    messages: [
      row({
        v: "instifi.hcs.v1",
        type: "decision.recorded",
        at: new Date(CLOCK * 1000).toISOString(),
        decisionId: body.decisionId,
        decisionHash: hashCanonicalJson(body),
        signature: "0x00",
        body,
      }),
    ],
    chainId: 31337,
    now: () => CLOCK,
  });

  assert.equal(result.inserted, 0);
  assert.equal(await apiStore.getDecision(body.decisionId), null);
});

test("a missing agent row is hydrated from the chain using the numeric status", async () => {
  const apiStore = seededStore({});
  const chain = new FakeChain(() => CLOCK);
  chain.agents.set("7", {
    agentId: "7",
    operator: ADDR(0xa1),
    runtime: runtime.address,
    vault: ADDR(0xa3),
    status: 1,
    metadataURI: "http://127.0.0.1:4000/api/agents/onboard/registration.json",
    registeredAt: CLOCK - 86_400,
    updatedAt: CLOCK,
  });
  const { body, message } = await signedMessage();

  const result = await hydrateDecisionMessages({
    apiStore,
    chain,
    messages: [message],
    chainId: 31337,
    now: () => CLOCK,
  });
  assert.equal(result.inserted, 1);

  const agent = await apiStore.getAgent("7");
  assert.ok(agent);
  assert.equal(agent.status, "ACTIVE");
  assert.equal(agent.runtime, runtime.address);
  assert.equal((await apiStore.getDecision(body.decisionId))?.source, "HCS");
});

test("an agent the chain cannot supply is skipped and retried later", async () => {
  const apiStore = seededStore({});
  const chain = new FakeChain(() => CLOCK);
  const { body, message } = await signedMessage();

  const first = await hydrateDecisionMessages({
    apiStore,
    chain,
    messages: [message],
    chainId: 31337,
    now: () => CLOCK,
  });
  assert.equal(first.inserted, 0);
  assert.equal(await apiStore.getDecision(body.decisionId), null);

  chain.agents.set("7", {
    agentId: "7",
    operator: ADDR(0xa1),
    runtime: runtime.address,
    vault: ADDR(0xa3),
    status: 1,
    metadataURI: "http://127.0.0.1:4000/api/agents/onboard/registration.json",
    registeredAt: CLOCK - 86_400,
    updatedAt: CLOCK,
  });
  const retry = await hydrateDecisionMessages({
    apiStore,
    chain,
    messages: [message],
    chainId: 31337,
    now: () => CLOCK,
  });
  assert.equal(retry.inserted, 1);
});

test("a body signed by a key other than the agent's registered runtime is skipped", async () => {
  const intruder = privateKeyToAccount(`0x${"5a".repeat(32)}`);
  const apiStore = seededStore({ agents: [agentRecord({ runtime: runtime.address })] });
  const chain = new FakeChain(() => CLOCK);
  const body = decisionBody({ runtime: intruder.address });
  const signature = await intruder.signMessage({ message: canonicalJson(body) });
  const message = row({
    v: "instifi.hcs.v1",
    type: "decision.recorded",
    at: new Date(CLOCK * 1000).toISOString(),
    decisionId: body.decisionId,
    decisionHash: hashCanonicalJson(body),
    signature,
    body,
  });

  const result = await hydrateDecisionMessages({
    apiStore,
    chain,
    messages: [message],
    chainId: 31337,
    now: () => CLOCK,
  });
  assert.equal(result.inserted, 0);
  assert.equal(await apiStore.getDecision(body.decisionId), null);
});

test("a body without chainId, for another registry, or off the pinned policy is skipped", async () => {
  const apiStore = seededStore({
    agents: [agentRecord({ runtime: runtime.address, policyHash: HASH(0x22) })],
  });
  const chain = new FakeChain(() => CLOCK);
  const { chainId: _dropped, ...noChain } = decisionBody();
  const noChainSig = await runtime.signMessage({ message: canonicalJson(noChain) });
  const noChainMessage = row(
    {
      v: "instifi.hcs.v1",
      type: "decision.recorded",
      at: new Date(CLOCK * 1000).toISOString(),
      decisionId: noChain.decisionId,
      decisionHash: hashCanonicalJson(noChain),
      signature: noChainSig,
      body: noChain,
    },
    "1",
  );
  const otherRegistry = await signedMessage({ registry: ADDR(0x77) });
  const otherPolicy = await signedMessage({ policyHash: HASH(0x33) });
  const good = await signedMessage();

  const result = await hydrateDecisionMessages({
    apiStore,
    chain,
    messages: [noChainMessage, otherRegistry.message, otherPolicy.message, good.message],
    chainId: 31337,
    registry: ADDR(3),
    now: () => CLOCK,
  });
  assert.deepEqual(result, { inserted: 1, skipped: 3 });
  assert.ok(await apiStore.getDecision(good.body.decisionId));
});
