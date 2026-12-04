import { getAddress, keccak256, stringToHex } from "viem";
import { requestJson, HttpError, type FetchLike } from "./http.ts";
import { isSafeHttpUrl } from "./config.ts";
import { canonicalJson, policyHash } from "./policy.ts";
import { verifyDigestSignature, type Signer } from "./signer.ts";
import type { DigestReader } from "./chain.ts";
import { ChainReader } from "./chain.ts";
import type {
  Address,
  ConsentResponse,
  Hex,
  InviteRecord,
  InviteStatus,
  JoinResponse,
  Policy,
} from "./types.ts";

export type RouteStyle = "v1" | "legacy";

export type OnboardingErrorCode =
  | "CONFIG"
  | "NETWORK"
  | "NOT_FOUND"
  | "INVALID_RESPONSE"
  | "STATE"
  | "WRONG_RUNTIME"
  | "WRONG_SIGNER"
  | "EXPIRED"
  | "CANCELLED"
  | "TIMEOUT"
  | "SIGNATURE"
  | "RATE_LIMITED"
  | "API";

const EXIT_CODES: Record<OnboardingErrorCode, number> = {
  CONFIG: 2,
  NETWORK: 5,
  NOT_FOUND: 5,
  INVALID_RESPONSE: 5,
  STATE: 5,
  WRONG_RUNTIME: 4,
  WRONG_SIGNER: 4,
  EXPIRED: 3,
  CANCELLED: 3,
  TIMEOUT: 3,
  SIGNATURE: 2,
  RATE_LIMITED: 5,
  API: 5,
};

export class OnboardingError extends Error {
  readonly code: OnboardingErrorCode;
  readonly detail: string | undefined;
  readonly exitCode: number;

  constructor(code: OnboardingErrorCode, detail?: string, message?: string) {
    super(message ?? detail ?? code);
    this.name = "OnboardingError";
    this.code = code;
    this.detail = detail;
    this.exitCode = EXIT_CODES[code];
  }
}

export type OnboardResult = {
  inviteId: string;
  status: "REGISTERED";
  digest: Hex | null;
  consentSignature: Hex | null;
  agentId: string;
  vault: Address;
  runtime: Address;
  operator: Address;
  policyHash: Hex;
};

export type OnboardOptions = {
  apiUrl: string;
  inviteId: string;
  runtime: Address;
  policy: Policy;
  signer: Signer;
  chainId?: number;
  registry?: Address;
  rpcUrl?: string;
  onchain?: DigestReader;
  fetchImpl?: FetchLike;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
  routeStyle?: RouteStyle | "auto";
  httpTimeoutMs?: number;
};

const INVITE_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const BYTES32_RE = /^0x[0-9a-fA-F]{64}$/;
const SIGNATURE_RE = /^0x[0-9a-fA-F]{130}$/;
const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

export function invitePath(style: RouteStyle, inviteId: string): string {
  return style === "v1"
    ? `/api/v1/onboarding/invites/${inviteId}`
    : `/api/agents/onboard/${inviteId}`;
}

export async function getInvite(
  apiUrl: string,
  inviteId: string,
  options: {
    fetchImpl?: FetchLike;
    httpTimeoutMs?: number;
    style?: RouteStyle | "auto";
  } = {},
): Promise<{ record: InviteRecord; style: RouteStyle }> {
  assertInviteId(inviteId);
  const styles: RouteStyle[] =
    options.style && options.style !== "auto" ? [options.style] : ["legacy", "v1"];
  let lastError: unknown;
  for (const style of styles) {
    try {
      const response = await requestJson<unknown>(
        `${apiUrl.replace(/\/+$/, "")}${invitePath(style, inviteId)}`,
        { method: "GET" },
        {
          timeoutMs: options.httpTimeoutMs,
          retries: 2,
          fetchImpl: options.fetchImpl,
        },
      );
      return { record: parseInvite(response.data), style };
    } catch (error) {
      lastError = error;
      if (error instanceof HttpError && (error.status === 404 || error.status === 405)) continue;
      throw toOnboardingError(error);
    }
  }
  throw toOnboardingError(lastError);
}

