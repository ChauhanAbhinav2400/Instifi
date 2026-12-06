import { test } from "node:test";
import assert from "node:assert/strict";
import { buildApi } from "../apps/api/src/server.ts";
import { MarketClient, type FetchLike } from "../apps/agent/src/market.ts";
import { CLOCK, FakeChain, seededStore, testConfig } from "./api-support.ts";

test("MarketClient.listOpenRequests passes the API's strict query validation", async () => {
  const api = await buildApi({
    env: { NODE_ENV: "test" },
    config: testConfig(),
    store: seededStore({}),
    chain: new FakeChain(() => CLOCK),
    now: () => CLOCK,
  });
  const urls: string[] = [];
  const fetchImpl: FetchLike = async (input) => {
    const url = new URL(String(input));
    urls.push(url.pathname + url.search);
    const response = await api.app.inject({ method: "GET", url: url.pathname + url.search });
    return new Response(response.body, { status: response.statusCode });
  };
  // chainId is configured, as in every signing mode; it must not leak into the query.
  const market = new MarketClient({ apiUrl: "http://127.0.0.1:4000", chainId: 31337, fetchImpl });
  const page = await market.listOpenRequests();
  assert.ok(Array.isArray(page.items));
  assert.equal(urls.length, 1);
  assert.ok(!urls[0].includes("chainId"), urls[0]);
  await api.close();
});
