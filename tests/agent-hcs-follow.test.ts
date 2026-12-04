import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { keccak256, stringToHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { HcsFollower, pollTopic, verifyDecisionMessage } from "../apps/agent/src/hcs-follow.ts";
import { canonicalJson, policyHash } from "../apps/agent/src/policy.ts";
import { defaultState, type AgentState } from "../apps/agent/src/state.ts";
import { runOnce } from "../apps/agent/src/watch.ts";
import { Logger } from "../apps/agent/src/log.ts";
import type { AgentConfig } from "../apps/agent/src/config.ts";
import type { FetchLike } from "../apps/agent/src/market.ts";
import type { Hex } from "../apps/agent/src/types.ts";
import { MARKETPLACE, OTHER_KEY, REGISTRY, RUNTIME_KEY, policy } from "./agent-fixtures.ts";

const MIRROR = "https://mirror.example";
const MARKET_TOPIC = "0.0.1001";
const DECISIONS_TOPIC = "0.0.1002";

const jsonResponse = (body: unknown): Response =>
  new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

const encode = (value: unknown): string =>
  Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64");

const decisionBody = (runtime: string, overrides: Record<string, unknown> = {}) => ({
  schemaVersion: "instifi.decision.v1",
  decisionId: "9d6f5f86-2c1b-4f6c-9e0a-5b0f7f1a2c3d",
  chainId: 296,
  registry: REGISTRY,
  agentId: "7",
  runtime,
  requestId: "42",
  kind: "OFFER_SUBMITTED",
  action: "SUBMIT",
  terms: { aprBps: 950, collateral: "2200000000000000000", expiresAt: 1_765_003_600 },
  policyHash: ("0x" + "22".repeat(32)) as Hex,
  oracle: { price: "3100000000", updatedAt: 1_764_999_990 },
  observedAt: 1_765_000_000,
  txHash: null,
  reason: "policy_preservation",
  ...overrides,
});

async function signedDecision(signerKey: Hex, body: Record<string, unknown>) {
  const account = privateKeyToAccount(signerKey);
  const signature = await account.signMessage({ message: canonicalJson(body) });
  return {
    v: "instifi.hcs.v1",
    type: "decision.recorded",
    at: "2026-12-04T06:06:12.000Z",
    decisionId: body.decisionId,
    decisionHash: keccak256(stringToHex(canonicalJson(body))),
    signature,
    body,
  };
}

async function rejection(payload: unknown): Promise<string> {
  const result = await verifyDecisionMessage(payload);
  if (result.ok) throw new Error("expected the message to be rejected");
  return result.reason;
}

function configStub(stateDir: string): AgentConfig {
  return {
    apiUrl: "http://127.0.0.1:4000",
    model: null,
    rpcUrl: "http://127.0.0.1:8545",
    chainId: 296,
    registry: REGISTRY,
    marketplace: MARKETPLACE,
    oracle: null,
    stateDir,
    policyPath: join(stateDir, "policy.json"),
    runtimeConfigPath: join(stateDir, "runtime.json"),
    httpTimeoutMs: 8_000,
    maxActionsPerHour: 30,
    pollIntervalSeconds: 15,
    logLevel: "error",
    signer: { provider: "env", privateKey: RUNTIME_KEY },
    hcsMirrorUrl: MIRROR,
    hcsMarketTopicId: MARKET_TOPIC,
    hcsDecisionsTopicId: null,
  };
}

test("pollTopic decodes a page and advances past malformed messages", async () => {
  const calls: string[] = [];
  const marketEvent = {
    type: "market.event",
    eventName: "OfferSubmitted",
    txHash: ("0x" + "ab".repeat(32)) as Hex,
    logIndex: 0,
    blockNumber: 10,
    blockTime: 1_765_000_000,
    payload: {},
  };
  const fetchImpl: FetchLike = async (input) => {
    calls.push(String(input));
    return jsonResponse({
      messages: [
        { sequence_number: 6, consensus_timestamp: "1.1", topic_id: MARKET_TOPIC, message: encode(marketEvent) },
        { sequence_number: 8, consensus_timestamp: "1.2", topic_id: MARKET_TOPIC, message: encode("not json") },
        { sequence_number: 9, consensus_timestamp: "1.3", topic_id: MARKET_TOPIC, message: "%%% not base64 %%%" },
      ],
    });
  };

  const page = await pollTopic({
    mirrorUrl: `${MIRROR}/`,
    topicId: MARKET_TOPIC,
    afterSequence: "5",
    limit: 50,
    fetchImpl,
  });

  assert.equal(page.messages.length, 1);
  assert.equal(page.messages[0].sequenceNumber, "6");
  assert.deepEqual(page.messages[0].payload, marketEvent);
  assert.equal(page.nextCursor, "9", "a malformed message still advances the cursor");
  assert.deepEqual(calls, [
    `${MIRROR}/api/v1/topics/${MARKET_TOPIC}/messages?limit=50&order=asc&sequencenumber=gt:5`,
  ]);
});

test("a signed decision body verifies; a tampered body and a wrong signer are rejected", async () => {
  const account = privateKeyToAccount(RUNTIME_KEY);
  const body = decisionBody(account.address.toLowerCase());
  const message = await signedDecision(RUNTIME_KEY, body);

  const valid = await verifyDecisionMessage(message);
  assert.equal(valid.ok, true);
  if (!valid.ok) return;
  assert.equal(valid.runtime, account.address.toLowerCase());
  assert.equal(valid.decisionId, body.decisionId);
  assert.equal(valid.decisionHash, message.decisionHash);

  const tampered = { ...message, body: decisionBody(account.address.toLowerCase(), { reason: "tampered" }) };
  assert.equal(await rejection(tampered), "hash_mismatch");

  const wrongSigner = await signedDecision(OTHER_KEY, body);
  assert.equal(await rejection(wrongSigner), "invalid_signature");

  assert.equal(await rejection(null), "malformed");
  assert.equal(await rejection({ type: "market.event" }), "not_a_decision");
  assert.equal(
    await rejection({ type: "decision.recorded", decisionHash: message.decisionHash, signature: message.signature }),
    "missing_body",
  );
  assert.equal(
    await rejection({ ...message, signature: "0x1234" }),
    "malformed",
  );
});

test("the follower marks new market activity and persists the cursor", async () => {
  const account = privateKeyToAccount(RUNTIME_KEY);
  const state = defaultState({ runtime: account.address.toLowerCase() as `0x${string}`, chainId: 296 });
  const saves: AgentState[] = [];
  let calls = 0;
  const fetchImpl: FetchLike = async () => {
    calls++;
    return jsonResponse({
      messages: [
        {
          sequence_number: 12,
          consensus_timestamp: "1.3",
          topic_id: MARKET_TOPIC,
          message: encode({
            type: "market.event",
            eventName: "OfferSubmitted",
            txHash: "0x" + "ab".repeat(32),
            logIndex: 0,
            blockNumber: 10,
            blockTime: 1_765_000_000,
            payload: {},
          }),
        },
      ],
    });
  };

  const follower = new HcsFollower({
    mirrorUrl: MIRROR,
    marketTopicId: MARKET_TOPIC,
    state,
    fetchImpl,
    save: (next) => saves.push(next),
  });
  const result = await follower.poll();

  assert.equal(result.activity, true);
  assert.equal(result.marketEvents, 1);
  assert.equal(result.topics[0].advanced, true);
  assert.equal(state.hcsCursor[MARKET_TOPIC], "12");
  assert.equal(calls, 1);
  assert.equal(saves.length, 1);
  assert.equal(saves[0].hcsCursor[MARKET_TOPIC], "12");
});

test("an unverifiable decision is logged and ignored, not trusted", async () => {
  const account = privateKeyToAccount(RUNTIME_KEY);
  const state = defaultState({ runtime: account.address.toLowerCase() as `0x${string}`, chainId: 296 });
  const warnings: Array<Record<string, unknown>> = [];
  const logger = new Logger({ level: "warn", sink: (line) => warnings.push(JSON.parse(line) as Record<string, unknown>) });
  const body = decisionBody(account.address.toLowerCase());
  const message = await signedDecision(RUNTIME_KEY, body);
  const tampered = { ...message, body: decisionBody(account.address.toLowerCase(), { reason: "tampered" }) };

  const follower = new HcsFollower({
    mirrorUrl: MIRROR,
    decisionsTopicId: DECISIONS_TOPIC,
    state,
    logger,
    fetchImpl: async () => jsonResponse({
      messages: [
        { sequence_number: 4, consensus_timestamp: "1.4", topic_id: DECISIONS_TOPIC, message: encode(tampered) },
      ],
    }),
    save: () => undefined,
  });
  const result = await follower.poll();

  assert.equal(result.activity, false, "a rejected decision must not wake the tick");
  assert.equal(result.decisionsRejected, 1);
  assert.equal(result.decisionsVerified, 0);
  assert.equal(state.hcsCursor[DECISIONS_TOPIC], "4", "the cursor still advances");
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].event, "hcs.decision_rejected");
});