export async function onboardOnce(options: OnboardOptions): Promise<OnboardResult> {
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const runtime = options.runtime.toLowerCase() as Address;

  const { record: invite, style } = await getInvite(options.apiUrl, options.inviteId, {
    fetchImpl: options.fetchImpl,
    httpTimeoutMs: options.httpTimeoutMs,
    style: options.routeStyle,
  });

  assertLive(invite, Math.floor(now() / 1000), invite.status === "INVITED");
  assertBound(invite, runtime, options);
  await verifyMetadataDocument(invite, runtime, options);
  await verifyPolicyHash(invite, options.policy);

  let status = invite.status;
  let digest = invite.digest ?? null;
  let consentSignature: Hex | null = invite.consent ?? null;

  if (status === "INVITED") {
    if (invite.deadline < Math.floor(now() / 1000) + 60) {
      throw new OnboardingError("EXPIRED", "consent_deadline_too_close");
    }
    let joined: JoinResponse | null = null;
    try {
      joined = await postJoin({
        apiUrl: options.apiUrl,
        style,
        invite,
        runtime,
        signer: options.signer,
        now,
        fetchImpl: options.fetchImpl,
        httpTimeoutMs: options.httpTimeoutMs,
      });
    } catch (error) {
      // A consumed join is not an error: re-read and resume from the observed
      // state, exactly as the single-use state machine requires.
      if (!(error instanceof OnboardingError) || error.code !== "STATE") throw error;
      const observed = await getInvite(options.apiUrl, options.inviteId, {
        fetchImpl: options.fetchImpl,
        httpTimeoutMs: options.httpTimeoutMs,
        style,
      });
      assertBound(observed.record, runtime, options);
      if (observed.record.status === "REGISTERED") {
        return toResult(
          observed.record,
          observed.record.digest ?? digest,
          observed.record.consent ?? consentSignature,
          runtime,
          options.policy,
        );
      }
      if (observed.record.status !== "JOINED" && observed.record.status !== "CONSENTED") {
        throw error;
      }
      status = observed.record.status;
      digest = observed.record.digest ?? digest;
      consentSignature = observed.record.consent ?? consentSignature;
    }
    if (joined) {
      digest = joined.digest;
      status = "JOINED";
      assertStable(invite, joined);
    }
  }

  if (status === "JOINED") {
    if (!digest) throw new OnboardingError("INVALID_RESPONSE", "missing_digest");
    await verifyDigestOnchainIfConfigured({ ...options, invite, digest, runtime });
    consentSignature = await signConsentDigest(digest, runtime, options.signer);
    try {
      await postConsent({
        apiUrl: options.apiUrl,
        style,
        inviteId: options.inviteId,
        signature: consentSignature,
        fetchImpl: options.fetchImpl,
        httpTimeoutMs: options.httpTimeoutMs,
      });
      status = "CONSENTED";
    } catch (error) {
      if (!(error instanceof OnboardingError) || error.code !== "STATE") throw error;
      const observed = await getInvite(options.apiUrl, options.inviteId, {
        fetchImpl: options.fetchImpl,
        httpTimeoutMs: options.httpTimeoutMs,
        style,
      });
      assertBound(observed.record, runtime, options);
      if (observed.record.status === "REGISTERED") {
        return toResult(
          observed.record,
          digest,
          observed.record.consent ?? consentSignature,
          runtime,
          options.policy,
        );
      }
      if (observed.record.status !== "CONSENTED") {
        throw error;
      }
      status = observed.record.status;
      if (observed.record.consent) consentSignature = observed.record.consent;
    }
  }

  if (status === "REGISTERED") {
    return toResult(invite, digest, consentSignature, runtime, options.policy);
  }

  if (status === "CONSENTED" && digest) {
    await verifyDigestOnchainIfConfigured({ ...options, invite, digest, runtime });
  }

  return pollRegistered({
    apiUrl: options.apiUrl,
    inviteId: options.inviteId,
    style,
    runtime,
    digest,
    consentSignature,
    policy: options.policy,
    chainId: options.chainId,
    registry: options.registry,
    fetchImpl: options.fetchImpl,
    now,
    sleep,
    timeoutMs: options.timeoutMs ?? 600_000,
    httpTimeoutMs: options.httpTimeoutMs,
  });
}

