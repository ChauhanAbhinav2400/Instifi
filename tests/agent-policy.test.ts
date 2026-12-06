import test from "node:test";
import assert from "node:assert/strict";
import { keccak256, stringToHex } from "viem";
import {
  assertPolicyBounds,
  canonicalJson,
  parsePolicy,
  policyHash,
  policyHashInput,
  PolicyError,
} from "../apps/agent/src/policy.ts";
import { evaluate, type EvaluationFacts } from "../apps/agent/src/engine.ts";
import { policy, request, vault, oracle, REGISTRY, MARKETPLACE, ORACLE, VAULT, OPERATOR, CHAIN_TIME } from "./agent-fixtures.ts";
import type { Address } from "../apps/agent/src/types.ts";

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

test("policy_accepts_valid_rules", () => {
  const parsed = parsePolicy(policy);
  assert.equal(parsed.schemaVersion, "instifi.lender.policy.v1");
  assert.equal(parsed.rules.maxPrincipal, "250000000000");
});

test("policy_rejects_unknown_keys", () => {
  const invalid = { ...policy, watcher: { enabled: true } };
  assert.throws(() => parsePolicy(invalid), (error: unknown) => {
    assert.ok(error instanceof PolicyError);
    assert.equal(error.code, "invalid_policy");
    return true;
  });
});

test("policy_rejects_float_principal", () => {
  const invalid = {
    ...policy,
    rules: { ...policy.rules, maxPrincipal: 250000000000.5 },
  };
  assert.throws(() => parsePolicy(invalid), PolicyError);
});

test("policy_rejects_cross_field_bounds", () => {
  const invalid = {
    ...policy,
    rules: {
      ...policy.rules,
      minAprBps: 2000,
      maxAprBps: 1000,
      minMonths: 18,
      maxMonths: 6,
      maxLtvBps: 7500,
    },
  };
  assert.throws(() => parsePolicy(invalid), (error: unknown) => {
    assert.ok(error instanceof PolicyError);
    assert.equal(error.code, "policy_bounds");
    assert.ok(error.issues.length >= 2);
    return true;
  });
});

test("policy_hash_is_stable_and_rules_only", () => {
  const canonical = canonicalJson(policyHashInput(policy));
  assert.equal(
    canonical,
    '{"objective":"preservation","rules":{"maxAprBps":1450,"maxLtvBps":6500,"maxMonths":12,"maxPrincipal":"250000000000","maxRevisions":2,"maxUtilizationBps":8000,"minAprBps":480,"minImprovementBps":25,"minMonths":3,"offerValiditySeconds":900,"oracleMaxAgeSeconds":300,"repriceCooldownSeconds":90,"validUntil":null},"schemaVersion":"instifi.lender.policy.v1"}',
  );
  const expected = keccak256(stringToHex(canonical));
  assert.equal(policyHash(policy), expected);

  const runtimeConfigChanged = {
    policy: JSON.parse(JSON.stringify(policy)),
    watcher: { enabled: true, pollIntervalSeconds: 1 },
    apiUrl: "https://elsewhere.example",
  };
  assert.equal(policyHash(runtimeConfigChanged.policy), expected);
  assert.equal(runtimeConfigChanged.policy.rules.minAprBps, 480);
});

test("policy_bounds_guard_rejects_impossible_bounds", () => {
  assert.throws(
    () =>
      assertPolicyBounds({
        ...policy,
        rules: { ...policy.rules, maxPrincipal: "0" },
      }),
    (error: unknown) => {
      assert.ok(error instanceof PolicyError);
      assert.equal(error.code, "policy_bounds");
      return true;
    },
  );
});

test("guard_order_short_circuits_principal_limit", () => {
  const decision = evaluate(policy, facts({ request: request({ principal: "300000000000" }) }));
  assert.equal(decision.kind, "ABSTAIN");
  assert.equal(decision.kind === "ABSTAIN" ? decision.reason : "", "principal_limit");
});

test("guard_order_short_circuits_term_limit", () => {
  const decision = evaluate(policy, facts({ request: request({ durationMonths: 24 }) }));
  assert.equal(decision.kind, "ABSTAIN");
  assert.equal(decision.kind === "ABSTAIN" ? decision.reason : "", "term_limit");
});

