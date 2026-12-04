import test from "node:test";
import assert from "node:assert/strict";
import type { Address } from "../apps/agent/src/types.ts";
import type { EvaluationFacts } from "../apps/agent/src/engine.ts";
import { evaluate } from "../apps/agent/src/engine.ts";
import { decideWithStrategy, type ModelConfig } from "../apps/agent/src/strategist.ts";
import { loadConfig } from "../apps/agent/src/config.ts";
import {
  CHAIN_TIME,
  OPERATOR,
  VAULT,
  oracle,
  policy,
  request,
  vault,
} from "./agent-fixtures.ts";

const runtime = "0x0000000000000000000000000000000000000001" as Address;

function facts(overrides: Partial<EvaluationFacts> = {}): EvaluationFacts {
  return {
    request: request(),
    offers: [],
    oracle,
    chainTime: CHAIN_TIME,
    agent: {
      agentId: "7",
      operator: OPERATOR,
      runtime,
      vault: VAULT,
      status: "ACTIVE",
      eligible: true,
    },
    eligible: true,
    vault: vault(),
    runtime,
    expectedAssets: { loanToken: undefined, collateralToken: undefined },
    state: { revision: 0, lastActionAt: 0, pending: false },
    policyHashPinned: null,
    actionsThisHour: 0,
    maxActionsPerHour: 30,
    ...overrides,
  };
}

const model: ModelConfig = {
  baseUrl: "https://model.example/v1",
  apiKey: "test-key",
  name: "test-model",
  timeoutMs: 2_000,
};

function modelAnswer(proposal: Record<string, unknown>): typeof fetch {
  return (async () =>
    new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(proposal) } }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as typeof fetch;
}

test("smart strategy can pick an APR the guard accepts", async () => {
  const f = facts();
  const baseline = evaluate(policy, f);
  assert.equal(baseline.kind, "BID");
  const apr = Math.max(policy.rules.minAprBps, 900);

  const result = await decideWithStrategy({
    policy,
    facts: f,
    strategy: "smart",
    model,
    fetchImpl: modelAnswer({ action: "SUBMIT", aprBps: apr, rationale: "thin competition, safe LTV" }),
  });

  assert.equal(result.source, "smart");
  assert.equal(result.decision.kind, "BID");
  if (result.decision.kind === "BID") {
    assert.equal(result.decision.aprBps, apr);
    assert.match(result.decision.reason, /^smart_/);
  }
});

test("a proposal above the policy ceiling falls back to the rule engine", async () => {
  const f = facts();
  const baseline = evaluate(policy, f);

  const result = await decideWithStrategy({
    policy,
    facts: f,
    strategy: "smart",
    model,
    fetchImpl: modelAnswer({ action: "SUBMIT", aprBps: 9_000, rationale: "greedy" }),
  });

  assert.equal(result.source, "fallback");
  assert.deepEqual(result.decision, baseline);
});

test("the model may abstain on risk", async () => {
  const result = await decideWithStrategy({
    policy,
    facts: facts(),
    strategy: "smart",
    model,
    fetchImpl: modelAnswer({ action: "ABSTAIN", rationale: "oracle age and thin collateral" }),
  });

  assert.equal(result.source, "smart");
  assert.equal(result.decision.kind, "ABSTAIN");
  if (result.decision.kind === "ABSTAIN") {
    assert.equal(result.decision.reason, "smart_abstain");
    assert.match(result.decision.detail ?? "", /oracle age/);
  }
});

test("a failed model call never blocks the deterministic decision", async () => {
  const baseline = evaluate(policy, facts());
  const failing = (async () => {
    throw new Error("network down");
  }) as typeof fetch;

  const result = await decideWithStrategy({
    policy,
    facts: facts(),
    strategy: "smart",
    model,
    fetchImpl: failing,
  });

  assert.equal(result.source, "fallback");
  assert.deepEqual(result.decision, baseline);
});

test("rules strategy never calls the model", async () => {
  let called = false;
  const fetchImpl = (async () => {
    called = true;
    return new Response("{}");
  }) as typeof fetch;

  const result = await decideWithStrategy({
    policy,
    facts: facts(),
    strategy: "rules",
    model,
    fetchImpl,
  });

  assert.equal(called, false);
  assert.equal(result.source, "rules");
});

test("smart strategy requires the model settings", () => {
  assert.throws(
    () =>
      loadConfig({
        env: {
          INSTIFI_API_URL: "http://127.0.0.1:4100",
          AGENT_STRATEGY: "smart",
          LENDER_AGENT_PRIVATE_KEY: `0x${"11".repeat(32)}`,
        } as NodeJS.ProcessEnv,
      }),
    /AGENT_STRATEGY=smart requires/,
  );

  const config = loadConfig({
    env: {
      INSTIFI_API_URL: "http://127.0.0.1:4100",
      AGENT_STRATEGY: "smart",
      MODEL_BASE_URL: "https://model.example/v1",
      MODEL_API_KEY: "key",
      MODEL_NAME: "test-model",
      LENDER_AGENT_PRIVATE_KEY: `0x${"11".repeat(32)}`,
    } as NodeJS.ProcessEnv,
  });
  assert.equal(config.strategy, "smart");
  assert.equal(config.model?.name, "test-model");
});