export async function postJoin(input: {
  apiUrl: string;
  style: RouteStyle;
  invite: InviteRecord;
  runtime: Address;
  signer: Signer;
  now: () => number;
  fetchImpl?: FetchLike;
  httpTimeoutMs?: number;
}): Promise<JoinResponse> {
  const { invite, runtime, style } = input;
  let body: Record<string, unknown>;
  if (style === "v1") {
    const signatureDeadline = Math.floor(input.now() / 1000) + 300;
    const message = joinMessage({
      chainId: invite.chainId,
      id: invite.id,
      runtime,
      deadline: invite.deadline,
    });
    const signature = await input.signer.signMessage(message);
    body = { runtime, signatureDeadline, signature };
  } else {
    // Plan 50a's strict body: exactly one field.
    body = { runtime };
  }

  try {
    const response = await requestJson<unknown>(
      `${input.apiUrl.replace(/\/+$/, "")}${invitePath(style, invite.id)}/join`,
      { method: "POST", body: JSON.stringify(body) },
      { timeoutMs: input.httpTimeoutMs, retries: 0, fetchImpl: input.fetchImpl },
    );
    return parseJoinResponse(response.data, invite.id);
  } catch (error) {
    throw toOnboardingError(error);
  }
}

export async function postConsent(input: {
  apiUrl: string;
  style: RouteStyle;
  inviteId: string;
  signature: Hex;
  fetchImpl?: FetchLike;
  httpTimeoutMs?: number;
}): Promise<ConsentResponse> {
  try {
    const response = await requestJson<unknown>(
      `${input.apiUrl.replace(/\/+$/, "")}${invitePath(input.style, input.inviteId)}/consent`,
      { method: "POST", body: JSON.stringify({ signature: input.signature }) },
      { timeoutMs: input.httpTimeoutMs, retries: 0, fetchImpl: input.fetchImpl },
    );
    const record = asRecord(response.data);
    if (!record || record.status !== "CONSENTED") {
      throw new OnboardingError("INVALID_RESPONSE", "consent_response_missing_status");
    }
    return {
      id: String(record.id ?? input.inviteId),
      status: "CONSENTED",
      consent: optionalSignature(record.consent),
      deadline: optionalNumber(record.deadline),
    };
  } catch (error) {
    throw toOnboardingError(error);
  }
}

export async function pollRegistered(input: {
  apiUrl: string;
  inviteId: string;
  style: RouteStyle;
  runtime: Address;
  digest: Hex | null;
  consentSignature: Hex | null;
  policy: Policy;
  chainId?: number;
  registry?: Address;
  fetchImpl?: FetchLike;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  timeoutMs: number;
  httpTimeoutMs?: number;
}): Promise<OnboardResult> {
  const deadline = input.now() + clampTimeout(input.timeoutMs);
  let interval = 3_000;

  for (;;) {
    const observed = await getInvite(input.apiUrl, input.inviteId, {
      fetchImpl: input.fetchImpl,
      httpTimeoutMs: input.httpTimeoutMs,
      style: input.style,
    });
    const record = observed.record;
    assertBound(record, input.runtime, {
      chainId: input.chainId ?? record.chainId,
      registry: input.registry ?? record.registry,
    });

    if (record.digest && input.digest && record.digest.toLowerCase() !== input.digest.toLowerCase()) {
      throw new OnboardingError("INVALID_RESPONSE", "digest_drift");
    }
    if (record.status === "REGISTERED") {
      return toResult(record, input.digest, input.consentSignature, input.runtime, input.policy);
    }
    if (record.status === "EXPIRED") throw new OnboardingError("EXPIRED", "invite_expired");
    if (record.status === "CANCELLED") throw new OnboardingError("CANCELLED", "invite_cancelled");
    if (!record.runtime || record.runtime.toLowerCase() !== input.runtime.toLowerCase()) {
      throw new OnboardingError("WRONG_RUNTIME", "poll_runtime_mismatch");
    }
    if (record.consent && input.digest) {
      await verifyDigestSignature({
        digest: input.digest,
        signature: record.consent,
        expected: input.runtime,
      }).catch((error) => {
        throw new OnboardingError("WRONG_SIGNER", "stored_consent_wrong_signer", error.message);
      });
    }
    if (record.consent && !input.digest) {
      throw new OnboardingError("INVALID_RESPONSE", "stored_consent_without_digest");
    }
    if (input.now() >= deadline) {
      throw new OnboardingError("TIMEOUT", "registration_not_confirmed");
    }
    const jittered = Math.round(interval * (0.8 + Math.random() * 0.4));
    await input.sleep(jittered);
    interval = Math.min(15_000, Math.round(interval * 1.5));
  }
}

