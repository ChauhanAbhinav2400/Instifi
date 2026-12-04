import test from "node:test";
import assert from "node:assert/strict";
import { recoverMessageAddress } from "viem";
import { createSigner } from "../apps/agent/src/signer.ts";
import {
  buildDecision,
  canonicalDecision,
  decisionHash,
  DecisionError,
  postDecision,
  postDecisionBytes,
  signDecision,
} from "../apps/agent/src/decisions.ts";
import type { Address, Hex, UnsignedDecision } from "../apps/agent/src/types.ts";
import { CHAIN_TIME, OPERATOR, ORACLE, REGISTRY, RUNTIME_KEY, VAULT } from "./agent-fixtures.ts";

const API = "http://127.0.0.1:4000";

async function unsigned(overrides: Partial<UnsignedDecision> = {}): Promise<UnsignedDecision> {
  const signer = createSigner({ provider: "env", privateKey: RUNTIME_KEY });
  const runtime = await signer.address();
  return buildDecision(
    {
      chainId: 296,
      registry: REGISTRY,
      agentId: "7",
      runtime,
      requestId: "42",
      kind: "OFFER_SUBMITTED",
      action: "SUBMIT",
      terms: { aprBps: 720, collateral: "40000000000000000000", expiresAt: CHAIN_TIME + 900 },
      policyHash: ("0x" + "11".repeat(32)) as Hex,
      oracle: { price: "3100000000", updatedAt: CHAIN_TIME - 10 },
      txHash: ("0x" + "22".repeat(32)) as Hex,
      reason: "policy_preservation",
      observedAt: CHAIN_TIME,
      ...overrides,
    },
    CHAIN_TIME * 1000,
  );
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

test("decision_signature_is_reproducible_and_recovers_to_runtime", async () => {
  const decision = await unsigned();
  const signer = createSigner({ provider: "env", privateKey: RUNTIME_KEY });
  const first = await signDecision(decision, signer);
  const second = await signDecision(decision, signer);
  assert.equal(first.signature, second.signature);
  assert.equal(decisionHash(decision), decisionHash(decision));

  const recovered = await recoverMessageAddress({
    message: canonicalDecision(decision),
    signature: first.signature,
  });
  assert.equal(recovered.toLowerCase(), decision.runtime);
});

test("decision_signature_excludes_signature_field", async () => {
  const decision = await unsigned();
  const signer = createSigner({ provider: "env", privateKey: RUNTIME_KEY });
  const signed = await signDecision(decision, signer);
  assert.ok(!canonicalDecision(decision).includes("signature"));
  assert.equal(canonicalDecision(decision), canonicalDecision({ ...signed, signature: undefined } as never));
  assert.equal(decisionHash(decision), decisionHash({ ...signed, signature: undefined } as never));
});

test("decision_posts_exact_canonical_body_to_api_decisions", async () => {
  const decision = await unsigned();
  const signer = createSigner({ provider: "env", privateKey: RUNTIME_KEY });
  const signed = await signDecision(decision, signer);
  let capturedUrl = "";
  let capturedBody = "";
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit) => {
    capturedUrl = typeof input === "string" ? input : input.toString();
    capturedBody = String(init?.body ?? "");
    return jsonResponse(
      {
        decisionId: decision.decisionId,
        decisionHash: decisionHash(decision),
        status: "RECORDED",
        hcs: "NOT_CONFIGURED",
        receivedAt: CHAIN_TIME + 1,
      },
      201,
    );
  };
  const response = await postDecision(signed, {
    apiUrl: API,
    fetchImpl,
    sleep: async () => undefined,
  });
  assert.equal(capturedUrl, `${API}/api/decisions`);
  assert.equal(capturedBody, JSON.stringify(signed));
  assert.equal(response.status, "RECORDED");

  const body = JSON.parse(capturedBody);
  assert.equal(body.signature, signed.signature);
  const { signature: _signature, ...unsignedBody } = body;
  const recovered = await recoverMessageAddress({
    message: canonicalDecision(unsignedBody as never),
    signature: body.signature,
  });
  assert.equal(recovered.toLowerCase(), decision.runtime);
});

test("duplicate_decision_is_accepted", async () => {
  const decision = await unsigned();
  const signer = createSigner({ provider: "env", privateKey: RUNTIME_KEY });
  const signed = await signDecision(decision, signer);
  const response = await postDecision(signed, {
    apiUrl: API,
    fetchImpl: async () =>
      jsonResponse({ error: { code: "duplicate_decision", message: "already recorded" } }, 409),
    sleep: async () => undefined,
  });
  assert.equal(response.status, "DUPLICATE_ACCEPTED");
  assert.equal(response.decisionId, decision.decisionId);
});

test("stale_decision_fails_without_resigning", async () => {
  const decision = await unsigned();
  const signer = createSigner({ provider: "env", privateKey: RUNTIME_KEY });
  const signed = await signDecision(decision, signer);
  let calls = 0;
  await assert.rejects(
    () =>
      postDecision(signed, {
        apiUrl: API,
        fetchImpl: async () => {
          calls++;
          return jsonResponse({ error: { code: "decision_window_expired", message: "stale" } }, 422);
        },
        sleep: async () => undefined,
      }),
    (error: unknown) => {
      assert.ok(error instanceof DecisionError);
      assert.equal(error.code, "stale_decision");
      return true;
    },
  );
  assert.equal(calls, 1);
});

test("invalid_signature_stops_publication", async () => {
  const decision = await unsigned();
  const signer = createSigner({ provider: "env", privateKey: RUNTIME_KEY });
  const signed = await signDecision(decision, signer);
  await assert.rejects(
    () =>
      postDecision(signed, {
        apiUrl: API,
        fetchImpl: async () =>
          jsonResponse({ error: { code: "decision_invalid_signature", message: "bad signer" } }, 401),
        sleep: async () => undefined,
      }),
    (error: unknown) => {
      assert.ok(error instanceof DecisionError);
      assert.equal(error.code, "invalid_signature");
      return true;
    },
  );
});

test("outbox_bytes_are_reusable_without_resigning", async () => {
  const decision = await unsigned();
  const signer = createSigner({ provider: "env", privateKey: RUNTIME_KEY });
  const signed = await signDecision(decision, signer);
  const bytes = JSON.stringify(signed);
  let seen = "";
  const response = await postDecisionBytes(bytes, {
    apiUrl: API,
    fetchImpl: async (_input, init) => {
      seen = String(init?.body ?? "");
      return jsonResponse({ decisionId: decision.decisionId, status: "RECORDED" }, 201);
    },
    sleep: async () => undefined,
  });
  assert.equal(seen, bytes);
  assert.equal(response.decisionId, decision.decisionId);
});

test("decision_validation_rejects_bad_shape", async () => {
  const decision = await unsigned();
  assert.throws(
    () =>
      buildDecision(
        {
          ...decision,
          decisionId: "not-a-uuid",
          kind: "OFFER_SUBMITTED",
          action: "SUBMIT",
          chainId: 296,
          registry: REGISTRY,
          agentId: "7",
          runtime: decision.runtime,
          requestId: "42",
          terms: null,
          policyHash: ("0x" + "11".repeat(32)) as Hex,
          oracle: null,
          txHash: null,
          reason: "x",
        },
        CHAIN_TIME * 1000,
      ),
    DecisionError,
  );
});