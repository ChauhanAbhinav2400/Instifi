import { keccak256, stringToHex, verifyMessage } from "viem";
import { canonicalJson } from "./policy.ts";
import { requestJson, type FetchLike } from "./market.ts";
import type { AgentState } from "./state.ts";
import type { Address, Hex } from "./types.ts";
import type { Logger } from "./log.ts";

/**
 * Direct HCS follower (optional reference capability).
 *
 * The platform API remains the source of request details: this module only turns
 * consensus messages into a trigger. A market event wakes the normal tick; a
 * decision is trusted only when its body re-hashes and the EIP-191 signature
 * recovers to the runtime named in that body AND the configured registry binding
 * callback validates its current runtime, policy, chain and registry. Without
 * that callback, a signature alone never counts as verified. The compact `instifi.hcs.v1`
 * envelope carries a commitment, not the body, so it cannot be verified from the
 * topic alone and is treated as an untrusted hint.
 */

export type HcsWireMessage = {
  sequenceNumber: string;
  consensusTimestamp: string | null;
  topicId: string;
  payload: Record<string, unknown>;
};

export type HcsTopicPage = {
  messages: HcsWireMessage[];
  /** Highest sequence in the page, or the requested cursor when the page is empty. */
  nextCursor: string;
};

export type PollTopicInput = {
  mirrorUrl: string;
  topicId: string;
  afterSequence?: string | null;
  limit?: number;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
};

export class HcsFollowError extends Error {
  readonly code: "invalid_page" | "invalid_cursor";
  constructor(code: HcsFollowError["code"], message: string) {
    super(message);
    this.name = "HcsFollowError";
    this.code = code;
  }
}

const DEFAULT_PAGE_LIMIT = 100;
const MIRROR_MAX_LIMIT = 100;

/**
 * One mirror page of a topic, decoded to JSON objects.
 *
 * The request is exactly:
 * `GET {mirror}/api/v1/topics/{topicId}/messages?limit=<n>&order=asc&sequencenumber=gt:<cursor>`
 *
 * Malformed entries are ignored (they cannot trigger anything), but their
 * sequence numbers still advance the cursor so a bad message is not re-read on
 * every poll.
 */
export async function pollTopic(input: PollTopicInput): Promise<HcsTopicPage> {
  const after = input.afterSequence ?? "0";
  if (!/^\d+$/.test(after)) throw new HcsFollowError("invalid_cursor", "afterSequence must be a decimal sequence number");
  const limit = Math.min(MIRROR_MAX_LIMIT, Math.max(1, Math.floor(input.limit ?? DEFAULT_PAGE_LIMIT)));
  const base = input.mirrorUrl.replace(/\/+$/, "");
  const url = `${base}/api/v1/topics/${encodeURIComponent(input.topicId)}/messages`
    + `?limit=${limit}&order=asc&sequencenumber=gt:${encodeURIComponent(after)}`;

  const response = await requestJson<unknown>(
    url,
    { method: "GET" },
    { timeoutMs: input.timeoutMs, retries: 1, fetchImpl: input.fetchImpl },
  );
  const record = asRecord(response.data);
  if (!record || !Array.isArray(record.messages)) {
    throw new HcsFollowError("invalid_page", `mirror returned no message array for ${input.topicId}`);
  }

  let nextCursor = after;
  const messages: HcsWireMessage[] = [];
  for (const entry of record.messages) {
    const message = asRecord(entry);
    if (!message) continue;
    const sequence = sequenceNumber(message.sequence_number);
    if (sequence === null) continue;
    if (BigInt(sequence) > BigInt(nextCursor)) nextCursor = sequence;
    const payload = decodePayload(message.message);
    if (!payload) continue;
    messages.push({
      sequenceNumber: sequence,
      consensusTimestamp: typeof message.consensus_timestamp === "string" ? message.consensus_timestamp : null,
      topicId: typeof message.topic_id === "string" ? message.topic_id : input.topicId,
      payload,
    });
  }
  messages.sort((left, right) => Number(BigInt(left.sequenceNumber) - BigInt(right.sequenceNumber)));
  return { messages, nextCursor };
}