export async function verifyDigestOnchain(input: {
  reader: DigestReader;
  invite: InviteRecord;
  digest: Hex;
  runtime: Address;
  policy: Policy;
  agentId?: bigint;
  nonce?: bigint;
}): Promise<Hex> {
  const record = input.invite;
  if (!record.vault) throw new OnboardingError("INVALID_RESPONSE", "invite_missing_vault");
  if (!record.metadataURI) throw new OnboardingError("INVALID_RESPONSE", "invite_missing_metadata_uri");
  if (!record.deadline) throw new OnboardingError("INVALID_RESPONSE", "invite_missing_deadline");

  const actualChainId = await input.reader.chainId();
  if (record.chainId && actualChainId !== record.chainId) {
    throw new OnboardingError(
      "INVALID_RESPONSE",
      "chain_id_mismatch",
      `RPC chain id ${actualChainId} does not match invite ${record.chainId}`,
    );
  }

  const nonce = input.nonce ?? (await input.reader.consentNonce(record.operator));
  const onchain = await input.reader.runtimeDigest({
    operator: record.operator,
    runtime: input.runtime,
    agentId: input.agentId ?? 0n,
    vault: record.vault,
    metadataURIHash: keccak256(stringToHex(record.metadataURI)),
    nonce,
    deadline: BigInt(record.deadline),
  });

  if (onchain.toLowerCase() !== input.digest.toLowerCase()) {
    throw new OnboardingError(
      "INVALID_RESPONSE",
      "digest_mismatch",
      "join digest does not match the registry runtimeDigest",
    );
  }
  return onchain;
}

async function verifyDigestOnchainIfConfigured(
  options: OnboardOptions & { invite: InviteRecord; digest: Hex; runtime: Address },
): Promise<void> {
  const reader = resolveDigestReader(options);
  if (!reader) {
    throw new OnboardingError("CONFIG", "digest_reader_not_configured");
  }
  await verifyDigestOnchain({
    reader,
    invite: options.invite,
    digest: options.digest,
    runtime: options.runtime,
    policy: options.policy,
  });
}

function resolveDigestReader(options: OnboardOptions): DigestReader | null {
  if (options.onchain) return options.onchain;
  if (options.rpcUrl && options.chainId && options.registry) {
    return new ChainReader({
      rpcUrl: options.rpcUrl,
      chainId: options.chainId,
      registry: options.registry,
    });
  }
  return null;
}

export async function signConsentDigest(
  digest: Hex,
  runtime: Address,
  signer: Signer,
): Promise<Hex> {
  if (!BYTES32_RE.test(digest)) {
    throw new OnboardingError("INVALID_RESPONSE", "digest_not_32_bytes");
  }
  const signerAddress = await signer.address();
  if (signerAddress.toLowerCase() !== runtime.toLowerCase()) {
    throw new OnboardingError("WRONG_RUNTIME", "signer_does_not_match_runtime");
  }
  const signature = await signer.signDigest(digest);
  await verifyDigestSignature({ digest, signature, expected: runtime });
  return signature;
}

export async function verifyPolicyHash(invite: InviteRecord, policy: Policy): Promise<void> {
  const local = policyHash(policy);
  if (local.toLowerCase() !== invite.policyHash.toLowerCase()) {
    throw new OnboardingError(
      "INVALID_RESPONSE",
      "policy_hash_mismatch",
      `local policy hash ${local} does not match invite ${invite.policyHash}`,
    );
  }
}

