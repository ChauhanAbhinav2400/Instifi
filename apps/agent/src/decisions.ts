import { randomUUID } from "node:crypto";
import { keccak256, stringToHex } from "viem";
import { HttpError, requestJson, type FetchLike } from "./market.ts";
import { canonicalJson } from "./policy.ts";
import { verifyMessageSignature, type Signer } from "./signer.ts";
import type { Address, DecisionKind, DecisionResponse, EngineDecision, Hex, SignedDecision, UnsignedDecision } from "./types.ts";
import type { Logger } from "./log.ts";

export class DecisionError extends Error {
  readonly code: "invalid_signature" | "stale_decision" | "undelivered" | "payload_too_large" | "invalid_decision";
  constructor(code: DecisionError["code"], message: string) {
    super(message);
    this.name = "DecisionError";
    this.code = code;
  }
}

export type DecisionInput = Omit<UnsignedDecision, "schemaVersion" | "decisionId" | "observedAt"> & {
  decisionId?: string;
  observedAt?: number;
};

const MAX_DECISION_BYTES = 16 * 1024;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function buildDecision(input: DecisionInput, now = Date.now()): UnsignedDecision {
  const decision: UnsignedDecision = {
    schemaVersion: "instifi.decision.v1",
    decisionId: input.decisionId ?? randomUUID(),
    chainId: input.chainId,
    registry: input.registry,
    agentId: input.agentId,
    runtime: input.runtime,
    requestId: input.requestId,
    kind: input.kind,
    action: input.action,
    terms: input.terms,
    policyHash: input.policyHash,
    oracle: input.oracle,
    observedAt: input.observedAt ?? Math.floor(now / 1000),
    txHash: input.txHash,
    reason: input.reason.slice(0, 200),
  };
  assertDecisionShape(decision);
  return decision;
}

function assertDecisionShape(decision: UnsignedDecision): void {
  if (decision.schemaVersion !== "instifi.decision.v1") throw new DecisionError("invalid_decision", "unsupported decision schema");
  if (!UUID_RE.test(decision.decisionId)) throw new DecisionError("invalid_decision", "decisionId must be a UUID");
  if (!Number.isSafeInteger(decision.chainId) || decision.chainId <= 0) {
    throw new DecisionError("invalid_decision", "chainId must be positive");
  }
  if (!/^0x[0-9a-fA-F]{40}$/.test(decision.registry) || !/^0x[0-9a-fA-F]{40}$/.test(decision.runtime)) {
    throw new DecisionError("invalid_decision", "registry and runtime must be addresses");
  }
  if (decision.agentId.length === 0) throw new DecisionError("invalid_decision", "agentId is required");
  if (decision.reason.length === 0 || decision.reason.length > 200) {
    throw new DecisionError("invalid_decision", "reason must be 1..200 characters");
  }
  if (decision.terms && (!Number.isInteger(decision.terms.aprBps) || decision.terms.aprBps < 0)) {
    throw new DecisionError("invalid_decision", "terms.aprBps must be a non-negative integer");
  }
  if (Buffer.byteLength(JSON.stringify({ ...decision, signature: "0x" }), "utf8") > MAX_DECISION_BYTES) {
    throw new DecisionError("payload_too_large", "decision exceeds 16 KiB");
  }
}

export const canonicalDecision = (decision: UnsignedDecision): string => canonicalJson(decision);
export const decisionHash = (decision: UnsignedDecision): Hex => keccak256(stringToHex(canonicalDecision(decision)));

export async function signDecision(decision: UnsignedDecision, signer: Signer): Promise<SignedDecision> {
  const text = canonicalDecision(decision);
  const signature = await signer.signMessage(text);
  const runtime = await signer.address();
  await verifyMessageSignature({ text, signature, expected: runtime });
  if (runtime.toLowerCase() !== decision.runtime.toLowerCase()) {
    throw new DecisionError("invalid_signature", "decision runtime does not match signer");
  }
  return { ...decision, signature };
}

export type PostDecisionOptions = {
  apiUrl: string;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  maxAttempts?: number;
  logger?: Logger;
};

/**
 * Posts the exact signed bytes. The caller persists the body before calling
 * this so a retry never re-signs with a new clock.
 */
export const postDecision = (body: SignedDecision, options: PostDecisionOptions): Promise<DecisionResponse> =>
  postDecisionBytes(JSON.stringify(body), options);
