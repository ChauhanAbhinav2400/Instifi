import { test } from "node:test";
import assert from "node:assert/strict";
import { isOnline, heartbeatMessage, ONLINE_WINDOW_SECONDS } from "../apps/api/src/agent-heartbeat.ts";

test("the heartbeat message is stable line by line", () => {
  assert.equal(
    heartbeatMessage({ agentId: "7", chainId: 296, runtime: "0xABC", observedAt: 1_700_000_000 }),
    [
      "instifi.heartbeat.v1",
      "agentId: 7",
      "chainId: 296",
      "runtime: 0xabc",
      "observedAt: 1700000000",
    ].join("\n"),
  );
});

test("online means inside the window and not in the future", () => {
  const now = 1_000_000;
  assert.equal(isOnline(now - 10, now), true);
  assert.equal(isOnline(now - ONLINE_WINDOW_SECONDS, now), true);
  assert.equal(isOnline(now - ONLINE_WINDOW_SECONDS - 1, now), false);
  assert.equal(isOnline(now + 5, now), false);
  assert.equal(isOnline(null, now), false);
});