export async function verifyMetadataDocument(
  invite: InviteRecord,
  runtime: Address,
  options: { fetchImpl?: FetchLike; httpTimeoutMs?: number } = {},
): Promise<Hex> {
  if (!isSafeHttpUrl(invite.metadataURI)) {
    throw new OnboardingError("INVALID_RESPONSE", "metadata_uri_insecure");
  }
  let document: unknown;
  try {
    const response = await requestJson<unknown>(
      invite.metadataURI,
      { method: "GET" },
      { timeoutMs: options.httpTimeoutMs, retries: 2, fetchImpl: options.fetchImpl },
    );
    document = response.data;
  } catch (error) {
    throw toOnboardingError(error);
  }

  const record = asRecord(document);
  const instifi = asRecord(record?.instifi);
  if (!record || !instifi) {
    throw new OnboardingError("INVALID_RESPONSE", "registration_document_missing_instifi");
  }
  const input = instifi.metadataHashInput;
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new OnboardingError("INVALID_RESPONSE", "metadata_hash_input_missing");
  }

  const recomputed = keccak256(stringToHex(canonicalJson(input)));
  if (recomputed.toLowerCase() !== invite.metadataHash.toLowerCase()) {
    throw new OnboardingError("INVALID_RESPONSE", "metadata_hash_mismatch");
  }
  if (
    typeof instifi.metadataHash === "string" &&
    instifi.metadataHash.toLowerCase() !== recomputed.toLowerCase()
  ) {
    throw new OnboardingError("INVALID_RESPONSE", "registration_metadata_hash_mismatch");
  }
  if (instifi.runtime && String(instifi.runtime).toLowerCase() !== runtime.toLowerCase()) {
    throw new OnboardingError("INVALID_RESPONSE", "registration_runtime_mismatch");
  }
  if (instifi.operator && String(instifi.operator).toLowerCase() !== invite.operator.toLowerCase()) {
    throw new OnboardingError("INVALID_RESPONSE", "registration_operator_mismatch");
  }
  if (instifi.registry && String(instifi.registry).toLowerCase() !== invite.registry.toLowerCase()) {
    throw new OnboardingError("INVALID_RESPONSE", "registration_registry_mismatch");
  }
  if (instifi.chainId !== undefined && Number(instifi.chainId) !== invite.chainId) {
    throw new OnboardingError("INVALID_RESPONSE", "registration_chain_id_mismatch");
  }
  if (instifi.onboardingId && String(instifi.onboardingId) !== invite.id) {
    throw new OnboardingError("INVALID_RESPONSE", "registration_invite_id_mismatch");
  }

  return recomputed;
}

export function joinMessage(input: {
  chainId: number;
  id: string;
  runtime: Address;
  deadline: number;
}): string {
  return [
    "InstiFi API v1",
    "action: onboarding.join",
    `chainId: ${input.chainId}`,
    `id: ${input.id}`,
    `runtime: ${input.runtime}`,
    `deadline: ${input.deadline}`,
  ].join("\n");
}

export function assertBound(
  invite: InviteRecord,
  runtime: Address,
  expected: { chainId?: number; registry?: Address } = {},
): void {
  if (invite.runtime.toLowerCase() !== runtime.toLowerCase()) {
    throw new OnboardingError("WRONG_RUNTIME", "invite_runtime_mismatch");
  }
  if (invite.operator.toLowerCase() === invite.runtime.toLowerCase()) {
    throw new OnboardingError("INVALID_RESPONSE", "operator_equals_runtime");
  }
  if (expected.chainId !== undefined && invite.chainId !== expected.chainId) {
    throw new OnboardingError("INVALID_RESPONSE", "invite_chain_id_mismatch");
  }
  if (
    expected.registry !== undefined &&
    invite.registry.toLowerCase() !== expected.registry.toLowerCase()
  ) {
    throw new OnboardingError("INVALID_RESPONSE", "invite_registry_mismatch");
  }
  if (!isSafeHttpUrl(invite.metadataURI)) {
    throw new OnboardingError("INVALID_RESPONSE", "metadata_uri_insecure");
  }
  if (!ADDRESS_RE.test(invite.operator) || !ADDRESS_RE.test(invite.runtime)) {
    throw new OnboardingError("INVALID_RESPONSE", "invite_address_invalid");
  }
}

