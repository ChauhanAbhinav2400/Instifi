import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { matchesInvalidate } from "../apps/web/src/api/query.ts";
import { FAMILIES } from "../apps/web/src/api/stream.ts";

const AGENT_PREFIXES = FAMILIES.agents;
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
  assert.equal(matchesInvalidate("/api/vaults/summary", AGENT_PREFIXES, ONBOARDING_EXCEPT), true);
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

test("vault-moving projection events refresh the vault summary", () => {
  for (const kind of ["agents", "market", "loans"] as const) {
    assert.ok(FAMILIES[kind].includes("/api/vaults/summary"), kind);
  }
});

// These prefixes match no API route, so invalidating them refreshes nothing.
const DEAD_KEYS = ['"/api/fleet"', '"/api/offers"', '"/api/requests"'];

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });
}

test("no invalidation list names a route that does not exist", () => {
  const root = fileURLToPath(new URL("../apps/web/src", import.meta.url));
  for (const kind of Object.keys(FAMILIES) as Array<keyof typeof FAMILIES>) {
    for (const key of DEAD_KEYS) assert.ok(!FAMILIES[kind].includes(JSON.parse(key)), `${kind} ${key}`);
  }
  const offenders = sources(root)
    // The wallet provider is owned elsewhere; normalize.ts maps a legacy body, not a key.
    .filter((path) => !path.includes("/wallet/") && !path.endsWith("normalize.ts"))
    .filter((path) => {
      const text = readFileSync(path, "utf8");
      return DEAD_KEYS.some((key) => text.includes(key));
    });
  assert.deepEqual(offenders, []);
});
