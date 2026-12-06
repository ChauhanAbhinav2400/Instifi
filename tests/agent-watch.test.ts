import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { keccak256, stringToHex } from "viem";
import { createSigner } from "../apps/agent/src/signer.ts";
import { evaluate, type EvaluationFacts } from "../apps/agent/src/engine.ts";
import { policyHash } from "../apps/agent/src/policy.ts";
import {
  defaultState,
  hashIntent,
  hasLiveIntent,
  loadState,
  markConfirmed,
  saveState,
  stateFilePath,
  updateRequestState,
  type AgentState,
  type IntentRecord,
} from "../apps/agent/src/state.ts";
import { processRequest, reconcilePending, stopCondition } from "../apps/agent/src/watch.ts";
import type { Address, EngineDecision, Hex } from "../apps/agent/src/types.ts";
import {
  CHAIN_TIME,
  OPERATOR,
  REGISTRY,
  RUNTIME_KEY,
  VAULT,
  oracle,
  policy,
  request,
  vault,
} from "./agent-fixtures.ts";

async function runtime(): Promise<Address> {
  return createSigner({ provider: "env", privateKey: RUNTIME_KEY }).address();
}

function facts(runtimeAddress: Address, overrides: Partial<EvaluationFacts> = {}): EvaluationFacts {
  return {
    request: request(),
    offers: [],
    oracle,
    chainTime: CHAIN_TIME,
    agent: {
      agentId: "7",
      operator: OPERATOR,
      runtime: runtimeAddress,
      vault: VAULT,
      status: "ACTIVE",
      eligible: true,
    },
    eligible: true,
    vault: vault(),
    runtime: runtimeAddress,
    state: { revision: 0, lastActionAt: 0, pending: false },
    policyHashPinned: null,
    actionsThisHour: 0,
    maxActionsPerHour: 30,
    ...overrides,
  };
}

function pendingState(runtimeAddress: Address, decision: EngineDecision): AgentState {
  const state = defaultState({ runtime: runtimeAddress, chainId: 296, registry: REGISTRY });
  state.agentId = "7";
  state.policyHash = policyHash(policy);
  const intentHash = hashIntent("42", decision, 0);
  const intent: IntentRecord = {
    hash: intentHash,
    action: decision.kind === "BID" ? "SUBMIT" : decision.kind === "REPRICE" ? "REPLACE" : "CANCEL",
    revision: 0,
    at: CHAIN_TIME - 1,
    txHash: null,
    status: "PENDING",
  };
  updateRequestState(state, "42", { lastIntentHash: intentHash, intent });
  return state;
}

test("duplicate_intent_is_noop_before_execution", async () => {
  const runtimeAddress = await runtime();
  const fact = facts(runtimeAddress);
  const decision = evaluate(policy, fact);
  const state = pendingState(runtimeAddress, decision);
  let executions = 0;
  let publishes = 0;
  const result = await processRequest({
    policy,
    requestId: "42",
    facts: fact,
    state,
    decisionContext: {
      chainId: 296,
      registry: REGISTRY,
      agentId: "7",
      runtime: runtimeAddress,
      policyHash: policyHash(policy),
    },
    execute: async () => {
      executions++;
      return { txHash: ("0x" + "33".repeat(32)) as Hex, confirmed: true };
    },
    publish: async () => {
      publishes++;
      return "decision-1";
    },
    now: CHAIN_TIME,
    maxActionsPerHour: 30,
  });
  assert.equal(result.kind, "duplicate");
  assert.equal(executions, 0);
  assert.equal(publishes, 0);
});

test("confirmed_intent_also_suppresses_duplicate", async () => {
  const runtimeAddress = await runtime();
  const fact = facts(runtimeAddress);
  const decision = evaluate(policy, fact);
  const state = pendingState(runtimeAddress, decision);
  const requestState = state.requests["42"];
  requestState.intent = { ...requestState.intent!, status: "CONFIRMED" };
  let executions = 0;
  const result = await processRequest({
    policy,
    requestId: "42",
    facts: fact,
    state,
    decisionContext: {
      chainId: 296,
      registry: REGISTRY,
      agentId: "7",
      runtime: runtimeAddress,
      policyHash: policyHash(policy),
    },
    execute: async () => {
      executions++;
      return { txHash: ("0x" + "33".repeat(32)) as Hex, confirmed: true };
    },
    now: CHAIN_TIME,
    maxActionsPerHour: 30,
  });
  assert.equal(result.kind, "duplicate");
  assert.equal(executions, 0);
});

