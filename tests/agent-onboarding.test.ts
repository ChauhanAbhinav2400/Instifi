import test from "node:test";
import assert from "node:assert/strict";
import { keccak256, recoverMessageAddress, stringToHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { createSigner, type Signer } from "../apps/agent/src/signer.ts";
import {
  joinMessage,
  onboardOnce,
  OnboardingError,
  postJoin,
  verifyMetadataDocument,
  verifyPolicyHash,
  type OnboardOptions,
} from "../apps/agent/src/onboarding.ts";
import { canonicalJson, policyHash } from "../apps/agent/src/policy.ts";
import type { Address, Hex } from "../apps/agent/src/types.ts";
import type { DigestReader, RuntimeDigestArgs } from "../apps/agent/src/execute.ts";
import {
  CHAIN_TIME,
  MARKETPLACE,
  OPERATOR,
  REGISTRY,
  RUNTIME_KEY,
  OTHER_KEY,
  VAULT,
  metadataHash,
  policy,
  profile,
} from "./agent-fixtures.ts";

const API = "http://127.0.0.1:4000";
const INVITE_ID = "7f3c9a1b2d4e6f8091a3b5c7d9e1f203";
const DIGEST = keccak256(stringToHex("join-digest")) as Hex;

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function makeSigner(key: Hex): Signer {
  return createSigner({ provider: "env", privateKey: key });
}

async function runtimeAddress(key: Hex): Promise<Address> {
  return (await privateKeyToAccount(key).address).toLowerCase() as Address;
}

function registrationDocument(runtime: Address, overrides: Record<string, unknown> = {}) {
  return {
    type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1",
    name: profile.name,
    description: profile.description,
    services: [],
    active: true,
    instifi: {
      protocolVersion: "instifi.lender",
      chainId: 296,
      registry: REGISTRY,
      operator: OPERATOR,
      runtime,
      vault: VAULT,
      metadataHash,
      metadataHashInput: profile,
      policyHash: policyHash(policy),
      onboardingId: INVITE_ID,
      ...overrides,
    },
  };
}

function invite(runtime: Address, overrides: Record<string, unknown> = {}) {
  return {
    id: INVITE_ID,
    status: "INVITED",
    chainId: 296,
    registry: REGISTRY,
    operator: OPERATOR,
    runtime,
    metadataURI: `${API}/registration.json`,
    metadataHash,
    policyHash: policyHash(policy),
    deadline: CHAIN_TIME + 600,
    expiresAt: CHAIN_TIME + 900,
    vault: VAULT,
    digest: null,
    ...overrides,
  };
}

class FakeReader implements DigestReader {
  constructor(public digest: Hex = DIGEST) {}
  async chainId() {
    return 296;
  }
  async consentNonce() {
    return 0n;
  }
  async runtimeDigest(args: RuntimeDigestArgs) {
    assert.equal(args.vault, VAULT);
    assert.equal(args.metadataURIHash, keccak256(stringToHex(`${API}/registration.json`)));
    return this.digest;
  }
}

type FetchState = {
  status: string;
  inviteRecord: Record<string, unknown>;
  joinCalls: number;
  consentCalls: number;
  joinBody: unknown;
  consentBody: Record<string, unknown> | null;
  urls: string[];
  consentSignature: Hex | null;
  includeConsent: boolean;
  joinKey?: string | null;
  consentKey?: string | null;
};

function makeFetch(state: FetchState, fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>) {
  return async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    state.urls.push(`${init?.method ?? "GET"} ${url}`);
    const idempotencyKey = new Headers(init?.headers as HeadersInit | undefined).get("idempotency-key");
    if (fetchImpl) return fetchImpl(url, init);

    if (url.endsWith("/registration.json")) {
      return jsonResponse(registrationDocument(state.inviteRecord.runtime as Address));
    }
    if (url.endsWith(`/invites/${INVITE_ID}/join`)) {
      state.joinKey = idempotencyKey;
      if (!idempotencyKey) {
        return jsonResponse({ error: { code: "idempotency_key_required", message: "missing" } }, 400);
      }
      state.joinCalls++;
      state.joinBody = JSON.parse(String(init?.body ?? "{}"));
      state.status = "JOINED";
      return jsonResponse({
        id: INVITE_ID,
        status: "JOINED",
        digest: DIGEST,
        vault: VAULT,
        metadataURI: state.inviteRecord.metadataURI,
        metadataHash,
        policyHash: policyHash(policy),
        deadline: CHAIN_TIME + 600,
      });
    }
    if (url.endsWith(`/invites/${INVITE_ID}/consent`)) {
      state.consentKey = idempotencyKey;
      if (!idempotencyKey) {
        return jsonResponse({ error: { code: "idempotency_key_required", message: "missing" } }, 400);
      }
      state.consentCalls++;
      state.consentBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      state.consentSignature = state.consentBody.signature as Hex;
      state.includeConsent = true;
      state.status = "REGISTERED";
      return jsonResponse({
        id: INVITE_ID,
        status: "CONSENTED",
        consent: state.consentSignature,
        deadline: CHAIN_TIME + 600,
      });
    }
    if (url.endsWith(`/invites/${INVITE_ID}`)) {
      return jsonResponse({
        ...state.inviteRecord,
        status: state.status,
        digest: state.status === "INVITED" ? null : DIGEST,
        consent: state.includeConsent ? state.consentSignature : undefined,
        agentId: state.status === "REGISTERED" ? "7" : undefined,
      });
    }
    return jsonResponse({ error: { code: "not_found", message: "not found" } }, 404);
  };
}