export type VerifyDecisionSignature = (input: {
  message: string;
  signature: Hex;
  address: Address;
}) => Promise<boolean>;

export type DecisionVerification =
  | {
    ok: true;
    decisionId: string | null;
    decisionHash: Hex;
    runtime: Address;
    body: Record<string, unknown>;
  }
  | {
    ok: false;
    reason: "not_a_decision" | "missing_body" | "malformed" | "hash_mismatch" | "invalid_signature";
    detail: string;
  };

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const HASH_RE = /^0x[0-9a-fA-F]{64}$/;
const SIGNATURE_RE = /^0x[0-9a-fA-F]{130}$/;

const defaultVerify: VerifyDecisionSignature = ({ message, signature, address }) =>
  verifyMessage({ address, message, signature });

/**
 * Verifies a `decision.recorded` message that publishes the full decision body.
 *
 * - `canonicalJson(body)` must hash to `payload.decisionHash`;
 * - the EIP-191 signature must recover to `body.runtime`.
 *
 * Never throws: an unexpected shape is a typed rejection. A message without a
 * body (`missing_body`) is the compact envelope, which commits to a decision but
 * cannot be checked from the topic alone.
 */
export async function verifyDecisionMessage(
  payload: unknown,
  verify: VerifyDecisionSignature = defaultVerify,
): Promise<DecisionVerification> {
  const record = asRecord(payload);
  if (!record) return { ok: false, reason: "malformed", detail: "message is not an object" };
  if (record.type !== "decision.recorded") {
    return { ok: false, reason: "not_a_decision", detail: "message type is not decision.recorded" };
  }
  const body = parseBody(record.body);
  if (!body) return { ok: false, reason: "missing_body", detail: "decision message carries no body" };
  const signature = typeof record.signature === "string" ? record.signature.trim() : "";
  if (!SIGNATURE_RE.test(signature)) {
    return { ok: false, reason: "malformed", detail: "signature must be a 65-byte hex string" };
  }
  const runtime = typeof body.runtime === "string" ? body.runtime.trim() : "";
  if (!ADDRESS_RE.test(runtime)) {
    return { ok: false, reason: "malformed", detail: "body.runtime must be an address" };
  }
  const decisionHash = typeof record.decisionHash === "string" ? record.decisionHash.trim() : "";
  if (!HASH_RE.test(decisionHash)) {
    return { ok: false, reason: "malformed", detail: "decisionHash must be a 32-byte hex string" };
  }
  const envelopeDecisionId = typeof record.decisionId === "string" ? record.decisionId : null;
  const bodyDecisionId = typeof body.decisionId === "string" ? body.decisionId : null;
  if (envelopeDecisionId && bodyDecisionId && envelopeDecisionId !== bodyDecisionId) {
    return { ok: false, reason: "malformed", detail: "envelope and body decision ids differ" };
  }

  const message = canonicalJson(body);
  const computed = keccak256(stringToHex(message));
  if (computed.toLowerCase() !== decisionHash.toLowerCase()) {
    return { ok: false, reason: "hash_mismatch", detail: "body does not hash to decisionHash" };
  }

  let recovered = false;
  try {
    recovered = await verify({ message, signature: signature as Hex, address: runtime as Address });
  } catch {
    return { ok: false, reason: "invalid_signature", detail: "signature could not be decoded" };
  }
  if (!recovered) {
    return { ok: false, reason: "invalid_signature", detail: "signature does not recover to body.runtime" };
  }
  return {
    ok: true,
    decisionId: envelopeDecisionId ?? bodyDecisionId,
    decisionHash: decisionHash.toLowerCase() as Hex,
    runtime: runtime.toLowerCase() as Address,
    body,
  };
}

export type HcsFollowTopicKind = "market" | "decisions";

export type HcsTopicReport = {
  kind: HcsFollowTopicKind;
  topicId: string;
  messages: number;
  cursor: string;
  advanced: boolean;
};

export type HcsFollowResult = {
  /** True only for a non-empty market page or at least one verified decision. */
  activity: boolean;
  marketEvents: number;
  decisionsVerified: number;
  decisionsRejected: number;
  decisionsIgnored: number;
  topics: HcsTopicReport[];
};

