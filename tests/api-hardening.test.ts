import { test } from "node:test";
import assert from "node:assert/strict";
import type { ServerResponse } from "node:http";
import { encodeAbiParameters, keccak256, pad, toHex } from "viem";
import { buildApi } from "../apps/api/src/server.ts";
import { MemoryStore } from "../apps/api/src/store.ts";
import { SseHub } from "../apps/api/src/events.ts";
import { createFaucet } from "../apps/api/src/faucet.ts";
import { isEmptyStruct, metadataHashesFromLogs } from "../apps/api/src/chain.ts";
import { ADDR, CLOCK, OPERATOR_KEY, FakeChain, testConfig } from "./api-support.ts";

const jsonHeaders = { "content-type": "application/json" };

test("a spoofed X-Forwarded-For does not open a fresh rate-limit bucket", async () => {
  const api = await buildApi({
    env: { NODE_ENV: "test" },
    config: testConfig(),
    store: new MemoryStore(),
    chain: new FakeChain(() => CLOCK),
    now: () => CLOCK,
  });

  const statuses: number[] = [];
  for (let i = 0; i < 61; i += 1) {
    const response = await api.app.inject({
      method: "POST",
      url: "/api/faucet",
      headers: { ...jsonHeaders, "x-forwarded-for": `10.0.0.${i}` },
      payload: {},
    });
    statuses.push(response.statusCode);
  }

  // Without trusted proxies the header is ignored, so the 61st request hits the
  // route budget instead of starting again under a new address.
  assert.equal(statuses.at(-1), 429);
  assert.ok(statuses.filter((code) => code === 429).length >= 1);
  await api.close();
});

test("trusted proxy hops are opt-in", async () => {
  const trusted = await buildApi({
    env: { NODE_ENV: "test", TRUST_PROXY: "1" },
    config: testConfig(),
    store: new MemoryStore(),
    chain: new FakeChain(() => CLOCK),
    now: () => CLOCK,
  });

  const statuses: number[] = [];
  for (let i = 0; i < 5; i += 1) {
    const response = await trusted.app.inject({
      method: "POST",
      url: "/api/faucet",
      headers: { ...jsonHeaders, "x-forwarded-for": `10.1.0.${i}` },
      payload: {},
    });
    statuses.push(response.statusCode);
  }

  assert.deepEqual(statuses, [400, 400, 400, 400, 400]);
  await trusted.close();
});

test("a zero-filled chain struct is not a record", () => {
  const zero = "0x0000000000000000000000000000000000000000";
  assert.equal(isEmptyStruct({ borrower: zero, createdAt: "5" }, "borrower", "createdAt"), true);
  assert.equal(isEmptyStruct({ borrower: ADDR(1), createdAt: "0" }, "borrower", "createdAt"), true);
  assert.equal(isEmptyStruct({ borrower: ADDR(1), createdAt: "5" }, "borrower", "createdAt"), false);
});

test("an SSE client is dropped at the queue limit, not one frame past it", async () => {
  const hub = new SseHub(296, () => CLOCK);
  let ended = false;
  // `write` reports backpressure and the drain callback never fires, which is
  // how a wedged socket looks to the hub.
  const res = {
    writeHead: () => res,
    write: () => false,
    once: () => res,
    on: () => res,
    end: () => {
      ended = true;
    },
  };
  void hub.attach(res as unknown as ServerResponse, "127.0.0.1", undefined);

  // A socket that never drains its write callbacks is the slow client this
  // limit exists for.
  for (let i = 0; i < 1_000; i += 1) hub.publish("test.event", { i });
  assert.equal(hub.clientCount, 1);
  assert.equal(hub.dropped, 0);

  hub.publish("test.event", { i: 1_000 });
  assert.equal(hub.clientCount, 0);
  assert.equal(hub.dropped, 1);
  assert.equal(ended, true);
});

test("production refuses raw signing keys unless ALLOW_RAW_KEYS opts in", () => {
  const config = testConfig({ rpcUrl: "http://127.0.0.1:8545" });

  const blocked = createFaucet(config, {
    NODE_ENV: "production",
    FAUCET_PRIVATE_KEY: OPERATOR_KEY,
  });
  assert.equal(blocked.kind, "unavailable");
  assert.match(String(blocked.reason), /ALLOW_RAW_KEYS/);

  const allowed = createFaucet(config, {
    NODE_ENV: "production",
    ALLOW_RAW_KEYS: "1",
    FAUCET_PRIVATE_KEY: OPERATOR_KEY,
  });
  assert.equal(allowed.kind, "local");
});

test("metadata hashes are read from the HashesSet event, not the tx hash alone", () => {
  const registry = ADDR(0x3);
  const metadataHash = `0x${"11".repeat(32)}`;
  const policyHash = `0x${"22".repeat(32)}`;
  const topic = keccak256(toHex("HashesSet(uint64,bytes32,bytes32,uint64)"));
  const data = encodeAbiParameters(
    [{ type: "bytes32" }, { type: "bytes32" }, { type: "uint64" }],
    [metadataHash as `0x${string}`, policyHash as `0x${string}`, 1n],
  );
  const log = { address: registry, topics: [topic, pad(toHex(7n), { size: 32 })] as string[], data };

  assert.deepEqual(metadataHashesFromLogs([log], registry, "7"), { metadataHash, policyHash });
  assert.equal(metadataHashesFromLogs([log], registry, "8"), null);
  assert.equal(metadataHashesFromLogs([log], ADDR(0x9), "7"), null);
  assert.equal(metadataHashesFromLogs([], registry, "7"), null);
});
test("a blank FAUCET_PRIVATE_KEY falls back to KEEPER_PRIVATE_KEY", () => {
  const config = { ...testConfig(), rpcUrl: "http://127.0.0.1:8545" };
  // `.env.example` ships `FAUCET_PRIVATE_KEY=`; that empty string used to win
  // over the keeper key and left the local faucet unavailable.
  const faucet = createFaucet(config, {
    NODE_ENV: "development",
    FAUCET_PRIVATE_KEY: "",
    KEEPER_PRIVATE_KEY: OPERATOR_KEY,
  });
  assert.equal(faucet.kind, "local");

  const none = createFaucet(config, { NODE_ENV: "development", FAUCET_PRIVATE_KEY: "  " });
  assert.equal(none.kind, "unavailable");
});
