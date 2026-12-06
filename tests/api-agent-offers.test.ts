import { test } from "node:test";
import assert from "node:assert/strict";
import { buildApi } from "../apps/api/src/server.ts";
import { CLOCK, FakeChain, agentRecord, offerRecord, seededStore, testConfig } from "./api-support.ts";

async function makeApi() {
  const chain = new FakeChain(() => CLOCK);
  const store = seededStore({
    agents: [agentRecord()],
    offers: [
      offerRecord({ offerId: "17", status: "RESERVED" }),
      offerRecord({ offerId: "18", status: "EXPIRED" }),
      offerRecord({ offerId: "19", status: "ACCEPTED" }),
      offerRecord({ offerId: "20", agentId: "8", status: "RESERVED" }),
    ],
  });
  const api = await buildApi({
    env: { NODE_ENV: "test" },
    config: testConfig(),
    store,
    chain,
    now: () => CLOCK,
  });
  return api;
}

test("agent offers honour the status filter", async () => {
  const api = await makeApi();
  const reserved = await api.app.inject({ method: "GET", url: "/api/agents/7/offers?status=RESERVED" });
  assert.equal(reserved.statusCode, 200);
  assert.deepEqual(
    reserved.json().offers.map((offer: { offerId: string }) => offer.offerId),
    ["17"],
  );

  const all = await api.app.inject({ method: "GET", url: "/api/agents/7/offers" });
  assert.equal(all.statusCode, 200);
  assert.deepEqual(
    all.json().offers.map((offer: { offerId: string }) => offer.offerId).sort(),
    ["17", "18", "19"],
  );
  await api.app.close();
});

test("agent offers reject an unknown status", async () => {
  const api = await makeApi();
  const response = await api.app.inject({ method: "GET", url: "/api/agents/7/offers?status=LIVE" });
  assert.equal(response.statusCode, 400);
  await api.app.close();
});
