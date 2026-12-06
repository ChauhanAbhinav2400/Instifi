import type { ApiConfig } from "../config.ts";
import {
  outboxDiagnostics,
  reconcileRelay,
  runRelayPass,
  type OutboxTransport,
} from "../db/outbox.ts";
import type { Store } from "../db/store.ts";
import type { ApiStore } from "../store.ts";
import type { ChainReads } from "../chain.ts";
import { mirrorMessagePage } from "../db/hcs-mirror.ts";
import { hydrateDecisionMessages } from "./decisions.ts";
import { configuredTopics } from "./envelope.ts";
import { createHederaTransport, fetchTopicMessages } from "./hedera.ts";

export type WorkerState = "idle" | "running" | "error" | "not_configured";

export interface HcsWorkerStatus {
  enabled: boolean;
  relay: WorkerState;
  ingest: WorkerState;
  lastRelayAt: number | null;
  lastIngestAt: number | null;
  lastPublishedAt: number | null;
  lastSequence: string | null;
  lastError: string | null;
  pending: number;
}

export interface HcsWorkers {
  status(): HcsWorkerStatus;
  stop(): Promise<void>;
}

export interface HcsWorkerOptions {
  store: Store;
  config: ApiConfig;
  /** Product store that receives hydrated decisions and missing agent rows. */
  apiStore?: ApiStore;
  /** Chain reads used to fill an agent row the database has not seen yet. */
  chain?: ChainReads;
  env?: NodeJS.ProcessEnv;
  intervalMs?: number;
  now?: () => number;
  /** Test seam: replaces the Hedera transport. */
  transport?: OutboxTransport | null;
}

export function relayTransport(
  env: NodeJS.ProcessEnv,
): OutboxTransport | null {
  const accountId = env.HCS_OPERATOR_ACCOUNT_ID?.trim();
  const key = env.HCS_OPERATOR_PRIVATE_KEY?.trim();
  if (!accountId || !key) return null;
  return createHederaTransport({
    operatorAccountId: accountId,
    operatorKey: key,
    relayKey: env.HCS_RELAY_SIGNER_PRIVATE_KEY?.trim() || undefined,
  });
}

/**
 * Keeps HCS in both directions: drains the outbox into the topics, then mirrors
 * each topic back into PostgreSQL. A single loop keeps relay and ingest in step
 * and makes one failure visible in both the log line and the health payload.
 */
export function startHcsWorkers(options: HcsWorkerOptions): HcsWorkers {
  const { store, config } = options;
  const env = options.env ?? process.env;
  const now = options.now ?? (() => Date.now());
  const topics = configuredTopics(config);
  const transport = options.transport === undefined ? relayTransport(env) : options.transport;
  const owner = `hcs-${process.pid}`;
  const intervalMs = options.intervalMs ?? 5_000;

  const status: HcsWorkerStatus = {
    enabled: topics.length > 0,
    relay: transport ? "idle" : "not_configured",
    ingest: topics.length > 0 ? "idle" : "not_configured",
    lastRelayAt: null,
    lastIngestAt: null,
    lastPublishedAt: null,
    lastSequence: null,
    lastError: null,
    pending: 0,
  };

  let running = false;
  let stopped = false;
  let inFlight: Promise<void> | null = null;

  const tick = async (): Promise<void> => {
    if (running || stopped) return;
    running = true;
    try {
      if (transport) {
        status.relay = "running";
        try {
          // SUBMITTED rows wait for consensus; reconciliation confirms them once
          // the receipt is available, without resubmitting.
          const reconciled = await reconcileRelay(store, { transport, limit: 20 }).catch(() => null);
          const result = await runRelayPass(store, { owner, transport, limit: 20 });
          status.lastRelayAt = now();
          if ((reconciled?.confirmed ?? 0) + result.confirmed + result.submitted > 0) {
            status.lastPublishedAt = status.lastRelayAt;
          }
          status.relay = "idle";
        } catch (error) {
          status.relay = "error";
          status.lastError = (error as Error).message.slice(0, 280);
        }
      }

      for (const topic of topics) {
        status.ingest = "running";
        try {
          const cursor = await store.getHcsCursor(config.chainId, topic.topicId);
          const messages = await fetchTopicMessages({
            mirrorUrl: env.HEDERA_MIRROR_URL ?? "https://testnet.mirrornode.hedera.com",
            chainId: config.chainId,
            topicId: topic.topicId,
            topicKind: topic.kind,
            afterSequence: cursor?.sequenceNumber,
          });
          const page = await mirrorMessagePage(store, {
            chainId: config.chainId,
            topicId: topic.topicId,
            topicKind: topic.kind,
            messages,
          });
          // Only a contiguous page is safe to hydrate; a gap leaves ordering
          // unknown and a later pass will revisit these sequences.
          if (options.apiStore && options.chain && !page.gap) {
            try {
              await hydrateDecisionMessages({
                apiStore: options.apiStore,
                chain: options.chain,
                messages,
                chainId: config.chainId,
                registry: config.contracts.LenderAgentRegistry ?? null,
                now: () => Math.floor(now() / 1000),
              });
            } catch (error) {
              // Hydration is best effort; mirroring already succeeded.
              status.lastError = `hcs_hydrate: ${(error as Error).message}`.slice(0, 280);
            }
          }
          status.lastIngestAt = now();
          const seen = BigInt(page.cursor);
          const previous = status.lastSequence === null ? -1n : BigInt(status.lastSequence);
          if (seen > previous) status.lastSequence = page.cursor;
          if (page.gap) {
            status.ingest = "error";
            status.lastError = page.error ?? `hcs gap on ${topic.topicId}`;
          } else {
            status.ingest = "idle";
          }
        } catch (error) {
          status.ingest = "error";
          status.lastError = (error as Error).message.slice(0, 280);
        }
      }

      try {
        status.pending = (await outboxDiagnostics(store)).ready;
      } catch {
        // Diagnostics are best effort; the next tick retries.
      }
    } finally {
      running = false;
    }
  };

  const timer = setInterval(() => {
    inFlight = tick();
  }, intervalMs);
  timer.unref?.();
  inFlight = tick();

  return {
    status: () => ({ ...status }),
    async stop(): Promise<void> {
      stopped = true;
      clearInterval(timer);
      await inFlight?.catch(() => undefined);
    },
  };
}