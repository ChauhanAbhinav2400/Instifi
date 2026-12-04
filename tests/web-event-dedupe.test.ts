import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_TRACKED_ONBOARDING,
  firstOnboardingTransition,
  onboardingEventKey,
} from "../apps/web/src/api/event-dedupe.ts";

test("repeated EXPIRED frames from a list read invalidate only once", () => {
  const seen = new Set<string>();
  const expired = { inviteId: "a".repeat(32), status: "EXPIRED" };

  // The onboarding list route re-runs lazy expiry on every GET and republishes
  // the same frame. This is what invalidated the list that produced it.
  assert.equal(firstOnboardingTransition(seen, expired), true);
  for (let index = 0; index < 100; index += 1) {
    assert.equal(firstOnboardingTransition(seen, { ...expired }), false);
  }
});

test("a real status transition still invalidates", () => {
  const seen = new Set<string>();
  const inviteId = "b".repeat(32);

  assert.equal(firstOnboardingTransition(seen, { inviteId, status: "INVITED" }), true);
  assert.equal(firstOnboardingTransition(seen, { inviteId, status: "CONSENTED" }), true);
  assert.equal(firstOnboardingTransition(seen, { inviteId, status: "REGISTERED" }), true);
  // A different invite with the same status is also a new frame.
  assert.equal(firstOnboardingTransition(seen, { inviteId: "c".repeat(32), status: "CONSENTED" }), true);
});

test("malformed frames fail open instead of dropping an update", () => {
  const seen = new Set<string>();
  assert.equal(firstOnboardingTransition(seen, null), true);
  assert.equal(firstOnboardingTransition(seen, "EXPIRED"), true);
  assert.equal(firstOnboardingTransition(seen, { inviteId: "only-id" }), true);
  assert.equal(onboardingEventKey({ inviteId: 7, status: "EXPIRED" }), null);
});

test("tracking stays bounded", () => {
  const seen = new Set<string>();
  for (let index = 0; index < MAX_TRACKED_ONBOARDING + 25; index += 1) {
    firstOnboardingTransition(seen, { inviteId: `invite-${index}`, status: "EXPIRED" });
  }
  assert.ok(seen.size <= MAX_TRACKED_ONBOARDING);
  // The most recent invite is still remembered.
  assert.equal(firstOnboardingTransition(seen, { inviteId: `invite-${MAX_TRACKED_ONBOARDING + 24}`, status: "EXPIRED" }), false);
});