export type HcsFollowerOptions = {
  mirrorUrl: string;
  marketTopicId?: string | null;
  decisionsTopicId?: string | null;
  state: AgentState;
  logger?: Logger;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  limit?: number;
  verify?: VerifyDecisionSignature;
  /** Required to promote a signature-valid decision to registry-bound evidence. */
  binding?: (body:Record<string,unknown>)=>Promise<boolean>;
  save?: (state: AgentState) => void;
};

/**
 * Polls the configured topics from their persisted cursors. A successful page
 * persists the advanced cursor immediately; a failed topic keeps its cursor and
 * does not stop the other topic from advancing.
 */
export class HcsFollower {
  private readonly options: HcsFollowerOptions;
  constructor(options: HcsFollowerOptions) {
    this.options = options;
  }

  async poll(): Promise<HcsFollowResult> {
    const state = this.options.state;
    state.hcsCursor ??= {};
    const result: HcsFollowResult = {
      activity: false,
      marketEvents: 0,
      decisionsVerified: 0,
      decisionsRejected: 0,
      decisionsIgnored: 0,
      topics: [],
    };
    const bindings: Array<{ kind: HcsFollowTopicKind; topicId: string }> = [];
    if (this.options.marketTopicId) bindings.push({ kind: "market", topicId: this.options.marketTopicId });
    if (this.options.decisionsTopicId) bindings.push({ kind: "decisions", topicId: this.options.decisionsTopicId });

    for (const binding of bindings) {
      const after = state.hcsCursor[binding.topicId] ?? "0";
      let page: HcsTopicPage;
      try {
        page = await pollTopic({
          mirrorUrl: this.options.mirrorUrl,
          topicId: binding.topicId,
          afterSequence: after,
          limit: this.options.limit,
          fetchImpl: this.options.fetchImpl,
          timeoutMs: this.options.timeoutMs,
        });
      } catch (error) {
        this.options.logger?.error("hcs.poll_failed", {
          topicId: binding.topicId,
          reason: error instanceof Error ? error.message : String(error),
        });
        continue;
      }

      if (binding.kind === "market") {
        const fresh = page.messages.filter((message) => BigInt(message.sequenceNumber) > BigInt(after));
        result.marketEvents += fresh.length;
        if (fresh.length > 0) result.activity = true;
      } else {
        for (const message of page.messages) {
          if (BigInt(message.sequenceNumber) <= BigInt(after)) continue;
          if (message.payload.type !== "decision.recorded") {
            result.decisionsIgnored++;
            continue;
          }
          const verified = await verifyDecisionMessage(message.payload, this.options.verify);
          if(verified.ok && (!this.options.binding || !await this.options.binding(verified.body).catch(()=>false))){result.decisionsRejected++;continue;}
          if (verified.ok) {
            result.decisionsVerified++;
            result.activity = true;
          } else {
            result.decisionsRejected++;
            this.options.logger?.warn("hcs.decision_rejected", {
              topicId: binding.topicId,
              sequenceNumber: message.sequenceNumber,
              reason: verified.reason,
              detail: verified.detail,
            });
          }
        }
      }

      const advanced = page.nextCursor !== after;
      state.hcsCursor[binding.topicId] = page.nextCursor;
      result.topics.push({
        kind: binding.kind,
        topicId: binding.topicId,
        messages: page.messages.length,
        cursor: page.nextCursor,
        advanced,
      });
      if (advanced) this.options.save?.(state);
    }
    return result;
  }
}

function decodePayload(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "string" || value.length === 0) return null;
  let text: string;
  try {
    text = Buffer.from(value, "base64").toString("utf8").trim();
  } catch {
    return null;
  }
  if (text.length === 0) return null;
  try {
    return asRecord(JSON.parse(text));
  } catch {
    return null;
  }
}

function parseBody(value: unknown): Record<string, unknown> | null {
  const direct = asRecord(value);
  if (direct) return direct;
  if (typeof value === "string") {
    try {
      return asRecord(JSON.parse(value));
    } catch {
      return null;
    }
  }
  return null;
}

function sequenceNumber(value: unknown): string | null {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return String(value);
  if (typeof value === "string" && /^\d+$/.test(value)) return value;
  return null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