test("stale_oracle_abstains", () => {
  const decision = evaluate(
    policy,
    facts({ oracle: { ...oracle, updatedAt: CHAIN_TIME - 301, fresh: true } }),
  );
  assert.equal(decision.kind, "ABSTAIN");
  assert.equal(decision.kind === "ABSTAIN" ? decision.reason : "", "oracle_stale");
});

test("ltv_exceeded_at_request_max_collateral", () => {
  const decision = evaluate(
    policy,
    facts({ request: request({ maxCollateral: "20000000000000000000" }) }),
  );
  assert.equal(decision.kind, "ABSTAIN");
  assert.equal(decision.kind === "ABSTAIN" ? decision.reason : "", "ltv_exceeded");
});

test("utilization_limit_blocks_post_action_reservation", () => {
  const decision = evaluate(
    policy,
    facts({ vault: vault({ availableLiquidity: "100000000000", totalReserved: "100000000000" }) }),
  );
  assert.equal(decision.kind, "ABSTAIN");
  assert.equal(decision.kind === "ABSTAIN" ? decision.reason : "", "utilization_limit");
});

test("policy_hash_mismatch_is_fatal", () => {
  const decision = evaluate(
    policy,
    facts({ policyHashPinned: keccak256(stringToHex("other")) }),
  );
  assert.equal(decision.kind, "ABSTAIN");
  if (decision.kind === "ABSTAIN") {
    assert.equal(decision.reason, "policy_hash_mismatch");
    assert.equal(decision.fatal, true);
  }
});

test("healthy_request_produces_bid", () => {
  const decision = evaluate(policy, facts());
  assert.equal(decision.kind, "BID");
  if (decision.kind === "BID") {
    assert.ok(decision.aprBps >= policy.rules.minAprBps);
    assert.ok(decision.aprBps <= policy.rules.maxAprBps);
    assert.ok(decision.collateral > 0n);
    assert.equal(decision.expiresAt, CHAIN_TIME + policy.rules.offerValiditySeconds);
  }
});

test("expired_own_offer_is_cancelled_even_behind_a_live_one", () => {
  const own = (offerId: string, expiresAt: number) => ({
    offerId,
    requestId: "42",
    agentId: "7",
    aprBps: 600,
    collateral: "100",
    expiresAt,
    status: "RESERVED",
    reservedAmount: "100000000000",
  });
  const decision = evaluate(
    policy,
    facts({ offers: [own("9", CHAIN_TIME + 300), own("8", CHAIN_TIME - 1)] }),
  );
  assert.equal(decision.kind, "CANCEL");
  assert.equal(decision.kind === "CANCEL" ? decision.offerId : "", "8");
  assert.equal(decision.kind === "CANCEL" ? decision.reason : "", "offer_expired");
});

test("expired_live_offer_from_chain_is_cancelled_when_missing_from_the_list", () => {
  const live = {
    offerId: "5",
    requestId: "42",
    agentId: "7",
    aprBps: 600,
    collateral: "100",
    expiresAt: CHAIN_TIME - 10,
    status: "RESERVED",
    reservedAmount: "100000000000",
  };
  const decision = evaluate(policy, facts({ offers: [], liveOffer: live }));
  assert.equal(decision.kind, "CANCEL");
  assert.equal(decision.kind === "CANCEL" ? decision.offerId : "", "5");
});

test("expired_request_cancels_own_offer", () => {
  const ownOffer = {
    offerId: "9",
    requestId: "42",
    agentId: "7",
    aprBps: 600,
    collateral: "100",
    expiresAt: CHAIN_TIME + 300,
    status: "RESERVED",
    reservedAmount: "100000000000",
  };
  const decision = evaluate(
    policy,
    facts({
      request: request({ expiresAt: CHAIN_TIME - 1 }),
      offers: [ownOffer],
      liveOffer: ownOffer,
      state: { revision: 0, lastActionAt: 0, pending: false },
      expectedAssets: { loanToken: undefined, collateralToken: undefined },
    }),
  );
  assert.equal(decision.kind, "CANCEL");
  assert.equal(decision.kind === "CANCEL" ? decision.offerId : "", "9");
});