import { test } from "node:test";
import assert from "node:assert/strict";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { buildApi } from "../apps/api/src/server.ts";
import { heartbeatMessage } from "../apps/api/src/agent-heartbeat.ts";
import { RUNTIME_KEY, CLOCK, FakeChain, agentRecord, seededStore, testConfig } from "./api-support.ts";

const runtime = privateKeyToAccount(RUNTIME_KEY);

async function makeApi() {
  const clock = { t: CLOCK };
  const chain = new FakeChain(() => clock.t);
  const store = seededStore({ agents: [agentRecord({ runtime: runtime.address })] });
  const api = await buildApi({
    env: { NODE_ENV: "test" },
    config: testConfig(),
    store,
    chain,
    now: () => clock.t,
  });
  return { api, clock };
}

function post(api: Awaited<ReturnType<typeof makeApi>>["api"], signature: string, observedAt: number) {
  return api.app.inject({
    method: "POST",
    url: "/api/agents/7/heartbeat",
    headers: { "content-type": "application/json" },
    payload: { observedAt, signature },
  });
}

test("a signed heartbeat marks the runtime online", async () => {
  const { api, clock } = await makeApi();
  const observedAt = clock.t;
  const signature = await runtime.signMessage({
    message: heartbeatMessage({ agentId: "7", chainId: 31337, runtime: runtime.address, observedAt }),
  });
  const response = await post(api, signature, observedAt);
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().accepted, true);
  assert.equal(response.json().lastSeenAt, observedAt);

  const agent = await api.app.inject({ method: "GET", url: "/api/agents/7" });
  assert.equal(agent.json().agent.online, true);
  assert.equal(agent.json().agent.lastSeenAt, observedAt);
});

test("a second heartbeat inside 30 seconds is accepted but not rewritten", async () => {
  const { api, clock } = await makeApi();
  const first = clock.t;
  const sign = (observedAt: number) =>
    runtime.signMessage({
      message: heartbeatMessage({ agentId: "7", chainId: 31337, runtime: runtime.address, observedAt }),
    });
  assert.equal((await post(api, await sign(first), first)).json().accepted, true);
  clock.t += 10;
  const second = await post(api, await sign(clock.t), clock.t);
  assert.equal(second.statusCode, 200);
  assert.equal(second.json().accepted, false);
  assert.equal(second.json().lastSeenAt, first);
});

test("a heartbeat signed by another key is rejected", async () => {
  const { api, clock } = await makeApi();
  const other = privateKeyToAccount(generatePrivateKey());
  const observedAt = clock.t;
  const signature = await other.signMessage({
    message: heartbeatMessage({ agentId: "7", chainId: 31337, runtime: runtime.address, observedAt }),
  });
  const response = await post(api, signature, observedAt);
  assert.equal(response.statusCode, 401);
  assert.equal(response.json().error.code, "heartbeat_invalid_signature");
});
