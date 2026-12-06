import type { HcsMessageRow } from "../db/store.ts";

export interface HcsMessageView {
  id: string;
  topic: "market" | "decisions";
  sequence: number;
  consensusTimestamp: string;
  kind: string;
  requestId?: string;
  agentId?: string;
  txHash?: string;
  payload: Record<string, unknown>;
  verified: boolean;
}

/**
 * API shape for one mirrored HCS message. The console renders these directly,
 * and an agent following the topic through the API gets the same object.
 */
/**
 * Collapse relay duplicates. HCS has no uniqueness, so the same chain event can
 * be published by more than one deployment relaying the same topic. Market
 * messages dedupe on (txHash, logIndex); every other message keeps its sequence
 * identity.
 */
export function dedupeHcsMessages(rows: HcsMessageRow[]): HcsMessageRow[] {
  const seen = new Set<string>();
  const unique: HcsMessageRow[] = [];
  for (const row of rows) {
    const payload = row.payload;
    const txHash = typeof payload.txHash === "string" ? payload.txHash.toLowerCase() : null;
    const logIndex = payload.logIndex;
    const marketKey =
      row.topicKind === "market" && txHash !== null && (typeof logIndex === "number" || typeof logIndex === "string")
        ? `market:${txHash}:${String(logIndex)}`
        : null;
    const key = marketKey ?? `${row.chainId}:${row.topicId}:${row.sequenceNumber}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(row);
  }
  return unique;
}

export function hcsMessageView(
  row: HcsMessageRow,
  knownDecisionHashes?: ReadonlySet<string>,
): HcsMessageView {
  const payload = row.payload;
  // Full decision messages keep the routing fields inside the signed body; the
  // compact fallback hoists them to the top level. Read both.
  const body =
    payload.body !== null && typeof payload.body === "object" && !Array.isArray(payload.body)
      ? (payload.body as Record<string, unknown>)
      : null;
  const field = (name: string): string | undefined => {
    const value = payload[name];
    if (typeof value === "string") return value;
    const nested = body?.[name];
    return typeof nested === "string" ? nested : undefined;
  };
  const requestId = field("requestId");
  const agentId = field("agentId");
  const txHash = field("txHash");
  return {
    id: `${row.topicId}:${row.sequenceNumber}`,
    topic: row.topicKind === "decisions" ? "decisions" : "market",
    sequence: Number(row.sequenceNumber),
    consensusTimestamp: row.consensusTimestamp,
    kind: row.messageType ?? "unknown",
    ...(requestId !== undefined ? { requestId } : {}),
    ...(agentId !== undefined ? { agentId } : {}),
    ...(txHash !== undefined ? { txHash } : {}),
    payload,
    // The topic has no submit key, so anyone can post an envelope that looks
    // signed. Only a decision hash the API itself verified and stored counts.
    verified:
      typeof payload.decisionHash === "string" &&
      (knownDecisionHashes?.has(payload.decisionHash.toLowerCase()) ?? false),
  };
}