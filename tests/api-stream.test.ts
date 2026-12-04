import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { buildApi } from "../apps/api/src/server.ts";
import { MemoryStore } from "../apps/api/src/store.ts";
import { CLOCK, FakeChain, testConfig } from "./api-support.ts";

async function startApi() {
  const clock = { t: CLOCK };
  const api = await buildApi({
    env: { NODE_ENV: "test" },
    config: testConfig(),
    store: new MemoryStore(),
    chain: new FakeChain(() => clock.t),
    now: () => clock.t,
  });
  await api.app.listen({ port: 0, host: "127.0.0.1" });
  const address = api.app.server.address() as AddressInfo;
  return { api, clock, base: `http://127.0.0.1:${address.port}` };
}

async function readUntil(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  predicate: (text: string) => boolean,
  timeoutMs = 5_000,
): Promise<string> {
  const decoder = new TextDecoder();
  let text = "";
  const deadline = Date.now() + timeoutMs;
  while (!predicate(text)) {
    if (Date.now() > deadline) throw new Error(`SSE timeout. Received:\n${text}`);
    const chunk = await reader.read();
    if (chunk.done) break;
    text += decoder.decode(chunk.value, { stream: true });
  }
  return text;
}

test("SSE sends hello, publishes live frames, and snapshots an expired cursor", async () => {
  const { api, clock, base } = await startApi();

  const first = await fetch(`${base}/api/stream`, { headers: { accept: "text/event-stream" } });
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("content-type")?.startsWith("text/event-stream"), true);
  assert.equal(first.headers.get("x-accel-buffering"), "no");
  const reader = first.body!.getReader();
  const hello = await readUntil(reader, (text) => text.includes("event: hello"));
  assert.match(hello, /retry: 3000/);
  assert.match(hello, /event: hello/);
  const helloData = JSON.parse(
    hello.split("event: hello\ndata: ")[1]!.split("\n\n")[0]!,
  ) as Record<string, unknown>;
  assert.equal(helloData.type, "hello");
  assert.equal(helloData.chainId, 31337);
  assert.equal(helloData.resumed, false);

  const frame = api.ctx.events.publish("test.event", { ok: true });
  const live = await readUntil(reader, (text) => text.includes("event: test.event"));
  assert.match(live, new RegExp(`id: ${frame.id}`));
  assert.match(live, /"type":"test.event"/);
  await reader.cancel();

  // A cursor outside retention produces a snapshot, never a silent gap.
  const expired = await fetch(`${base}/api/stream`, {
    headers: { accept: "text/event-stream", "last-event-id": "31337:1:999" },
  });
  const expiredReader = expired.body!.getReader();
  const snapshot = await readUntil(expiredReader, (text) => text.includes("event: snapshot"));
  assert.match(snapshot, /"reason":"cursor_expired"/);
  await expiredReader.cancel();

  // A reused frame id resumes without replaying older frames.
  api.ctx.events.publish("test.second", { ok: true });
  const resumed = await fetch(`${base}/api/stream`, {
    headers: { accept: "text/event-stream", "last-event-id": frame.id },
  });
  const resumedReader = resumed.body!.getReader();
  const resumedText = await readUntil(resumedReader, (text) =>
    text.includes("event: test.second"),
  );
  assert.match(resumedText, /"resumed":true/);
  await resumedReader.cancel();

  void clock;
  await api.close();
});