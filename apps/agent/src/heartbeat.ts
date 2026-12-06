import { requestJson, type FetchLike } from "./market.ts";
import type { Signer } from "./signer.ts";
import type { Logger } from "./log.ts";

/** Seconds between beats. The console shows Online for 180 s after a beat. */
export const HEARTBEAT_INTERVAL_SECONDS = 60;

/**
 * The exact EIP-191 text the API verifies (see /agent-skill.md, "Liveness").
 * Kept here so the runtime does not import API code.
 */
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
    `runtime: ${input.runtime.toLowerCase()}`,
    `observedAt: ${input.observedAt}`,
  ].join("\n");
}

export type HeartbeatOptions = {
  apiUrl: string;
  agentId: string;
  chainId: number;
  runtime: string;
  signer: Pick<Signer, "signMessage">;
  logger?: Pick<Logger, "debug" | "warn">;
  intervalSeconds?: number;
  timeoutMs?: number;
  /** Wall-clock seconds. The API checks observedAt against its own clock. */
  now?: () => number;
  fetchImpl?: FetchLike;
};

/**
 * Signs and POSTs `/api/agents/:id/heartbeat`. Liveness is best effort: a
 * failed beat is logged and never stops the decision loop.
 */
export class Heartbeat {
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly now: () => number;

  constructor(private readonly options: HeartbeatOptions) {
    this.now = options.now ?? (() => Math.floor(Date.now() / 1000));
  }

  async beat(): Promise<boolean> {
    const { apiUrl, agentId, chainId, runtime, signer } = this.options;
    const observedAt = this.now();
    try {
      const signature = await signer.signMessage(heartbeatMessage({ agentId, chainId, runtime, observedAt }));
      const url = `${apiUrl.replace(/\/$/, "")}/api/agents/${encodeURIComponent(agentId)}/heartbeat`;
      await requestJson(
        url,
        { method: "POST", body: JSON.stringify({ observedAt, signature }) },
        { timeoutMs: this.options.timeoutMs ?? 8_000, fetchImpl: this.options.fetchImpl },
      );
      this.options.logger?.debug("heartbeat.sent", { agentId, observedAt });
      return true;
    } catch (error) {
      this.options.logger?.warn("heartbeat.failed", {
        agentId,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  /** Beats now, then every interval until stop() or the signal aborts. */
  start(signal?: AbortSignal): void {
    if (this.timer) return;
    void this.beat();
    const every = Math.max(1, this.options.intervalSeconds ?? HEARTBEAT_INTERVAL_SECONDS) * 1000;
    this.timer = setInterval(() => void this.beat(), every);
    signal?.addEventListener("abort", () => this.stop(), { once: true });
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