export async function postDecisionBytes(serialized: string, options: PostDecisionOptions): Promise<DecisionResponse> {
  if (Buffer.byteLength(serialized, "utf8") > MAX_DECISION_BYTES) {
    throw new DecisionError("payload_too_large", "decision exceeds 16 KiB");
  }
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const maxAttempts = options.maxAttempts ?? 10;
  const base = options.apiUrl.replace(/\/+$/, "");
  const urls = [`${base}/api/decisions`, `${base}/api/v1/decisions`];
  let urlIndex = 0;
  let lastError: unknown;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const response = await requestJson<unknown>(
        urls[urlIndex],
        { method: "POST", body: serialized },
        { timeoutMs: options.timeoutMs, retries: 0, fetchImpl: options.fetchImpl },
      );
      const record = asRecord(response.data);
      return {
        decisionId: String(record?.decisionId ?? bodyDecisionId(serialized)),
        decisionHash: optionalHex(record?.decisionHash),
        status: typeof record?.status === "string" ? record.status : "RECORDED",
        hcs: typeof record?.hcs === "string" ? record.hcs : undefined,
        receivedAt: typeof record?.receivedAt === "number" ? record.receivedAt : undefined,
      };
    } catch (error) {
      lastError = error;
      if (error instanceof HttpError) {
        if ((error.status === 404 || error.status === 405) && urlIndex === 0) {
          urlIndex = 1;
          continue;
        }
        if (error.status === 409 && error.code === "duplicate_decision") {
          return { decisionId: bodyDecisionId(serialized), status: "DUPLICATE_ACCEPTED" };
        }
        if (error.status === 422) throw new DecisionError("stale_decision", error.message);
        if (error.status === 401) throw new DecisionError("invalid_signature", error.message);
        if (error.status === 429) {
          if (attempt + 1 >= maxAttempts) break;
          await sleep(error.retryAfterMs ?? backoff(attempt));
          continue;
        }
        if (error.status < 500 && error.status !== 0) throw new DecisionError("invalid_decision", error.message);
      }
      if (attempt + 1 >= maxAttempts) break;
      await sleep(backoff(attempt));
    }
  }
  const reason = lastError instanceof Error ? lastError.message : String(lastError);
  options.logger?.error("decision.undelivered", { reason });
  throw new DecisionError("undelivered", reason || "decision could not be delivered");
}

export class DecisionPublisher {
  private readonly options: PostDecisionOptions;
  private readonly signer: Signer;
  constructor(options: PostDecisionOptions & { signer: Signer }) {
    this.options = options;
    this.signer = options.signer;
  }
  prepare(decision: UnsignedDecision): Promise<SignedDecision> {
    return signDecision(decision, this.signer);
  }
  publishSigned(body: SignedDecision): Promise<DecisionResponse> {
    return postDecision(body, this.options);
  }
}

export function buildEngineDecision(input: {
  chainId: number;
  registry: Address;
  agentId: string;
  runtime: Address;
  requestId: string;
  policyHash: Hex;
  oracle: { price: string; updatedAt: number } | null;
  decision: EngineDecision;
  txHash?: Hex | null;
  now?: number;
}): UnsignedDecision {
  const base = {
    chainId: input.chainId,
    registry: input.registry,
    agentId: input.agentId,
    runtime: input.runtime,
    requestId: input.requestId,
    policyHash: input.policyHash,
    oracle: input.oracle,
    txHash: input.txHash ?? null,
    observedAt: Math.floor((input.now ?? Date.now()) / 1000),
  };
  if (input.decision.kind === "ABSTAIN") {
    const expired = input.decision.reason === "policy_expired";
    const kind: DecisionKind = expired ? "POLICY_EXPIRED" : input.decision.fatal ? "GUARD_REJECTED" : "ABSTAINED";
    return buildDecision({
      ...base,
      kind,
      action: expired ? "EXPIRE" : input.decision.fatal ? "REJECT" : "ABSTAIN",
      terms: null,
      reason: input.decision.detail ? `${input.decision.reason}:${input.decision.detail}` : input.decision.reason,
    }, input.now);
  }
  if (input.decision.kind === "CANCEL") {
    return buildDecision({ ...base, kind: "OFFER_CANCELLED", action: "CANCEL", terms: null, reason: input.decision.reason }, input.now);
  }
  return buildDecision({
    ...base,
    kind: input.decision.kind === "BID" ? "OFFER_SUBMITTED" : "OFFER_REPLACED",
    action: input.decision.kind === "BID" ? "SUBMIT" : "REPLACE",
    terms: {
      aprBps: input.decision.aprBps,
      collateral: input.decision.collateral.toString(),
      expiresAt: input.decision.expiresAt,
    },
    reason: input.decision.reason,
  }, input.now);
}

function bodyDecisionId(serialized: string): string {
  try {
    return String((JSON.parse(serialized) as Record<string, unknown>).decisionId ?? "unknown");
  } catch {
    return "unknown";
  }
}

const backoff = (attempt: number) => Math.min(60_000, 1000 * 2 ** attempt);

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function optionalHex(value: unknown): Hex | undefined {
  return typeof value === "string" && /^0x[0-9a-fA-F]{64}$/.test(value) ? (value.toLowerCase() as Hex) : undefined;
}
