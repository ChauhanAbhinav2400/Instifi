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
