import { test } from "node:test";
import assert from "node:assert/strict";
import { privateKeyToAccount } from "viem/accounts";
import { MemoryStore } from "../apps/api/src/store.ts";
import { buildApi } from "../apps/api/src/server.ts";
import { hashCanonicalJson } from "../apps/api/src/hashing.ts";
import { STARTER_POLICY } from "../apps/web/src/features/onboarding/prompts.ts";
import { ADDR, CLOCK, OPERATOR_KEY, RUNTIME_KEY, FakeChain, testConfig } from "./api-support.ts";

const operator = privateKeyToAccount(OPERATOR_KEY);
const runtime = privateKeyToAccount(RUNTIME_KEY);
const VAULT = ADDR(0xc1);

async function makeApi() {
  const clock = { t: CLOCK };
  const chain = new FakeChain(() => clock.t);
  const store = new MemoryStore();
  const api = await buildApi({
    env: { NODE_ENV: "test" },
    config: testConfig(),
    store,
    chain,
    now: () => clock.t,
  });
  return { api, store, chain, clock };
}

const profile = {
  name: "Northwind Credit",
  description: "Fixed-rate testnet lender",
  services: [],
  x402Support: false,
};

function prepareBody(deadline: number, policy: unknown) {
  return {
    operator: operator.address,
    runtime: runtime.address,
    vault: VAULT,
    profile,
    policy,
    deadline,
  };
}

function jsonHeaders(extra: Record<string, string> = {}) {
  return { "content-type": "application/json", ...extra };
}

function withRules(overrides: Record<string, unknown>) {
  return { ...STARTER_POLICY, rules: { ...STARTER_POLICY.rules, ...overrides } };
}

function assertInvalidPolicy(response: {
  statusCode: number;
  json: () => { error: { code: string; details?: { issues?: unknown[] } } };
}) {
  assert.equal(response.statusCode, 422);
  const body = response.json();
  assert.equal(body.error.code, "invalid_policy");
  const issues = body.error.details?.issues;
  assert.ok(Array.isArray(issues) && issues.length > 0, "expected at least one issue");
  for (const issue of issues as Array<Record<string, unknown>>) {
    assert.ok(Array.isArray(issue.path));
    assert.equal(typeof issue.code, "string");
    assert.equal(typeof issue.message, "string");
  }
  return issues as Array<{ path: Array<string | number>; code: string; message: string }>;
}

test("prepare accepts the nested starter policy and hashes the exact body", async () => {
  const { api, clock } = await makeApi();
  const response = await api.app.inject({
    method: "POST",
    url: "/api/agents/onboard/invite/prepare",
    headers: jsonHeaders(),
    payload: prepareBody(clock.t + 900, STARTER_POLICY),
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().policyHash, hashCanonicalJson(STARTER_POLICY));
});

test("prepare rejects a flat legacy policy with typed issue paths", async () => {
  const { api, clock } = await makeApi();
  const response = await api.app.inject({
    method: "POST",
    url: "/api/agents/onboard/invite/prepare",
    headers: jsonHeaders(),
    payload: prepareBody(clock.t + 900, { minAprBps: 700, maxAprBps: 1400, maxLtvBps: 7000 }),
  });
  const issues = assertInvalidPolicy(response);
  assert.ok(issues.some((issue) => issue.path.length > 0));
});

test("prepare rejects an unknown top-level key (strict schema)", async () => {
  const { api, clock } = await makeApi();
  const response = await api.app.inject({
    method: "POST",
    url: "/api/agents/onboard/invite/prepare",
    headers: jsonHeaders(),
    payload: prepareBody(clock.t + 900, { ...STARTER_POLICY, watcher: { enabled: true } }),
  });
  assertInvalidPolicy(response);
});

test("prepare rejects minAprBps above maxAprBps", async () => {
  const { api, clock } = await makeApi();
  const response = await api.app.inject({
    method: "POST",
    url: "/api/agents/onboard/invite/prepare",
    headers: jsonHeaders(),
    payload: prepareBody(clock.t + 900, withRules({ minAprBps: 2500, maxAprBps: 2000 })),
  });
  const issues = assertInvalidPolicy(response);
  assert.ok(issues.some((issue) => issue.path.join(".") === "rules.minAprBps"));
});

test("prepare rejects maxLtvBps above 7500", async () => {
  const { api, clock } = await makeApi();
  const response = await api.app.inject({
    method: "POST",
    url: "/api/agents/onboard/invite/prepare",
    headers: jsonHeaders(),
    payload: prepareBody(clock.t + 900, withRules({ maxLtvBps: 8000 })),
  });
  const issues = assertInvalidPolicy(response);
  assert.ok(issues.some((issue) => issue.path.join(".") === "rules.maxLtvBps"));
});

test("prepare rejects maxPrincipal above the marketplace maximum", async () => {
  const { api, clock } = await makeApi();
  const response = await api.app.inject({
    method: "POST",
    url: "/api/agents/onboard/invite/prepare",
    headers: jsonHeaders(),
    payload: prepareBody(clock.t + 900, withRules({ maxPrincipal: "1000000000000001" })),
  });
  const issues = assertInvalidPolicy(response);
  assert.ok(issues.some((issue) => issue.path.join(".") === "rules.maxPrincipal"));
});

test("invite rejects a policy that the runtime bounds reject, before signing", async () => {
  const { api, clock } = await makeApi();
  const deadline = clock.t + 900;

  const prepare = await api.app.inject({
    method: "POST",
    url: "/api/agents/onboard/invite/prepare",
    headers: jsonHeaders(),
    payload: prepareBody(deadline, STARTER_POLICY),
  });
  assert.equal(prepare.statusCode, 200);
  const signature = await operator.signMessage({ message: prepare.json().message });

  const invite = await api.app.inject({
    method: "POST",
    url: "/api/agents/onboard/invite",
    headers: jsonHeaders({ "idempotency-key": "policy-invite-001" }),
    payload: {
      ...prepareBody(deadline, withRules({ minMonths: 24, maxMonths: 12 })),
      signature,
    },
  });
  const issues = assertInvalidPolicy(invite);
  assert.ok(issues.some((issue) => issue.path.join(".") === "rules.minMonths"));
});