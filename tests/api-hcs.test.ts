import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { buildApi } from "../apps/api/src/server.ts";
import { openMemoryStore } from "../apps/api/src/db/index.ts";
import type { OutboxTransport, SubmitResult } from "../apps/api/src/db/outbox.ts";
import { runRelayPass } from "../apps/api/src/db/outbox.ts";
import {
  decisionEnvelope,
  decisionMessage,
  fitEnvelope,
  HCS_MAX_BYTES,
} from "../apps/api/src/hcs/envelope.ts";
import { hashCanonicalJson } from "../apps/api/src/hashing.ts";
import { fetchTopicMessages } from "../apps/api/src/hcs/hedera.ts";
import { privateKeyToAccount } from "viem/accounts";
import { canonicalJson } from "../packages/protocol/src/index.ts";
import {
  ADDR,
  CLOCK,
  FakeChain,
  HASH,
  RUNTIME_KEY,
  agentRecord,
  seededStore,
  testConfig,
} from "./api-support.ts";

const runtime = privateKeyToAccount(RUNTIME_KEY);


const TOPICS = {
  publisher: ADDR(9),
  market: "0.0.1001",
  decisions: "0.0.1002",
  economics: "0.0.1003",
};

function configWithTopics() {
  return testConfig({
    capabilities: {
      hts: false,
      hcs: true,
      ens: false,
      x402: false,
      chainlink: false,
      postgres: false,
      model: false,
    },
    topics: TOPICS,
  });
}

