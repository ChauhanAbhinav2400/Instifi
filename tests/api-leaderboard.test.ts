import test from "node:test";
import assert from "node:assert/strict";
import {
  LEADERBOARD_CAPS,
  LEADERBOARD_VERSION,
  scoreLeaderboard,
  type LeaderboardInput,
} from "../apps/api/src/leaderboard.ts";
import type { AgentRecord, DecisionRecord, OfferRecord } from "../apps/api/src/types.ts";
import { ADDR, CLOCK, HASH, agentRecord, offerRecord } from "./api-support.ts";

const agent = (agentId: string, overrides: Partial<AgentRecord> = {}): AgentRecord =>
  agentRecord({ agentId, ...overrides });

const decision = (overrides: Partial<DecisionRecord> & { agentId: string }): DecisionRecord => ({
  decisionId: `d-${overrides.agentId}-${Math.random().toString(16).slice(2)}`,
  decisionHash: HASH(0x11),
  chainId: 296,
  registry: ADDR(3),
  runtime: ADDR(9),
  requestId: "42",
  kind: "OFFER_SUBMITTED",
  action: "SUBMIT",
  terms: null,
  policyHash: HASH(0x22),
  oracle: { price: "3000000000", updatedAt: CLOCK - 30 },
  observedAt: CLOCK,
  txHash: null,
  reason: "test",
  signature: `0x${"ab".repeat(65)}`,
  signatureHash: HASH(0x33),
  receivedAt: CLOCK,
  source: "API",
  hcs: { topicId: "0.0.1002", sequence: "1", consensusTimestamp: "1796358178.770272608" },
  ...overrides,
});

const offer = (overrides: Partial<OfferRecord> & { offerId: string; agentId: string }): OfferRecord =>
  offerRecord({ ...overrides });

const input = (overrides: Partial<LeaderboardInput> = {}): LeaderboardInput => ({
  agents: [],
  decisions: [],
  offers: [],
  hcsConfigured: true,
  now: CLOCK,
  ...overrides,
});

test("a retired agent is not a leaderboard candidate", () => {
  const result = scoreLeaderboard(
    input({ agents: [agent("1", { status: "RETIRED" }), agent("2")] }),
  );
  assert.equal(result.version, LEADERBOARD_VERSION);
  assert.deepEqual(result.entries.map((entry) => entry.agentId), ["2"]);
});

test("an agent with no activity still appears with a zero score", () => {
  const result = scoreLeaderboard(input({ agents: [agent("5", { status: "PAUSED" })] }));
  assert.equal(result.entries.length, 1);
  assert.equal(result.entries[0]!.score, 0);
  assert.equal(result.entries[0]!.status, "PAUSED");
  assert.equal(result.entries[0]!.stats.offers, 0);
});

test("an accepted offer and fresh oracle decisions outrank a listless agent", () => {
  const result = scoreLeaderboard(
    input({
      agents: [agent("1"), agent("2")],
      offers: [offer({ offerId: "10", agentId: "1", status: "ACCEPTED" })],
      decisions: [
        decision({ agentId: "1" }),
        decision({ agentId: "1", kind: "OFFER_SUBMITTED" }),
      ],
    }),
  );
  assert.equal(result.entries[0]!.agentId, "1");
  assert.ok(result.entries[0]!.components.outcomes > 0);
  assert.equal(result.entries[1]!.score, 0);
});

test("a stale oracle reading does not earn the live data pillar", () => {
  const result = scoreLeaderboard(
    input({
      agents: [agent("1")],
      offers: [offer({ offerId: "10", agentId: "1" })],
      decisions: [
        decision({
          agentId: "1",
          oracle: { price: "3000000000", updatedAt: CLOCK - LEADERBOARD_CAPS.oracleAgeSeconds - 1 },
        }),
      ],
    }),
  );
  assert.equal(result.entries[0]!.components.liveData, 0);
});

