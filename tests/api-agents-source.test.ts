import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildApi } from "../apps/api/src/server.ts";
import { CLOCK, FakeChain, agentRecord, seededStore, testConfig } from "./api-support.ts";

class CountingChain extends FakeChain {
  agentReads = 0;
  vaultReads = 0;
  override async getAgent(agentId: string) {
    this.agentReads += 1;
    return super.getAgent(agentId);
  }
  override async vaultAccounting(vault: string) {
    this.vaultReads += 1;
    return super.vaultAccounting(vault);
  }
}

test("source=db serves the overview's count fields without per-agent chain reads", async () => {
  const chain = new CountingChain(() => CLOCK);
  const api = await buildApi({
    env: { NODE_ENV: "test" },
    config: testConfig(),
    store: seededStore({
      agents: [
        agentRecord({ agentId: "7", lastSeenAt: CLOCK - 10 }),
        agentRecord({ agentId: "8", status: "PAUSED" }),
      ],
    }),
    chain,
    now: () => CLOCK,
  });
  const response = await api.app.inject({ method: "GET", url: "/api/agents?source=db&limit=100" });
  assert.equal(response.statusCode, 200);
  const agents = response.json().agents as Array<{
    agentId: string;
    status: string;
    online: boolean;
    vaultAccounting: { availableLiquidity: string };
  }>;
  assert.equal(agents.length, 2);
  const seven = agents.find((agent) => agent.agentId === "7")!;
  assert.equal(seven.status, "ACTIVE");
  assert.equal(seven.online, true);
  assert.equal(typeof seven.vaultAccounting.availableLiquidity, "string");
  assert.equal(chain.agentReads, 0);
  assert.equal(chain.vaultReads, 0);
  await api.app.close();
});

test("the overview counts from synced rows and ranks lenders from live accounting", () => {
  const page = readFileSync(
    fileURLToPath(new URL("../apps/web/src/features/overview/OverviewPage.tsx", import.meta.url)),
    "utf8",
  );
  assert.ok(page.includes('"/api/agents?source=db&limit=100", {\n    interval: POLL.live'));
  assert.ok(page.includes('"/api/agents?limit=100", {\n    interval: POLL.slow'));
  assert.ok(page.includes('"/api/vaults/summary"'));
});