test("failed_intent_allows_one_new_action", async () => {
  const runtimeAddress = await runtime();
  const fact = facts(runtimeAddress);
  const decision = evaluate(policy, fact);
  const state = pendingState(runtimeAddress, decision);
  state.requests["42"].intent = { ...state.requests["42"].intent!, status: "FAILED" };
  let executions = 0;
  const result = await processRequest({
    policy,
    requestId: "42",
    facts: fact,
    state,
    decisionContext: {
      chainId: 296,
      registry: REGISTRY,
      agentId: "7",
      runtime: runtimeAddress,
      policyHash: policyHash(policy),
    },
    execute: async () => {
      executions++;
      return { txHash: ("0x" + "44".repeat(32)) as Hex, confirmed: true, offerId: "99" };
    },
    publish: async () => "decision-2",
    now: CHAIN_TIME + 1,
    maxActionsPerHour: 30,
  });
  assert.equal(result.kind, "acted");
  assert.equal(executions, 1);
  assert.equal(state.requests["42"].revision, 0);
  assert.equal(state.requests["42"].offerId, "99");
  assert.equal(state.requests["42"].intent?.status, "CONFIRMED");
  assert.equal(state.requests["42"].decisionIds.length, 1);
});

test("reconcile_blocks_request", async () => {
  const runtimeAddress = await runtime();
  const fact = facts(runtimeAddress);
  const decision = evaluate(policy, fact);
  const state = pendingState(runtimeAddress, decision);
  state.requests["42"].intent = { ...state.requests["42"].intent!, status: "RECONCILE" };
  let executions = 0;
  const result = await processRequest({
    policy,
    requestId: "42",
    facts: fact,
    state,
    decisionContext: {
      chainId: 296,
      registry: REGISTRY,
      agentId: "7",
      runtime: runtimeAddress,
      policyHash: policyHash(policy),
    },
    execute: async () => {
      executions++;
      return { txHash: ("0x" + "55".repeat(32)) as Hex, confirmed: true };
    },
    now: CHAIN_TIME,
    maxActionsPerHour: 30,
  });
  assert.equal(result.kind, "reconcile");
  assert.equal(executions, 0);
});

test("has_live_intent_distinguishes_hash_and_status", async () => {
  const runtimeAddress = await runtime();
  const fact = facts(runtimeAddress);
  const decision = evaluate(policy, fact);
  const state = pendingState(runtimeAddress, decision);
  const hash = state.requests["42"].lastIntentHash!;
  assert.equal(hasLiveIntent(state, "42", hash), "duplicate");
  assert.equal(hasLiveIntent(state, "42", keccak256(stringToHex("other"))), null);
  state.requests["42"].intent = { ...state.requests["42"].intent!, status: "FAILED" };
  assert.equal(hasLiveIntent(state, "42", hash), null);
});