export function assertLive(invite: InviteRecord, nowSeconds: number, requireJoinWindow = false): void {
  if (invite.status === "REGISTERED") return;
  if (invite.status === "EXPIRED") throw new OnboardingError("EXPIRED", "invite_expired");
  if (invite.status === "CANCELLED") throw new OnboardingError("CANCELLED", "invite_cancelled");
  if (invite.deadline <= nowSeconds) throw new OnboardingError("EXPIRED", "consent_deadline_passed");
  if (requireJoinWindow && invite.deadline < nowSeconds + 60) {
    throw new OnboardingError("EXPIRED", "consent_deadline_too_close");
  }
  if (invite.expiresAt !== undefined) {
    const ttl = invite.expiresAt > 10_000_000_000 ? Math.floor(invite.expiresAt / 1000) : invite.expiresAt;
    if (ttl <= nowSeconds) throw new OnboardingError("EXPIRED", "invite_storage_expired");
  }
}

export function assertStable(a: InviteRecord, b: JoinResponse): void {
  if (a.id !== b.id) throw new OnboardingError("INVALID_RESPONSE", "invite_id_changed");
  if (a.metadataURI !== b.metadataURI) {
    throw new OnboardingError("INVALID_RESPONSE", "metadata_uri_drift");
  }
  if (a.metadataHash.toLowerCase() !== b.metadataHash.toLowerCase()) {
    throw new OnboardingError("INVALID_RESPONSE", "metadata_hash_drift");
  }
  if (a.policyHash.toLowerCase() !== b.policyHash.toLowerCase()) {
    throw new OnboardingError("INVALID_RESPONSE", "policy_hash_drift");
  }
  if (Math.abs(a.deadline - b.deadline) > 1) {
    throw new OnboardingError("INVALID_RESPONSE", "deadline_drift");
  }
  if (b.vault && a.vault && a.vault.toLowerCase() !== b.vault.toLowerCase()) {
    throw new OnboardingError("INVALID_RESPONSE", "vault_drift");
  }
}

export function parseInvite(value: unknown): InviteRecord {
  const record = asRecord(value);
  if (!record) throw new OnboardingError("INVALID_RESPONSE", "invite_not_object");
  const id = requiredString(record.id, "invite_id");
  assertInviteId(id);
  const status = requiredStatus(record.status);
  const chainId = requiredInteger(record.chainId, "invite_chain_id");
  const registry = requiredAddress(record.registry, "invite_registry");
  const operator = requiredAddress(record.operator, "invite_operator");
  const runtime = requiredAddress(record.runtime, "invite_runtime");
  const metadataURI = requiredString(record.metadataURI, "invite_metadata_uri");
  const metadataHash = requiredHex(record.metadataHash, "invite_metadata_hash");
  const policyHashValue = requiredHex(record.policyHash, "invite_policy_hash");
  const deadline = requiredInteger(record.deadline, "invite_deadline");
  if (!isSafeHttpUrl(metadataURI)) {
    throw new OnboardingError("INVALID_RESPONSE", "metadata_uri_insecure");
  }
  return {
    id,
    status,
    chainId,
    registry,
    operator,
    runtime,
    metadataURI,
    metadataHash,
    policyHash: policyHashValue,
    deadline,
    expiresAt: optionalNumber(record.expiresAt),
    vault: optionalAddress(record.vault),
    digest: optionalHex(record.digest),
    consent: optionalSignature(record.consent),
    agentId: record.agentId === undefined || record.agentId === null ? null : String(record.agentId),
    txHash: optionalHex(record.txHash),
    createdAt: optionalNumber(record.createdAt),
    updatedAt: optionalNumber(record.updatedAt),
  };
}

export function parseJoinResponse(value: unknown, expectedId: string): JoinResponse {
  const record = asRecord(value);
  if (!record) throw new OnboardingError("INVALID_RESPONSE", "join_response_not_object");
  if (String(record.id) !== expectedId) {
    throw new OnboardingError("INVALID_RESPONSE", "join_response_id_changed");
  }
  if (record.status !== "JOINED") {
    throw new OnboardingError("INVALID_RESPONSE", "join_response_status");
  }
  const digest = requiredHex(record.digest, "join_digest");
  if (!BYTES32_RE.test(digest)) throw new OnboardingError("INVALID_RESPONSE", "digest_not_32_bytes");
  return {
    id: String(record.id),
    status: "JOINED",
    digest,
    vault: optionalAddress(record.vault),
    metadataURI: requiredString(record.metadataURI, "join_metadata_uri"),
    metadataHash: requiredHex(record.metadataHash, "join_metadata_hash"),
    policyHash: requiredHex(record.policyHash, "join_policy_hash"),
    deadline: requiredInteger(record.deadline, "join_deadline"),
  };
}