const decisionEnvelopeBody = (overrides: Record<string, unknown> = {}) => ({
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

class RecordingTransport implements OutboxTransport {
  submitted: Array<{ transactionId: string; topicId: string | null; payload: Record<string, unknown> }> = [];

  newTransactionId(): string {
    return `0.0.1@${Date.now()}`;
  }

  async submit(input: {
    transactionId: string;
    kind: string;
    topicId: string | null;
    payload: Record<string, unknown>;
  }): Promise<SubmitResult> {
    this.submitted.push({
      transactionId: input.transactionId,
      topicId: input.topicId,
      payload: input.payload,
    });
    return { status: "SUCCESS" };
  }

  async receipt(): Promise<SubmitResult> {
    return { status: "SUCCESS" };
  }
}

test("the envelope always fits one HCS message", () => {
  const base = decisionEnvelope({
    chainId: 31337,
    decisionId: randomUUID(),
    decisionHash: HASH(0x11),
    agentId: "7",
    runtime: ADDR(9),
    requestId: "42",
    action: "SUBMIT",
    policyHash: HASH(0x22),
    observedAt: CLOCK,
    signature: `0x${"ab".repeat(65)}`,
  });
  const plain = fitEnvelope(base);
  assert.equal(plain.trimmed.length, 0);
  assert.ok(Buffer.byteLength(plain.message, "utf8") <= HCS_MAX_BYTES);

  const huge = decisionEnvelope({
    chainId: 31337,
    decisionId: base.decisionId,
    decisionHash: HASH(0x11),
    agentId: "7",
    runtime: ADDR(9),
    requestId: "42",
    action: "SUBMIT",
    policyHash: HASH(0x22),
    observedAt: CLOCK,
    signature: `0x${"ab".repeat(65)}`,
    terms: { reason: "x".repeat(2_000) },
  });
  const trimmed = fitEnvelope(huge);
  assert.deepEqual(trimmed.trimmed, ["terms"]);
  assert.ok(Buffer.byteLength(trimmed.message, "utf8") <= HCS_MAX_BYTES);
  const parsed = JSON.parse(trimmed.message) as Record<string, unknown>;
  assert.equal(parsed.decisionHash, HASH(0x11));
  assert.ok(!("terms" in parsed));
});

test("decisionMessage keeps the full signed body when it fits one message", () => {
  const body = decisionEnvelopeBody();
  const signature = `0x${"ab".repeat(65)}`;
  const result = decisionMessage({
    chainId: 31337,
    decisionId: body.decisionId,
    decisionHash: hashCanonicalJson(body),
    signature,
    body,
    at: CLOCK,
  });

  assert.equal(result.mode, "full");
  assert.deepEqual(result.trimmed, []);
  assert.ok(Buffer.byteLength(result.message, "utf8") <= HCS_MAX_BYTES);
  const parsed = JSON.parse(result.message) as Record<string, unknown>;
  assert.equal(parsed.type, "decision.recorded");
  assert.equal(parsed.decisionId, body.decisionId);
  assert.equal(parsed.signature, signature);
  assert.deepEqual(parsed.body, body);
});

test("decisionMessage falls back to a compact envelope for a huge body", () => {
  const body = decisionEnvelopeBody({ reason: "x".repeat(2_000) });
  const signature = `0x${"ab".repeat(65)}`;
  const result = decisionMessage({
    chainId: 31337,
    decisionId: body.decisionId,
    decisionHash: hashCanonicalJson(body),
    signature,
    body,
    at: CLOCK,
  });

  assert.equal(result.mode, "compact");
  assert.ok(Buffer.byteLength(result.message, "utf8") <= HCS_MAX_BYTES);
  const parsed = JSON.parse(result.message) as Record<string, unknown>;
  assert.equal(parsed.decisionId, body.decisionId);
  assert.equal(parsed.signature, signature);
  assert.ok(!("body" in parsed));
  assert.equal(parsed.reason, "x".repeat(200));
});

test("mirror pages map into stored HCS rows", async () => {
  const originalFetch = globalThis.fetch;
  const body = JSON.stringify({ type: "decision.recorded", decisionId: "d1" });
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        messages: [
          {
            consensus_timestamp: "1796358178.770272608",
            topic_id: "0.0.1002",
            message: Buffer.from(body).toString("base64"),
            sequence_number: 1,
            payer_account_id: "0.0.11624437",
          },
        ],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    )) as typeof fetch;

  try {
    const rows = await fetchTopicMessages({
      mirrorUrl: "https://mirror.example",
      chainId: 296,
      topicId: "0.0.1002",
      topicKind: "decisions",
      afterSequence: "0",
    });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].sequenceNumber, "1");
    assert.equal(rows[0].messageType, "decision.recorded");
    assert.equal(rows[0].payload.decisionId, "d1");
    assert.match(rows[0].messageHash, /^0x[0-9a-f]{64}$/);
    assert.equal(rows[0].isChunked, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("a recorded decision is queued for HCS and the relay publishes it once", async () => {
  const dataStore = openMemoryStore();
  const clock = { t: CLOCK };
  const api = await buildApi({
    env: { NODE_ENV: "test" },
    config: configWithTopics(),
    store: seededStore({ agents: [agentRecord({ runtime: runtime.address })] }),
    chain: new FakeChain(() => clock.t),
    dataStore,
    hcsWorkers: false,
    now: () => clock.t,
  });

  const unsigned = decisionEnvelopeBody();
  const signature = await runtime.signMessage({ message: canonicalJson(unsigned) });
  const created = await api.app.inject({
    method: "POST",
    url: "/api/decisions",
    headers: { "content-type": "application/json", "idempotency-key": "decision-hcs" },
    payload: { ...unsigned, signature },
  });
  assert.equal(created.statusCode, 201);
  assert.equal(created.json().hcs, "PENDING");

  const queued = await dataStore.listOutbox();
  assert.equal(queued.length, 1);
  assert.equal(queued[0].kind, "HCS_DECISION");
  assert.equal(queued[0].topicId, TOPICS.decisions);
  assert.equal(queued[0].payload.type, "decision.recorded");
  assert.equal(queued[0].payload.decisionId, unsigned.decisionId);
  const signedBody = queued[0].payload.body as Record<string, unknown>;
  assert.equal(signedBody.decisionId, unsigned.decisionId);
  assert.equal(signedBody.signature, undefined, "the body is unsigned");
  assert.deepEqual(signedBody.reason, unsigned.reason);
  assert.equal(queued[0].payload.signature, signature);

  const transport = new RecordingTransport();
  const first = await runRelayPass(dataStore, { owner: "test", transport });
  assert.equal(transport.submitted.length, 1);
  assert.equal(transport.submitted[0].topicId, TOPICS.decisions);
  assert.equal(transport.submitted[0].payload.type, "decision.recorded");
  assert.equal(first.confirmed, 1);
  assert.equal((await dataStore.getOutbox(queued[0].id))?.status, "CONFIRMED");

  const second = await runRelayPass(dataStore, { owner: "test", transport });
  assert.equal(second.leased, 0);
  assert.equal(transport.submitted.length, 1);

  await api.close();
});

test("hcs activity reports the mirrored cursor and stored messages", async () => {
  const dataStore = openMemoryStore();
  const clock = { t: CLOCK };
  const store = seededStore({});
  const api = await buildApi({
    env: { NODE_ENV: "test" },
    config: configWithTopics(),
    store,
    chain: new FakeChain(() => clock.t),
    dataStore,
    hcsWorkers: false,
    now: () => clock.t,
  });

  // A decision the API verified and stored is the only thing that makes a
  // mirrored message trusted.
  await store.insertDecision({
    decisionId: "d2",
    decisionHash: HASH(0x55),
    chainId: 31337,
    registry: ADDR(3),
    agentId: "7",
    runtime: ADDR(9),
    requestId: "42",
    kind: "OFFER_SUBMITTED",
    action: "SUBMIT",
    terms: null,
    policyHash: HASH(0x22),
    oracle: null,
    observedAt: CLOCK,
    txHash: null,
    reason: "test",
    signature: `0x${"ef".repeat(65)}`,
    signatureHash: HASH(0x66),
    receivedAt: CLOCK,
    source: "API",
    hcs: null,
  });

  await dataStore.insertHcsMessage({
    chainId: 31337,
    topicId: TOPICS.decisions,
    sequenceNumber: "1",
    topicKind: "decisions",
    consensusTimestamp: "1796358178.770272608",
    messageType: "decision.recorded",
    messageHash: HASH(0x33),
    payer: "0.0.11624437",
    payload: {
      type: "decision.recorded",
      decisionId: "d1",
      decisionHash: HASH(0x44),
      signature: `0x${"cd".repeat(65)}`,
      agentId: "7",
    },
    isChunked: false,
  });

  await dataStore.insertHcsMessage({
    chainId: 31337,
    topicId: TOPICS.decisions,
    sequenceNumber: "2",
    topicKind: "decisions",
    consensusTimestamp: "1796358179.770272608",
    messageType: "decision.recorded",
    messageHash: HASH(0x77),
    payer: "0.0.11624437",
    payload: {
      type: "decision.recorded",
      decisionId: "d2",
      decisionHash: HASH(0x55),
      signature: `0x${"ef".repeat(65)}`,
      agentId: "7",
    },
    isChunked: false,
  });

  const activity = await api.app.inject({ method: "GET", url: "/api/hcs/activity" });
  assert.equal(activity.statusCode, 200);
  const body = activity.json();
  assert.equal(body.status, "degraded");
  assert.equal(body.topics.decisions, TOPICS.decisions);
  assert.equal(body.messages.length, 2);
  assert.equal(body.messages[0].sequence, 2);
  assert.equal(body.messages[0].verified, true);
  assert.equal(body.messages[1].sequence, 1);
  assert.equal(body.messages[1].verified, false, "a topic message without a stored decision is untrusted");

  const messages = await api.app.inject({
    method: "GET",
    url: "/api/hcs/messages?topic=decisions&limit=10",
  });
  assert.equal(messages.statusCode, 200);
  assert.equal(messages.json().items.length, 2);
  assert.equal(messages.json().nextCursor, "2");

  await api.close();
});
test("market messages published twice for one chain event collapse to one record", async () => {
  const dataStore = openMemoryStore();
  const clock = { t: CLOCK };
  const api = await buildApi({
    env: { NODE_ENV: "test" },
    config: configWithTopics(),
    store: seededStore({}),
    chain: new FakeChain(() => clock.t),
    dataStore,
    hcsWorkers: false,
    now: () => clock.t,
  });

  const marketRow = (sequenceNumber: string, txHash: string, logIndex: number, hash: `0x${string}`) => ({
    chainId: 31337,
    topicId: TOPICS.market,
    sequenceNumber,
    topicKind: "market" as const,
    consensusTimestamp: `179635818${sequenceNumber}.770272608`,
    messageType: "market.event",
    messageHash: hash,
    payer: "0.0.11624437",
    payload: { type: "market.event", chainId: 31337, eventName: "OfferSubmitted", txHash, logIndex, blockNumber: "9", blockTime: CLOCK, payload: {} },
    isChunked: false,
  });

  const duplicated = HASH(0x75);
  await dataStore.insertHcsMessage(marketRow("1", duplicated, 1, HASH(0x10)));
  await dataStore.insertHcsMessage(marketRow("2", duplicated, 1, HASH(0x11)));
  await dataStore.insertHcsMessage(marketRow("3", HASH(0x76), 1, HASH(0x12)));

  const activity = await api.app.inject({ method: "GET", url: "/api/hcs/activity" });
  assert.equal(activity.statusCode, 200);
  const messages = activity.json().messages as Array<{ sequence: number; txHash?: string }>;
  assert.equal(messages.length, 2, "the duplicated chain event is shown once");
  assert.equal(messages.filter((message) => message.txHash === duplicated).length, 1);

  const listed = await api.app.inject({ method: "GET", url: "/api/hcs/messages?topic=market&limit=10" });
  assert.equal(listed.statusCode, 200);
  assert.equal(listed.json().items.length, 2);
  assert.equal(listed.json().nextCursor, "3");

  await api.close();
});

test("hcs activity honours limit and shows the newest messages", async () => {
  const dataStore = openMemoryStore();
  const clock = { t: CLOCK };
  const api = await buildApi({
    env: { NODE_ENV: "test" },
    config: configWithTopics(),
    store: seededStore({}),
    chain: new FakeChain(() => clock.t),
    dataStore,
    hcsWorkers: false,
    now: () => clock.t,
  });
  for (let sequence = 1; sequence <= 60; sequence += 1) {
    await dataStore.insertHcsMessage({
      chainId: 31337,
      topicId: TOPICS.economics,
      sequenceNumber: String(sequence),
      topicKind: "economics",
      consensusTimestamp: `${1796358100 + sequence}.000000000`,
      messageType: "economics.note",
      messageHash: HASH(0x1000 + sequence),
      payer: "0.0.11624437",
      payload: { type: "economics.note", n: sequence },
      isChunked: false,
    });
  }

  const fallback = await api.app.inject({ method: "GET", url: "/api/hcs/activity" });
  assert.equal(fallback.statusCode, 200);
  const defaults = fallback.json().messages as Array<{ sequence: number }>;
  assert.equal(defaults.length, 20);
  assert.equal(defaults[0].sequence, 60, "newest first, not the oldest page");

  const five = await api.app.inject({ method: "GET", url: "/api/hcs/activity?limit=5" });
  assert.deepEqual(
    (five.json().messages as Array<{ sequence: number }>).map((message) => message.sequence),
    [60, 59, 58, 57, 56],
  );

  const wide = await api.app.inject({ method: "GET", url: "/api/hcs/activity?limit=100" });
  assert.equal(wide.json().messages.length, 60);

  const tooMany = await api.app.inject({ method: "GET", url: "/api/hcs/activity?limit=101" });
  assert.equal(tooMany.statusCode, 400);

  await api.close();
});