test("state_survives_atomic_roundtrip_and_identity_check", async () => {
  const runtimeAddress = await runtime();
  const dir = mkdtempSync(join(tmpdir(), "instifi-agent-state-"));
  try {
    const path = stateFilePath(dir);
    const state = defaultState({ runtime: runtimeAddress, chainId: 296, registry: REGISTRY });
    state.agentId = "7";
    state.cursor = "cursor-1";
    updateRequestState(state, "42", { revision: 2, lastActionAt: CHAIN_TIME });
    saveState(path, state);
    const loaded = loadState(path, { runtime: runtimeAddress, chainId: 296, registry: REGISTRY });
    assert.equal(loaded.cursor, "cursor-1");
    assert.equal(loaded.requests["42"].revision, 2);

    const otherRuntime = "0x0000000000000000000000000000000000000099" as Address;
    assert.throws(() =>
      loadState(path, { runtime: otherRuntime, chainId: 296, registry: REGISTRY }),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("policy_hash_change_stops_runtime", async () => {
  const runtimeAddress = await runtime();
  const state = defaultState({ runtime: runtimeAddress, chainId: 296, registry: REGISTRY });
  state.agentId = "7";
  state.policyHash = keccak256(stringToHex("old-policy")) as Hex;
  const reason = stopCondition({
    config: {
      apiUrl: "http://127.0.0.1:4000",
      rpcUrl: "http://127.0.0.1:8545",
      chainId: 296,
      registry: REGISTRY,
      marketplace: null,
      oracle: null,
      stateDir: "/tmp/does-not-exist-instifi",
      policyPath: "/tmp/policy.json",
      runtimeConfigPath: "/tmp/runtime.json",
      httpTimeoutMs: 8000,
      maxActionsPerHour: 30,
      pollIntervalSeconds: 15,
      logLevel: "info",
      model: null,
      signer: { provider: "env", privateKey: RUNTIME_KEY },
      hcsMirrorUrl: "https://testnet.mirrornode.hedera.com",
      hcsMarketTopicId: null,
      hcsDecisionsTopicId: null,
    },
    policy,
    state,
  });
  assert.equal(reason, "policy_hash_mismatch");
});

test("pending_intent_reconciled_on_restart", async () => {
  const runtimeAddress = await runtime();
  const fact = facts(runtimeAddress);
  const decision = evaluate(policy, fact);
  const state = pendingState(runtimeAddress, decision);
  state.requests["42"].intent = {
    ...state.requests["42"].intent!,
    txHash: ("0x" + "77".repeat(32)) as Hex,
    at: CHAIN_TIME - 30,
  };
  let saves = 0;
  const count = await reconcilePending({
    state,
    now: () => CHAIN_TIME,
    save: () => {
      saves++;
    },
    chain: {
      getTransactionReceipt: async () => ({ status: "success" }),
    },
  } as never);
  assert.equal(count, 1);
  assert.equal(saves, 1);
  assert.equal(state.requests["42"].intent?.status, "CONFIRMED");
});

test("unresolved_pending_becomes_reconcile_after_window", async () => {
  const runtimeAddress = await runtime();
  const fact = facts(runtimeAddress);
  const decision = evaluate(policy, fact);
  const state = pendingState(runtimeAddress, decision);
  state.requests["42"].intent = {
    ...state.requests["42"].intent!,
    txHash: ("0x" + "88".repeat(32)) as Hex,
    at: CHAIN_TIME - 601,
  };
  const count = await reconcilePending({
    state,
    now: () => CHAIN_TIME,
    chain: {
      getTransactionReceipt: async () => null,
    },
  } as never);
  assert.equal(count, 1);
  assert.equal(state.requests["42"].intent?.status, "RECONCILE");
});

test("rate_limit_short_circuits_before_execution", async () => {
  const runtimeAddress = await runtime();
  const fact = facts(runtimeAddress, { actionsThisHour: 2, maxActionsPerHour: 2 });
  const decision = evaluate(policy, fact);
  assert.equal(decision.kind, "ABSTAIN");
  assert.equal(decision.kind === "ABSTAIN" ? decision.reason : "", "action_rate_limit");

  const state = defaultState({ runtime: runtimeAddress, chainId: 296, registry: REGISTRY });
  state.agentId = "7";
  state.actionTimes = [CHAIN_TIME - 10, CHAIN_TIME - 20];
  let executions = 0;
  const result = await processRequest({
    policy,
    requestId: "42",
    facts: fact,
    state,
    decisionContext: {
      chainId: 296,
      registry: REGISTRY,
      agentId: "7",
      runtime: runtimeAddress,
      policyHash: policyHash(policy),
    },
    execute: async () => {
      executions++;
      return { txHash: ("0x" + "66".repeat(32)) as Hex, confirmed: true };
    },
    now: CHAIN_TIME,
    maxActionsPerHour: 2,
  });
  assert.equal(result.kind, "abstain");
  assert.equal(executions, 0);
});
test("an expired reserved offer is cancelled before the agent bids again", async () => {
  const address = await runtime();
  const decision = evaluate(
    policy,
    facts(address, {
      offers: [
        {
          offerId: "9",
          requestId: "42",
          agentId: "7",
          aprBps: 900,
          expiresAt: CHAIN_TIME - 60,
          status: "RESERVED",
          collateral: "1000000000000000000",
          totalRepayment: "5261010712",
        },
      ],
    }),
  );
  assert.equal(decision.kind, "CANCEL");
  assert.equal(decision.action, "CANCEL");
  assert.equal(decision.offerId, "9");
  assert.equal(decision.reason, "offer_expired");
});
