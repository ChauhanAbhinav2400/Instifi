import { test } from "node:test";
import assert from "node:assert/strict";
import { hashCanonicalJson } from "../apps/api/src/hashing.ts";
import { parsePolicy, policyHash } from "../apps/agent/src/policy.ts";
import { STARTER_POLICY } from "../apps/web/src/features/onboarding/prompts.ts";

/**
 * The invite hash is computed by the API from the web's policy object, and the
 * runtime recomputes it with `parsePolicy` before joining. If the two shapes
 * drift, onboarding fails with `policy_hash_mismatch` after the operator has
 * already signed the invite.
 */
test("the starter policy hashes the same in the console, the API and the runtime", () => {
  const parsed = parsePolicy(STARTER_POLICY);
  const apiHash = hashCanonicalJson(STARTER_POLICY);
  assert.equal(parsed.schemaVersion, "instifi.lender.policy.v1");
  assert.equal(policyHash(parsed).toLowerCase(), apiHash.toLowerCase());
});

test("the starter policy is accepted by the strict runtime schema", () => {
  const parsed = parsePolicy(STARTER_POLICY);
  assert.equal(parsed.objective, "preservation");
  assert.equal(parsed.rules.maxLtvBps, 5000);
  assert.equal(parsed.rules.validUntil, null);
  assert.ok(parsed.rules.minAprBps <= parsed.rules.maxAprBps);
});

test("a flat legacy policy is rejected instead of silently hashing differently", () => {
  const flat = {
    objective: "preservation",
    minAprBps: 500,
    maxAprBps: 2000,
  };
  assert.throws(() => parsePolicy(flat), /schemaVersion/);
});

test("the policy accepts a two-heartbeat oracle window and rejects beyond it", () => {
  const policy = {
    ...STARTER_POLICY,
    rules: { ...STARTER_POLICY.rules, oracleMaxAgeSeconds: 7_200 },
  };
  assert.equal(parsePolicy(policy).rules.oracleMaxAgeSeconds, 7_200);

  const tooWide = {
    ...STARTER_POLICY,
    rules: { ...STARTER_POLICY.rules, oracleMaxAgeSeconds: 7_201 },
  };
  assert.throws(() => parsePolicy(tooWide));
});