function options(input: {
  runtime: Address;
  signer: Signer;
  fetchImpl: (url: string | URL | Request, init?: RequestInit) => Promise<Response>;
  reader?: DigestReader;
  now?: number;
}): OnboardOptions {
  return {
    apiUrl: API,
    inviteId: INVITE_ID,
    runtime: input.runtime,
    policy,
    signer: input.signer,
    chainId: 296,
    registry: REGISTRY,
    onchain: input.reader ?? new FakeReader(),
    fetchImpl: input.fetchImpl,
    now: () => (input.now ?? CHAIN_TIME * 1000),
    sleep: async () => undefined,
    timeoutMs: 60_000,
  };
}

test("invite_happy_path_and_consent_recovers_to_runtime", async () => {
  const runtime = await runtimeAddress(RUNTIME_KEY);
  const signer = makeSigner(RUNTIME_KEY);
  const state: FetchState = {
    status: "INVITED",
    inviteRecord: invite(runtime),
    joinCalls: 0,
    consentCalls: 0,
    joinBody: null,
    consentBody: null,
    urls: [],
    consentSignature: null,
    includeConsent: false,
  };
  const result = await onboardOnce(options({ runtime, signer, fetchImpl: makeFetch(state) }));
  assert.equal(result.status, "REGISTERED");
  assert.equal(result.agentId, "7");
  assert.equal(result.vault, VAULT);
  assert.equal(result.digest, DIGEST);

  assert.equal(state.joinCalls, 1);
  assert.equal(state.consentCalls, 1);
  // The API requires the header before it even looks up the invite.
  assert.match(String(state.joinKey), /^[0-9a-f-]{36}$/i);
  assert.match(String(state.consentKey), /^[0-9a-f-]{36}$/i);
  const body = state.joinBody as Record<string, unknown>;
  assert.deepEqual(Object.keys(body).sort(), ["runtime", "signature", "signatureDeadline"]);
  assert.equal(body.runtime, runtime);

  // The API verifies the signature against the deadline in the body, so the CLI
  // must sign that same deadline. Signing the invite's deadline instead made the
  // signature unrecoverable and blocked every join.
  const joinRecovered = await recoverMessageAddress({
    message: joinMessage({
      chainId: invite(runtime).chainId,
      id: INVITE_ID,
      runtime,
      deadline: Number(body.signatureDeadline),
    }),
    signature: body.signature as Hex,
  });
  assert.equal(joinRecovered.toLowerCase(), runtime);

  assert.ok(state.consentSignature);
  const recovered = await recoverMessageAddress({
    message: { raw: DIGEST },
    signature: state.consentSignature,
  });
  assert.equal(recovered.toLowerCase(), runtime);

  assert.ok(!state.urls.some((line) => line.endsWith("/confirm") || line.endsWith("/cancel")));
});

