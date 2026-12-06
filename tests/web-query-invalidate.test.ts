import { test } from "node:test";
import assert from "node:assert/strict";
import { matchesInvalidate } from "../apps/web/src/api/query.ts";

const AGENT_PREFIXES = ["/api/agents", "/api/fleet"];
const ONBOARDING_EXCEPT = ["/api/agents/onboard"];

test("agent and decision events skip the onboarding queue", () => {
  assert.equal(
    matchesInvalidate(
      "/api/agents/onboard?operator=0xabc&status=CONSENTED",
      AGENT_PREFIXES,
      ONBOARDING_EXCEPT,
    ),
    false,
  );
  assert.equal(
    matchesInvalidate("/api/agents?operator=0xabc", AGENT_PREFIXES, ONBOARDING_EXCEPT),
    true,
  );
  assert.equal(matchesInvalidate("/api/agents/42/offers", AGENT_PREFIXES, ONBOARDING_EXCEPT), true);
  assert.equal(matchesInvalidate("/api/fleet", AGENT_PREFIXES, ONBOARDING_EXCEPT), true);
});

test("onboarding events still invalidate the queue", () => {
  assert.equal(
    matchesInvalidate("/api/agents/onboard?operator=0xabc", ["/api/agents/onboard"], []),
    true,
  );
});

test("unrelated paths never match", () => {
  assert.equal(matchesInvalidate("/api/loans", AGENT_PREFIXES, ONBOARDING_EXCEPT), false);
  assert.equal(matchesInvalidate("/api/health", AGENT_PREFIXES, ONBOARDING_EXCEPT), false);
});

test("a write refetches now and again after the API balance cache window", async (t) => {
  const { invalidateAfterWrite, WRITE_SETTLE_MS } = await import("../apps/web/src/api/query.ts");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls: Array<string | string[]> = [];
  invalidateAfterWrite(["/api/balances"], { run: (prefix) => calls.push(prefix) });
  assert.equal(calls.length, 1);
  t.mock.timers.tick(WRITE_SETTLE_MS - 1);
  assert.equal(calls.length, 1);
  t.mock.timers.tick(1);
  assert.deepEqual(calls, [["/api/balances"], ["/api/balances"]]);
  assert.ok(WRITE_SETTLE_MS > 3_000, "must outlast the API's 3 s balance cache");
});