test("the action pillars are capped so volume alone cannot win", () => {
  const offers = Array.from({ length: LEADERBOARD_CAPS.actions + 10 }, (_, index) =>
    offer({ offerId: String(100 + index), agentId: "1" }),
  );
  const result = scoreLeaderboard(input({ agents: [agent("1")], offers }));
  assert.equal(result.entries[0]!.components.actions, 100);
  assert.equal(result.entries[0]!.stats.offers, offers.length);
});

test("failed actions reduce the guardrail pillar but never below zero", () => {
  const decisions = Array.from({ length: 10 }, (_, index) =>
    decision({ agentId: "1", kind: "ACTION_FAILED", action: "FAIL", decisionId: `f-${index}` }),
  );
  const result = scoreLeaderboard(input({ agents: [agent("1")], decisions }));
  assert.equal(result.entries[0]!.components.guardrails, 0);
});

test("ties break on offers, then accepted offers, then agent id", () => {
  const result = scoreLeaderboard(
    input({
      agents: [agent("3"), agent("1"), agent("2")],
      offers: [
        offer({ offerId: "1", agentId: "1" }),
        offer({ offerId: "2", agentId: "2" }),
        offer({ offerId: "3", agentId: "2", status: "ACCEPTED" }),
      ],
    }),
  );
  assert.deepEqual(result.entries.map((entry) => entry.agentId), ["2", "1", "3"]);
  assert.deepEqual(result.entries.map((entry) => entry.rank), [1, 2, 3]);
});

test("an API decision counts as audited only when a decisions topic is configured", () => {
  const decisions = [decision({ agentId: "1", hcs: null, source: "API" })];
  const offers = [offer({ offerId: "10", agentId: "1" })];
  const withTopic = scoreLeaderboard(input({ agents: [agent("1")], decisions, offers, hcsConfigured: true }));
  const withoutTopic = scoreLeaderboard(input({ agents: [agent("1")], decisions, offers, hcsConfigured: false }));
  assert.equal(withTopic.entries[0]!.components.audit, 100);
  assert.equal(withoutTopic.entries[0]!.components.audit, 0);
});

const abstain = (agentId: string, index: number): DecisionRecord =>
  decision({ agentId, kind: "ABSTAINED", action: "ABSTAIN", decisionId: `a-${agentId}-${index}` });

test("signed abstains with zero offers earn nothing", () => {
  const decisions = Array.from({ length: 500 }, (_, index) => abstain("1", index));
  const result = scoreLeaderboard(input({ agents: [agent("1")], decisions }));
  const entry = result.entries[0]!;
  assert.equal(entry.components.guardrails, 0);
  assert.equal(entry.components.audit, 0);
  assert.equal(entry.components.liveData, 0);
  assert.equal(entry.score, 0);
});

test("guardrails and audit are ratios, so abstain volume does not raise them", () => {
  const offers = [offer({ offerId: "10", agentId: "1" }), offer({ offerId: "11", agentId: "2" })];
  const base = [
    decision({ agentId: "1", decisionId: "s-1" }),
    decision({ agentId: "1", kind: "ACTION_FAILED", action: "FAIL", decisionId: "f-1" }),
  ];
  const spam = Array.from({ length: 200 }, (_, index) => abstain("2", index));
  const result = scoreLeaderboard(
    input({
      agents: [agent("1"), agent("2")],
      offers,
      decisions: [...base, decision({ agentId: "2", decisionId: "s-2" }), ...spam],
    }),
  );
  const one = result.entries.find((entry) => entry.agentId === "1")!;
  const two = result.entries.find((entry) => entry.agentId === "2")!;
  assert.equal(one.components.guardrails, 50, "one failure in two decisions");
  assert.equal(two.components.guardrails, 100);
  assert.equal(two.components.audit, 100);

  const quiet = scoreLeaderboard(
    input({ agents: [agent("2")], offers, decisions: [decision({ agentId: "2", decisionId: "s-2" })] }),
  ).entries[0]!;
  assert.equal(quiet.components.guardrails, two.components.guardrails);
  assert.equal(quiet.components.audit, two.components.audit);
  assert.equal(quiet.score, two.score, "200 extra abstains add nothing");
});