test("join_payload_is_exact_in_legacy_mode", async () => {
  const runtime = await runtimeAddress(RUNTIME_KEY);
  const signer = makeSigner(RUNTIME_KEY);
  let captured: Record<string, unknown> | null = null;
  const fetchImpl = async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input.toString();
    assert.ok(url.endsWith(`/agents/onboard/${INVITE_ID}/join`));
    return jsonResponse({
      id: INVITE_ID,
      status: "JOINED",
      digest: DIGEST,
      metadataURI: `${API}/registration.json`,
      metadataHash,
      policyHash: policyHash(policy),
      deadline: CHAIN_TIME + 600,
    });
  };
  const wrapped = async (input: string | URL | Request, init?: RequestInit) => {
    captured = JSON.parse(String(init?.body ?? "{}"));
    return fetchImpl(input);
  };
  await postJoin({
    apiUrl: API,
    style: "legacy",
    invite: invite(runtime) as never,
    runtime,
    signer,
    now: () => CHAIN_TIME * 1000,
    fetchImpl: wrapped,
  });
  // The API requires a signed join on every route style.
  assert.deepEqual(Object.keys(captured!).sort(), ["runtime", "signature", "signatureDeadline"]);
  assert.equal(captured!.runtime, runtime);
});

test("wrong_runtime_rejected_before_sign", async () => {
  const runtime = await runtimeAddress(RUNTIME_KEY);
  const wrongRuntime = await runtimeAddress(OTHER_KEY);
  const signer = makeSigner(RUNTIME_KEY);
  let signatures = 0;
  const counting: Signer = {
    account: () => signer.account(),
    address: () => signer.address(),
    signDigest: async (digest) => {
      signatures++;
      return signer.signDigest(digest);
    },
    signMessage: async (text) => {
      signatures++;
      return signer.signMessage(text);
    },
  };
  const state: FetchState = {
    status: "INVITED",
    inviteRecord: invite(wrongRuntime),
    joinCalls: 0,
    consentCalls: 0,
    joinBody: null,
    consentBody: null,
    urls: [],
    consentSignature: null,
    includeConsent: false,
  };
  await assert.rejects(
    () => onboardOnce(options({ runtime, signer: counting, fetchImpl: makeFetch(state) })),
    (error: unknown) => {
      assert.ok(error instanceof OnboardingError);
      assert.equal(error.code, "WRONG_RUNTIME");
      return true;
    },
  );
  assert.equal(signatures, 0);
  assert.equal(state.joinCalls, 0);
});

test("digest_binding_rejects_onchain_mismatch_before_consent", async () => {
  const runtime = await runtimeAddress(RUNTIME_KEY);
  const signer = makeSigner(RUNTIME_KEY);
  const state: FetchState = {
    status: "INVITED",
    inviteRecord: invite(runtime),
    joinCalls: 0,
    consentCalls: 0,
    joinBody: null,
    consentBody: null,
    urls: [],
    consentSignature: null,
    includeConsent: false,
  };
  await assert.rejects(
    () =>
      onboardOnce(
        options({
          runtime,
          signer,
          fetchImpl: makeFetch(state),
          reader: new FakeReader(keccak256(stringToHex("different")) as Hex),
        }),
      ),
    (error: unknown) => {
      assert.ok(error instanceof OnboardingError);
      assert.equal(error.code, "INVALID_RESPONSE");
      assert.equal(error.detail, "digest_mismatch");
      return true;
    },
  );
  assert.equal(state.consentCalls, 0);
});

test("metadata_hash_recompute_rejects_drift", async () => {
  const runtime = await runtimeAddress(RUNTIME_KEY);
  const signer = makeSigner(RUNTIME_KEY);
  const state: FetchState = {
    status: "INVITED",
    inviteRecord: invite(runtime),
    joinCalls: 0,
    consentCalls: 0,
    joinBody: null,
    consentBody: null,
    urls: [],
    consentSignature: null,
    includeConsent: false,
  };
  const fetchImpl = makeFetch(state, async (url) => {
    if (url.endsWith("/registration.json")) {
      return jsonResponse(
        registrationDocument(runtime, {
          metadataHashInput: { ...profile, name: "Drifted Name" },
        }),
      );
    }
    return jsonResponse(state.inviteRecord);
  });
  await assert.rejects(
    () => onboardOnce(options({ runtime, signer, fetchImpl })),
    (error: unknown) => {
      assert.ok(error instanceof OnboardingError);
      assert.equal(error.detail, "metadata_hash_mismatch");
      return true;
    },
  );
  assert.equal(state.joinCalls, 0);
});

