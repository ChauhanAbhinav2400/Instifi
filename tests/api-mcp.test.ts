import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryStore } from "../apps/api/src/store.ts";
import { buildApi } from "../apps/api/src/server.ts";
import { ADDR, CLOCK, FakeChain, agentRecord, requestRecord, seededStore, testConfig } from "./api-support.ts";

async function makeApi(store: MemoryStore) {
  const clock = { t: CLOCK };
  const chain = new FakeChain(() => clock.t);
  const api = await buildApi({
    env: { NODE_ENV: "test" },
    config: testConfig(),
    store,
    chain,
    now: () => clock.t,
  });
  return { api, chain, clock };
}

async function rpc(
  api: Awaited<ReturnType<typeof makeApi>>["api"],
  body: Record<string, unknown>,
): Promise<any> {
  const response = await api.app.inject({
    method: "POST",
    url: "/mcp",
    headers: { "content-type": "application/json", accept: "application/json" },
    payload: body,
  });
  return response;
}

test("MCP initialize and tools/list match the read-only catalog", async () => {
  const { api } = await makeApi(new MemoryStore());
  const init = await rpc(api, {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1" } },
  });
  assert.equal(init.statusCode, 200);
  assert.equal(init.json().result.serverInfo.name, "InstiFi Platform");
  assert.equal(init.json().result.capabilities.tools.listChanged, false);

  const list = await rpc(api, { jsonrpc: "2.0", id: 2, method: "tools/list" });
  const names = list.json().result.tools.map((tool: { name: string }) => tool.name).sort();
  assert.deepEqual(names, [
    "get_agent_profile",
    "get_available_liquidity",
    "get_offers",
    "get_open_requests",
    "get_oracle",
    "get_request",
    "list_agents",
    "resolve_agent_ens",
  ]);
  for (const tool of list.json().result.tools) {
    assert.equal(tool.inputSchema.type, "object");
    assert.equal(tool.inputSchema.additionalProperties, false);
  }
  await api.close();
});

test("MCP tool errors are typed and never throw protocol errors", async () => {
  const { api } = await makeApi(new MemoryStore());
  const missing = await rpc(api, {
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: { name: "get_agent_profile", arguments: { agentId: "999" } },
  });
  assert.equal(missing.statusCode, 200);
  const result = missing.json().result;
  assert.equal(result.isError, true);
  assert.equal(result.content[0].type, "text");
  const payload = JSON.parse(result.content[0].text);
  assert.equal(payload.error, "agent_not_found");
  assert.equal(payload.agentId, "999");

  const unknownTool = await rpc(api, {
    jsonrpc: "2.0",
    id: 4,
    method: "tools/call",
    params: { name: "drop_tables", arguments: {} },
  });
  assert.equal(unknownTool.statusCode, 200);
  assert.equal(unknownTool.json().error.code, -32602);
  assert.equal(unknownTool.json().error.data.code, "mcp_tool_not_found");

  const badArgs = await rpc(api, {
    jsonrpc: "2.0",
    id: 5,
    method: "tools/call",
    params: { name: "get_request", arguments: { requestId: "0" } },
  });
  assert.equal(badArgs.statusCode, 200);
  assert.equal(badArgs.json().error.code, -32602);
  assert.equal(badArgs.json().error.data.code, "mcp_invalid_arguments");

  const unknownMethod = await rpc(api, { jsonrpc: "2.0", id: 6, method: "resources/list" });
  assert.equal(unknownMethod.json().error.code, -32601);

  const get = await api.app.inject({ method: "GET", url: "/mcp" });
  assert.equal(get.statusCode, 405);
  assert.equal(get.json().error.code, "method_not_allowed");

  const del = await api.app.inject({ method: "DELETE", url: "/mcp" });
  assert.equal(del.statusCode, 405);
  await api.close();
});

test("MCP reads chain-backed liquidity with blockNumber and asOf", async () => {
  const store = seededStore({ agents: [agentRecord()] });
  const { api } = await makeApi(store);
  const response = await rpc(api, {
    jsonrpc: "2.0",
    id: 7,
    method: "tools/call",
    params: { name: "get_available_liquidity", arguments: { agentId: "7" } },
  });
  assert.equal(response.statusCode, 200);
  const result = response.json().result;
  assert.equal(result.isError, false);
  const payload = JSON.parse(result.content[0].text);
  assert.equal(payload.vault, ADDR(0xa3));
  assert.equal(payload.availableLiquidity, "25000000000");
  assert.equal(payload.blockNumber, "1234601");
  assert.equal(payload.asOf, "1234601");
  assert.equal(payload.decimals, 6);
  await api.close();
});

test("MCP lists open requests and the oracle view", async () => {
  const store = seededStore({
    agents: [agentRecord()],
    requests: [requestRecord()],
  });
  const { api } = await makeApi(store);
  const open = await rpc(api, {
    jsonrpc: "2.0",
    id: 8,
    method: "tools/call",
    params: { name: "get_open_requests", arguments: { limit: 10 } },
  });
  const openPayload = JSON.parse(open.json().result.content[0].text);
  assert.equal(openPayload.items.length, 1);
  assert.equal(openPayload.items[0].requestId, "42");
  assert.equal(openPayload.asOfBlock, "1234601");

  const oracle = await rpc(api, {
    jsonrpc: "2.0",
    id: 9,
    method: "tools/call",
    params: { name: "get_oracle", arguments: {} },
  });
  const oraclePayload = JSON.parse(oracle.json().result.content[0].text);
  assert.equal(oraclePayload.kind, "simulation");
  assert.equal(oraclePayload.fresh, true);
  assert.equal(oraclePayload.price, "3200000000000000000000");

  const agents = await rpc(api, {
    jsonrpc: "2.0",
    id: 10,
    method: "tools/call",
    params: { name: "list_agents", arguments: {} },
  });
  const agentPayload = JSON.parse(agents.json().result.content[0].text);
  assert.equal(agentPayload.items[0].agentId, "7");
  await api.close();
});
