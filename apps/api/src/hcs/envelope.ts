import type { ApiConfig } from "../config.ts";
import type { TopicKind } from "../db/hcs-mirror.ts";

/**
 * HCS message envelope (plan `30b-data-indexer-outbox.md` §10).
 *
 * One small JSON object per message. HCS caps a message at 1024 bytes and the
 * SDK chunks anything larger, which forces every consumer to reassemble. We stay
 * under the cap instead: the envelope carries the commitment (hash + signature)
 * and the fields an agent needs to react, while the API keeps the full record.
 */
export const HCS_SCHEMA_VERSION = "instifi.hcs.v1";
export const HCS_MAX_BYTES = 1024;

export interface HcsEnvelope {
  v: typeof HCS_SCHEMA_VERSION;
  type: "decision.recorded";
  chainId: number;
  at: string;
  decisionId: string;
  decisionHash: string;
  agentId: string;
  runtime: string;
  requestId: string;
  action: string;
  policyHash?: string;
  observedAt: number;
  signature: string;
  terms?: Record<string, unknown>;
  /** The agent's rationale, trimmed to keep the message under one HCS chunk. */
  reason?: string;
}

export interface TopicBinding {
  kind: TopicKind;
  topicId: string;
}

export function configuredTopics(config: ApiConfig): TopicBinding[] {
  const topics = config.topics;
  if (!topics) return [];
  const bindings: TopicBinding[] = [];
  if (topics.market) bindings.push({ kind: "market", topicId: topics.market });
  if (topics.decisions) bindings.push({ kind: "decisions", topicId: topics.decisions });
  if (topics.economics) bindings.push({ kind: "economics", topicId: topics.economics });
  return bindings;
}

export function byteLength(value: string): number {
  return Buffer.byteLength(value, "utf8");
}

/**
 * Trim optional fields until the envelope fits one HCS message. The required
 * fields are the commitment (decision hash + signature) and routing metadata, so
 * those are never dropped.
 */
export function fitEnvelope(envelope: HcsEnvelope): { message: string; trimmed: string[] } {
  const trimmed: string[] = [];
  let candidate: HcsEnvelope = { ...envelope };
  let message = JSON.stringify(candidate);

  if (candidate.terms && byteLength(message) > HCS_MAX_BYTES) {
    const { terms: _terms, ...rest } = candidate;
    candidate = rest;
    trimmed.push("terms");
    message = JSON.stringify(candidate);
  }
  if (byteLength(message) > HCS_MAX_BYTES) {
    const { reason: _reason, ...rest } = candidate;
    candidate = rest;
    trimmed.push("reason");
    message = JSON.stringify(candidate);
  }
  if (byteLength(message) > HCS_MAX_BYTES) {
    const { policyHash: _policyHash, ...rest } = candidate;
    candidate = rest;
    trimmed.push("policyHash");
    message = JSON.stringify(candidate);
  }

  if (byteLength(message) > HCS_MAX_BYTES) {
    throw new Error(
      `hcs_message_too_large: ${byteLength(message)} bytes for decision ${candidate.decisionId}`,
    );
  }
  return { message, trimmed };
}

const stringField = (value: unknown): string =>
  typeof value === "string" ? value : typeof value === "number" ? String(value) : "";

const optionalString = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

const recordField = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

/**
 * Build the decisions-topic message.
 *
 * The full message carries the exact unsigned body an agent signed, so a reader
 * can recompute the decision hash and recover the signer itself. When the body
 * is too large for one HCS message we fall back to the compact commitment
 * envelope, which keeps the hash, signature and routing fields but drops the
 * body (and, if needed, optional fields).
 */
export function decisionMessage(input: {
  chainId: number;
  decisionId: string;
  decisionHash: string;
  signature: string;
  body: Record<string, unknown>;
  at?: number;
}): { message: string; mode: "full" | "compact"; trimmed: string[] } {
  const at = input.at ?? Math.floor(Date.now() / 1000);
  const full = {
    v: HCS_SCHEMA_VERSION,
    type: "decision.recorded" as const,
    at: new Date(at * 1000).toISOString(),
    decisionId: input.decisionId,
    decisionHash: input.decisionHash,
    signature: input.signature,
    body: input.body,
  };
  const fullMessage = JSON.stringify(full);
  if (byteLength(fullMessage) <= HCS_MAX_BYTES) {
    return { message: fullMessage, mode: "full", trimmed: [] };
  }

  const body = input.body;
  const compact = fitEnvelope(
    decisionEnvelope({
      chainId: input.chainId,
      decisionId: input.decisionId,
      decisionHash: input.decisionHash,
      agentId: stringField(body.agentId),
      runtime: stringField(body.runtime),
      requestId: stringField(body.requestId),
      action: stringField(body.action),
      policyHash: optionalString(body.policyHash),
      observedAt: typeof body.observedAt === "number" ? body.observedAt : 0,
      signature: input.signature,
      terms: recordField(body.terms),
      reason: optionalString(body.reason),
      at,
    }),
  );
  return { message: compact.message, mode: "compact", trimmed: compact.trimmed };
}

export function decisionEnvelope(input: {
  chainId: number;
  decisionId: string;
  decisionHash: string;
  agentId: string;
  runtime: string;
  requestId: string;
  action: string;
  policyHash?: string;
  observedAt: number;
  signature: string;
  terms?: Record<string, unknown>;
  /** The agent's rationale, trimmed to keep the message under one HCS chunk. */
  reason?: string;
  at?: number;
}): HcsEnvelope {
  return {
    v: HCS_SCHEMA_VERSION,
    type: "decision.recorded",
    chainId: input.chainId,
    at: new Date((input.at ?? Math.floor(Date.now() / 1000)) * 1000).toISOString(),
    decisionId: input.decisionId,
    decisionHash: input.decisionHash,
    agentId: input.agentId,
    runtime: input.runtime,
    requestId: input.requestId,
    action: input.action,
    policyHash: input.policyHash,
    observedAt: input.observedAt,
    signature: input.signature,
    ...(input.terms ? { terms: input.terms } : {}),
    ...(input.reason ? { reason: input.reason.slice(0, 200) } : {}),
  };
}