test("policy_hash_recompute_rejects_drift", async () => {
  const runtime = await runtimeAddress(RUNTIME_KEY);
  const signer = makeSigner(RUNTIME_KEY);
  const state: FetchState = {
    status: "INVITED",
    inviteRecord: invite(runtime, { policyHash: keccak256(stringToHex("other-policy")) }),
    joinCalls: 0,
    consentCalls: 0,
    joinBody: null,
    consentBody: null,
    urls: [],
    consentSignature: null,
    includeConsent: false,
  };
  await assert.rejects(
    () => onboardOnce(options({ runtime, signer, fetchImpl: makeFetch(state) })),
    (error: unknown) => {
      assert.ok(error instanceof OnboardingError);
      assert.equal(error.detail, "policy_hash_mismatch");
      return true;
    },
  );
  assert.equal(state.joinCalls, 0);
});

test("expired_deadline_fails_closed_before_join", async () => {
  const runtime = await runtimeAddress(RUNTIME_KEY);
  const signer = makeSigner(RUNTIME_KEY);
  const state: FetchState = {
    status: "INVITED",
    inviteRecord: invite(runtime, { deadline: CHAIN_TIME - 1 }),
    joinCalls: 0,
    consentCalls: 0,
    joinBody: null,
    consentBody: null,
    urls: [],
    consentSignature: null,
    includeConsent: false,
  };
  await assert.rejects(
    () => onboardOnce(options({ runtime, signer, fetchImpl: makeFetch(state) })),
    (error: unknown) => {
      assert.ok(error instanceof OnboardingError);
      assert.equal(error.code, "EXPIRED");
      return true;
    },
  );
  assert.equal(state.joinCalls, 0);
});

test("resume_from_joined_and_consented", async () => {
  const runtime = await runtimeAddress(RUNTIME_KEY);
  const signer = makeSigner(RUNTIME_KEY);
  const state: FetchState = {
    status: "JOINED",
    inviteRecord: invite(runtime, { digest: DIGEST }),
    joinCalls: 0,
    consentCalls: 0,
    joinBody: null,
    consentBody: null,
    urls: [],
    consentSignature: null,
    includeConsent: false,
  };
  const result = await onboardOnce(options({ runtime, signer, fetchImpl: makeFetch(state) }));
  assert.equal(result.status, "REGISTERED");
  assert.equal(state.joinCalls, 0);
  assert.equal(state.consentCalls, 1);
});

test("consumed_join_resumes_from_observed_state", async () => {
  const runtime = await runtimeAddress(RUNTIME_KEY);
  const signer = makeSigner(RUNTIME_KEY);
  const state: FetchState = {
    status: "INVITED",
    inviteRecord: invite(runtime),
    joinCalls: 0,
    consentCalls: 0,
    joinBody: null,
    consentBody: null,
    urls: [],
    consentSignature: null,
    includeConsent: false,
  };
  const baseFetch = makeFetch(state);
  let joinAttempts = 0;
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.endsWith(`/invites/${INVITE_ID}/join`)) {
      joinAttempts++;
      state.status = "JOINED";
      return jsonResponse(
        { error: { code: "invalid_state_transition", message: "join already consumed" } },
        409,
      );
    }
    return baseFetch(input, init);
  };
  const result = await onboardOnce(options({ runtime, signer, fetchImpl }));
  assert.equal(result.status, "REGISTERED");
  assert.equal(joinAttempts, 1);
  assert.equal(state.consentCalls, 1);
});

test("join_message_shape_is_stable", () => {
  const message = joinMessage({
    chainId: 296,
    id: INVITE_ID,
    runtime: "0x0000000000000000000000000000000000000001",
    deadline: 1_765_000_600,
  });
  assert.equal(
    message,
    [
      "InstiFi API v1",
      "action: onboarding.join",
      "chainId: 296",
      `id: ${INVITE_ID}`,
      "runtime: 0x0000000000000000000000000000000000000001",
      "deadline: 1765000600",
    ].join("\n"),
  );
});

test("public_verifiers_reject_tampered_documents", async () => {
  const runtime = await runtimeAddress(RUNTIME_KEY);
  const good = invite(runtime);
  await verifyPolicyHash(good as never, policy);
  await assert.rejects(
    () =>
      verifyMetadataDocument(
        { ...good, metadataHash: keccak256(stringToHex("bad")) } as never,
        runtime,
        {
          fetchImpl: async () => jsonResponse(registrationDocument(runtime)),
        },
      ),
    OnboardingError,
  );
  assert.equal(canonicalJson(profile), canonicalJson(profile));
});