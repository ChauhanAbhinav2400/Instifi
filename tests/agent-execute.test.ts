import test from "node:test";
import assert from "node:assert/strict";
import { encodeFunctionData, parseAbi } from "viem";
import {
  actionFromDecision,
  assertAllowed,
  buildOfferCall,
  ForbiddenMethodError,
} from "../apps/agent/src/execute.ts";
import { MARKETPLACE } from "./agent-fixtures.ts";
import type { Address } from "../apps/agent/src/types.ts";

test("signer_refuses_non_offer_selectors", () => {
  const operatorAbi = parseAbi([
    "function withdrawFreeLiquidity(uint256 amount)",
    "function setHashes(uint64 agentId, bytes32 metadataHash, bytes32 policyHash)",
    "function registerAgent(address runtime, address vault, string metadataURI, uint64 deadline, bytes consent)",
  ]);
  for (const [name, args] of [
    ["withdrawFreeLiquidity", [1n]],
    ["setHashes", [1n, "0x" + "11".repeat(32), "0x" + "22".repeat(32)]],
    ["registerAgent", ["0x0000000000000000000000000000000000000001", "0x0000000000000000000000000000000000000002", "https://x", 1n, "0x"]],
  ] as const) {
    const data = encodeFunctionData({ abi: operatorAbi, functionName: name, args: args as never });
    assert.throws(
      () => assertAllowed(MARKETPLACE, MARKETPLACE, data),
      (error: unknown) => {
        assert.ok(error instanceof ForbiddenMethodError);
        assert.equal(error.code, "forbidden_method");
        return true;
      },
    );
  }
});

test("signer_refuses_other_targets_even_with_offer_selector", () => {
  const call = buildOfferCall(MARKETPLACE, {
    kind: "CANCEL",
    offerId: "1",
  });
  const other = "0x00000000000000000000000000000000000000ff" as Address;
  assert.throws(() => assertAllowed(MARKETPLACE, other, call.data), ForbiddenMethodError);
});

test("all three offer selectors_are_allowed_on_marketplace", () => {
  for (const action of [
    { kind: "SUBMIT" as const, requestId: "1", aprBps: 500, collateral: 1n, expiresAt: 2 },
    { kind: "REPLACE" as const, offerId: "2", aprBps: 500, collateral: 1n, expiresAt: 2 },
    { kind: "CANCEL" as const, offerId: "3" },
  ]) {
    const call = buildOfferCall(MARKETPLACE, action);
    assert.doesNotThrow(() => assertAllowed(MARKETPLACE, call.to, call.data));
    assert.equal(call.to, MARKETPLACE);
  }
});

test("decision_maps_to_offer_action_without_vault_write", () => {
  const submit = actionFromDecision(
    {
      kind: "BID",
      action: "SUBMIT",
      aprBps: 720,
      collateral: 40n,
      expiresAt: 100,
      reason: "policy",
    },
    "42",
  );
  assert.deepEqual(submit, {
    kind: "SUBMIT",
    requestId: "42",
    aprBps: 720,
    collateral: 40n,
    expiresAt: 100,
  });

  const cancel = actionFromDecision(
    { kind: "CANCEL", action: "CANCEL", offerId: "9", reason: "request_expired" },
    "42",
  );
  assert.deepEqual(cancel, { kind: "CANCEL", offerId: "9", requestId: "42" });

  const abstain = actionFromDecision(
    { kind: "ABSTAIN", action: "ABSTAIN", reason: "oracle_stale" },
    "42",
  );
  assert.equal(abstain, null);
});