test("an empty page makes no extra request and the watcher runs no REST tick", async () => {
  const account = privateKeyToAccount(RUNTIME_KEY);
  const state = defaultState({ runtime: account.address.toLowerCase() as `0x${string}`, chainId: 296 });
  state.hcsCursor[MARKET_TOPIC] = "12";
  let mirrorCalls = 0;
  const follower = new HcsFollower({
    mirrorUrl: MIRROR,
    marketTopicId: MARKET_TOPIC,
    state,
    fetchImpl: async () => {
      mirrorCalls++;
      return jsonResponse({ messages: [] });
    },
    save: () => {
      throw new Error("an empty page must not persist a cursor");
    },
  });

  const followed = await follower.poll();
  assert.equal(followed.activity, false);
  assert.equal(mirrorCalls, 1);
  assert.equal(state.hcsCursor[MARKET_TOPIC], "12");

  const dir = mkdtempSync(join(tmpdir(), "instifi-hcs-follow-"));
  try {
    const idleState = defaultState({ runtime: account.address.toLowerCase() as `0x${string}`, chainId: 296, registry: REGISTRY });
    idleState.agentId = "7";
    idleState.policyHash = policyHash(policy);
    let marketCalls = 0;
    const idleFollower = {
      poll: async () => ({
        activity: false,
        marketEvents: 0,
        decisionsVerified: 0,
        decisionsRejected: 0,
        decisionsIgnored: 0,
        topics: [],
      }),
    } as unknown as HcsFollower;

    const result = await runOnce({
      config: configStub(dir),
      policy,
      state: idleState,
      signer: {} as never,
      market: {
        listOpenRequests: async () => {
          marketCalls++;
          return { items: [], nextCursor: null };
        },
      } as never,
      chain: {} as never,
      offers: {} as never,
      publisher: {} as never,
      agentId: "7",
      runtime: account.address.toLowerCase() as `0x${string}`,
      logger: new Logger({ level: "error", sink: () => undefined }),
      hcs: idleFollower,
      now: () => 1_765_000_000,
    });

    assert.equal(result.kind, "idle");
    assert.equal(marketCalls, 0, "nothing new means no market API call");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
