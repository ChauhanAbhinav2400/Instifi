import { test } from "node:test";
import assert from "node:assert/strict";
import { privateKeyToAccount } from "viem/accounts";
import { buildApi } from "../apps/api/src/server.ts";
import { heartbeatMessage as apiMessage } from "../apps/api/src/agent-heartbeat.ts";
import { Heartbeat, heartbeatMessage } from "../apps/agent/src/heartbeat.ts";
import { createSigner } from "../apps/agent/src/signer.ts";
import { RUNTIME_KEY, CLOCK, FakeChain, agentRecord, seededStore, testConfig } from "./api-support.ts";
import type { FetchLike } from "../apps/agent/src/market.ts";

const runtime = privateKeyToAccount(RUNTIME_KEY);

test("the runtime signs exactly the message the API verifies", () => {
  const input = { agentId: "7", chainId: 296, runtime: runtime.address, observedAt: 1_700_000_000 };
  assert.equal(heartbeatMessage(input), apiMessage(input));
});

test("Heartbeat.beat() marks the agent Online through the real route", async () => {
  const store = seededStore({ agents: [agentRecord({ runtime: runtime.address })] });
  const api = await buildApi({
    env: { NODE_ENV: "test" },
    config: testConfig(),
    store,
    chain: new FakeChain(() => CLOCK),
    now: () => CLOCK,
  });
  const calls: string[] = [];
  // Route the runtime's fetch into Fastify's inject so no port is opened.
  const fetchImpl: FetchLike = async (input, init) => {
    const url = new URL(String(input));
    calls.push(`${init?.method} ${url.pathname}`);
    const response = await api.app.inject({
      method: (init?.method ?? "GET") as "POST",
      url: url.pathname,
      headers: init?.headers as Record<string, string>,
      payload: init?.body as string,
    });
    return new Response(response.body, { status: response.statusCode });
  };
  const signer = createSigner({ provider: "env", privateKey: RUNTIME_KEY });
  const heartbeat = new Heartbeat({
    apiUrl: "http://127.0.0.1:4000/",
    agentId: "7",
    chainId: 31337,
    runtime: await signer.address(),
    signer,
    now: () => CLOCK,
    fetchImpl,
  });

  assert.equal(await heartbeat.beat(), true);
  assert.deepEqual(calls, ["POST /api/agents/7/heartbeat"]);
  const agent = await api.app.inject({ method: "GET", url: "/api/agents/7" });
  assert.equal(agent.json().agent.online, true);
  assert.equal(agent.json().agent.lastSeenAt, CLOCK);
  await api.close();
});

test("a failed beat is logged, not thrown", async () => {
  const warnings: string[] = [];
  const heartbeat = new Heartbeat({
    apiUrl: "http://127.0.0.1:9",
    agentId: "7",
    chainId: 31337,
    runtime: runtime.address,
    signer: { signMessage: (text) => runtime.signMessage({ message: text }) },
    logger: { debug: () => undefined, warn: (event) => void warnings.push(event) },
    fetchImpl: async () => {
      throw new Error("connection refused");
    },
  });
  assert.equal(await heartbeat.beat(), false);
  assert.deepEqual(warnings, ["heartbeat.failed"]);
});

test("start() beats immediately and on every interval until stopped", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let beats = 0;
  const heartbeat = new Heartbeat({
    apiUrl: "http://x",
    agentId: "7",
    chainId: 1,
    runtime: runtime.address,
    signer: { signMessage: async () => "0x" as const },
    intervalSeconds: 60,
    fetchImpl: async () => {
      beats += 1;
      return new Response("{}", { status: 200 });
    },
  });
  const controller = new AbortController();
  heartbeat.start(controller.signal);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(beats, 1);
  t.mock.timers.tick(60_000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(beats, 2);
  controller.abort();
  t.mock.timers.tick(120_000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(beats, 2);
});
