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
export function hcsMessageView(
  row: HcsMessageRow,
  knownDecisionHashes?: ReadonlySet<string>,
): HcsMessageView {
  const payload = row.payload;
  return {
    id: `${row.topicId}:${row.sequenceNumber}`,
    topic: row.topicKind === "decisions" ? "decisions" : "market",
    sequence: Number(row.sequenceNumber),
    consensusTimestamp: row.consensusTimestamp,
    kind: row.messageType ?? "unknown",
    ...(typeof payload.requestId === "string" ? { requestId: payload.requestId } : {}),
    ...(typeof payload.agentId === "string" ? { agentId: payload.agentId } : {}),
    ...(typeof payload.txHash === "string" ? { txHash: payload.txHash } : {}),
    payload,
    // The topic has no submit key, so anyone can post an envelope that looks
    // signed. Only a decision hash the API itself verified and stored counts.
    verified:
      typeof payload.decisionHash === "string" &&
      (knownDecisionHashes?.has(payload.decisionHash.toLowerCase()) ?? false),
  };
}