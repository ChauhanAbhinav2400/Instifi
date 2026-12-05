/**
 * Runtime liveness, kept off-chain.
 *
 * ACTIVE/PAUSED/RETIRED is the operator's permission and changes rarely on
 * chain. "Online" means the process answered within the last few minutes; it
 * changes fast and must not cost gas or write an event per beat.
 */
export const ONLINE_WINDOW_SECONDS = 180;
export const HEARTBEAT_MIN_INTERVAL_SECONDS = 30;

export function heartbeatMessage(input: {
  agentId: string;
  chainId: number;
  runtime: string;
  observedAt: number;
}): string {
  return [
    "instifi.heartbeat.v1",
    `agentId: ${input.agentId}`,
    `chainId: ${input.chainId}`,
    // Addresses are lowercased in the database; sign the canonical form so a
    // checksummed client address and the stored row hash the same bytes.
    `runtime: ${input.runtime.toLowerCase()}`,
    `observedAt: ${input.observedAt}`,
  ].join("\n");
}

export function isOnline(lastSeenAt: number | null | undefined, now: number): boolean {
  return typeof lastSeenAt === "number" && now >= lastSeenAt && now - lastSeenAt <= ONLINE_WINDOW_SECONDS;
}