function toResult(
  invite: InviteRecord,
  digest: Hex | null,
  consentSignature: Hex | null,
  runtime: Address,
  policy: Policy,
): OnboardResult {
  if (!invite.agentId) throw new OnboardingError("INVALID_RESPONSE", "registered_missing_agent_id");
  if (!invite.vault) throw new OnboardingError("INVALID_RESPONSE", "registered_missing_vault");
  return {
    inviteId: invite.id,
    status: "REGISTERED",
    digest,
    consentSignature,
    agentId: invite.agentId,
    vault: invite.vault,
    runtime,
    operator: invite.operator,
    policyHash: policyHash(policy),
  };
}

export function toOnboardingError(error: unknown): OnboardingError {
  if (error instanceof OnboardingError) return error;
  if (error instanceof HttpError) {
    if (error.status === 404) return new OnboardingError("NOT_FOUND", error.code, error.message);
    if (error.status === 409) return new OnboardingError("STATE", error.code, error.message);
    if (error.status === 410) return new OnboardingError("EXPIRED", error.code, error.message);
    if (error.status === 401) return new OnboardingError("WRONG_SIGNER", error.code, error.message);
    if (error.status === 403) return new OnboardingError("WRONG_RUNTIME", error.code, error.message);
    if (error.status === 429) return new OnboardingError("RATE_LIMITED", error.code, error.message);
    if (error.status >= 500 || error.status === 0) {
      return new OnboardingError("NETWORK", error.code, error.message);
    }
    return new OnboardingError("API", error.code, error.message);
  }
  return new OnboardingError(
    "API",
    "unexpected",
    error instanceof Error ? error.message : String(error),
  );
}

function clampTimeout(value: number): number {
  return Math.max(60_000, Math.min(60 * 60_000, value));
}

function assertInviteId(value: string): void {
  if (!INVITE_ID_RE.test(value)) {
    throw new OnboardingError("CONFIG", "invite_id_invalid");
  }
}

function requiredString(value: unknown, detail: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new OnboardingError("INVALID_RESPONSE", detail);
  }
  return value;
}

function requiredInteger(value: unknown, detail: string): number {
  if (!Number.isSafeInteger(value) || (value as number) <= 0) {
    throw new OnboardingError("INVALID_RESPONSE", detail);
  }
  return value as number;
}

function optionalNumber(value: unknown): number | undefined {
  return Number.isSafeInteger(value) ? (value as number) : undefined;
}

function requiredAddress(value: unknown, detail: string): Address {
  if (typeof value !== "string" || !ADDRESS_RE.test(value)) {
    throw new OnboardingError("INVALID_RESPONSE", detail);
  }
  return getAddress(value).toLowerCase() as Address;
}

function optionalAddress(value: unknown): Address | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || !ADDRESS_RE.test(value)) {
    throw new OnboardingError("INVALID_RESPONSE", "address_invalid");
  }
  return getAddress(value).toLowerCase() as Address;
}

function requiredHex(value: unknown, detail: string): Hex {
  if (typeof value !== "string" || !BYTES32_RE.test(value)) {
    throw new OnboardingError("INVALID_RESPONSE", detail);
  }
  return value.toLowerCase() as Hex;
}

function optionalHex(value: unknown): Hex | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || !BYTES32_RE.test(value)) return undefined;
  return value.toLowerCase() as Hex;
}

function optionalSignature(value: unknown): Hex | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || !SIGNATURE_RE.test(value)) return undefined;
  return value.toLowerCase() as Hex;
}

function requiredStatus(value: unknown): InviteStatus {
  if (
    value === "INVITED" ||
    value === "JOINED" ||
    value === "CONSENTED" ||
    value === "REGISTERED" ||
    value === "EXPIRED" ||
    value === "CANCELLED"
  ) {
    return value;
  }
  throw new OnboardingError("INVALID_RESPONSE", "invite_status_invalid");
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}