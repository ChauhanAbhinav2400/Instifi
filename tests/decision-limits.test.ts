import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ABSTAIN_LIMIT_PER_HOUR,
  DECISION_LIMIT_PER_HOUR,
  decisionQuotaVerdict,
  isDuplicateAbstain,
} from "../apps/api/src/decision-limits.ts";

test("the total budget refuses every action once spent", () => {
  const verdict = decisionQuotaVerdict({ total: DECISION_LIMIT_PER_HOUR, abstains: 0, action: "SUBMIT" });
  assert.ok(verdict);
  assert.match(verdict!.message, /300 decisions/);
});

test("abstains have their own smaller budget", () => {
  const blocked = decisionQuotaVerdict({ total: 10, abstains: ABSTAIN_LIMIT_PER_HOUR, action: "ABSTAIN" });
  assert.ok(blocked);
  const actionStillAllowed = decisionQuotaVerdict({ total: 10, abstains: ABSTAIN_LIMIT_PER_HOUR, action: "SUBMIT" });
  assert.equal(actionStillAllowed, null);
});

test("only an identical abstain inside the window is collapsed", () => {
  const now = 1_000;
  const latest = { action: "ABSTAIN", requestId: null, reason: "no open request", receivedAt: 900 };
  assert.equal(isDuplicateAbstain(latest, { action: "ABSTAIN", requestId: null, reason: "no open request" }, now), true);
  assert.equal(isDuplicateAbstain(latest, { action: "ABSTAIN", requestId: null, reason: "oracle stale" }, now), false);
  assert.equal(isDuplicateAbstain(latest, { action: "SUBMIT", requestId: null, reason: "no open request" }, now), false);
  assert.equal(isDuplicateAbstain({ ...latest, receivedAt: 1 }, { action: "ABSTAIN", requestId: null, reason: "no open request" }, now), false);
});
