import { createPublicClient, defineChain, http, parseEventLogs, type Address, type Log } from "viem";
import { EVENT_ABIS } from "./abis.ts";
import {
  PROJECTED_EVENT_NAMES,
  seedIndexerCursor,
  toChainEventRow,
  type DecodedEvent,
  type ProjectedEventName,
} from "../db/projections.ts";
import { chainEventDedupeKey } from "../db/outbox.ts";
import type { Store } from "../db/store.ts";
import type { ServiceContext } from "../service.ts";
import { projectEvent } from "../db/projections.ts";

/**
 * Contract event indexer.
 *
 * The deployed events are leaner than the projection schemas: `RequestCreated`
 * carries the id and the terms hash, not the terms, and `LoanCreated` has no
 * schedule. Projecting rows from events alone would need a state read per event,
 * so the indexer does the two things events are authoritative for:
 *
 * 1. append an immutable `chain_events` row per log, and
 * 2. enqueue one `HCS_MARKET` outbox row per log, which the relay publishes to
 *    the market topic.
 *
 * Rows in `agents`, `requests`, `offers` and `loans` stay on the state sync,
 * which already converges them every minute. Re-processing is safe: events dedupe
 * by `(txHash, logIndex)` and the outbox by the same key.
 */

/**
 * Registry events carry every field their projection needs. The marketplace and
 * loan logs are leaner than the projection rows (an OfferSubmitted log has no
 * APR or collateral), so those rows still come from state sync; projecting them
 * here would either fail validation or write half a row.
 */
const PROJECTED_EVENTS = new Set([
  "AgentRegistered",
  "AgentStatusChanged",
  "RuntimeRotated",
  "HashesSet",
]);

export async function ingestEventBatch(
  store: Store,
  input: {
    chainId: number;
    events: DecodedEvent[];
    from: string;
    to: string;
    marketTopicId: string | null;
  },
): Promise<{ inserted: number; outboxInserted: number; cursor: string }> {
  return store.transaction(async (tx) => {
    let inserted = 0;
    let outboxInserted = 0;
    for (const event of input.events) {
      const fresh = await tx.insertChainEvent(toChainEventRow(event));
      if (fresh) inserted += 1;
      if (PROJECTED_EVENTS.has(event.eventName)) {
        // A failure aborts the batch so the cursor stays put and the error
        // reaches /api/health instead of being swallowed.
        await projectEvent(tx, event);
      }
      const queued = await tx.enqueueOutbox({
        chainId: input.chainId,
        kind: "HCS_MARKET",
        dedupeKey: chainEventDedupeKey(input.chainId, event.txHash, event.logIndex),
        topicId: input.marketTopicId,
        payload: {
          type: "market.event",
          chainId: input.chainId,
          eventName: event.eventName,
          txHash: event.txHash,
          logIndex: event.logIndex,
          blockNumber: event.blockNumber,
          blockTime: event.blockTime,
          payload: event.payload,
        },
      });
      if (queued.inserted) outboxInserted += 1;
    }
    await tx.advanceCursor({
      chainId: input.chainId,
      stream: "logs",
      blockNumber: input.to,
      blockHash: null,
      finalizedBlock: input.to,
      status: "OK",
      lastError: null,
    });
    return { inserted, outboxInserted, cursor: input.to };
  });
}

const PROJECTION_KINDS: Record<string, string[]> = {
  RequestCreated: ["market"],
  RequestStatusChanged: ["market"],
  OfferSubmitted: ["market"],
  OfferReplaced: ["market"],
  OfferStatusChanged: ["market"],
  OfferAccepted: ["market", "loans"],
  LoanCreated: ["loans", "market"],
  LoanStatusChanged: ["loans"],
  InstallmentPaid: ["loans"],
  LoanLiquidated: ["loans", "market"],
  AgentRegistered: ["agents"],
  AgentStatusChanged: ["agents"],
  RuntimeRotated: ["agents"],
  AgentProfileUpdated: ["agents"],
  HashesSet: ["agents"],
};

export function projectionKinds(events: DecodedEvent[]): string[] {
  const kinds = new Set<string>();
  for (const event of events) {
    for (const kind of PROJECTION_KINDS[event.eventName] ?? []) kinds.add(kind);
  }
  return [...kinds];
}

export interface IndexResult {
  skipped: boolean;
  from: string | null;
  to: string | null;
  events: number;
  cursor: string | null;
  error: string | null;
}

export interface EventIndexerStatus {
  lastRunAt: number | null;
  lastError: string | null;
  cursor: string | null;
  events: number;
}

export interface EventIndexer {
  runOnce(): Promise<IndexResult>;
  stop(): void;
  status(): EventIndexerStatus;
}

const EMPTY: IndexResult = {
  skipped: false,
  from: null,
  to: null,
  events: 0,
  cursor: null,
  error: null,
};

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const HASH_RE = /^0x[0-9a-fA-F]{64}$/;

function normalizeScalar(value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "string") {
    const trimmed = value.trim();
    return ADDRESS_RE.test(trimmed) || HASH_RE.test(trimmed) ? trimmed.toLowerCase() : value;
  }
  if (Array.isArray(value)) return value.map(normalizeScalar);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, normalizeScalar(item)]),
    );
  }
  return value;
}

export function normalizePayload(args: Record<string, unknown>): Record<string, unknown> {
  return normalizeScalar(args) as Record<string, unknown>;
}

export function decodeContractLogs(input: {
  chainId: number;
  logs: readonly Log[];
  contracts: Record<string, Address | undefined>;
  blockTimes: ReadonlyMap<string, number>;
}): DecodedEvent[] {
  const events: DecodedEvent[] = [];
  for (const [contract, abi] of Object.entries(EVENT_ABIS)) {
    const address = input.contracts[contract];
    if (!address) continue;
    const scoped = input.logs.filter((log) => log.address?.toLowerCase() === address.toLowerCase());
    if (scoped.length === 0) continue;
    // The ABIs are generated `as const`; viem's overloads cannot infer them from
    // a runtime record, so the result is typed narrowly here.
    const parsed = parseEventLogs({
      abi: abi as never,
      logs: scoped as never,
      strict: false,
    }) as Array<{
      eventName: string;
      args?: Record<string, unknown>;
      transactionHash?: string;
      blockNumber?: bigint;
      blockHash?: string;
      logIndex?: number;
      address?: string;
      topics?: readonly string[];
    }>;
    for (const event of parsed) {
      const name = event.eventName as ProjectedEventName;
      if (!PROJECTED_EVENT_NAMES.includes(name)) continue;
      const blockNumber = String(event.blockNumber ?? 0n);
      events.push({
        chainId: input.chainId,
        txHash: String(event.transactionHash).toLowerCase(),
        logIndex: Number(event.logIndex),
        blockNumber,
        blockHash: String(event.blockHash ?? `0x${"0".repeat(64)}`).toLowerCase(),
        blockTime: input.blockTimes.get(blockNumber) ?? 0,
        contractAddress: String(event.address).toLowerCase(),
        eventName: name,
        topic0: String(event.topics?.[0] ?? "").toLowerCase(),
        payload: normalizePayload((event.args ?? {}) as Record<string, unknown>),
      });
    }
  }
  return events.sort((left, right) => {
    const block = BigInt(left.blockNumber) - BigInt(right.blockNumber);
    return block === 0n ? left.logIndex - right.logIndex : block > 0n ? 1 : -1;
  });
}

export function nextRange(cursor: string, head: number, batchSize: number): { from: number; to: number } | null {
  const from = Number(cursor) + 1;
  if (!Number.isFinite(head) || head < from) return null;
  return { from, to: Math.min(head, from + Math.max(1, batchSize) - 1) };
}

export function startEventIndexer(
  ctx: ServiceContext,
  options: { intervalMs?: number; batchSize?: number; now?: () => number } = {},
): EventIndexer {
  const store = ctx.dataStore;
  const now = options.now ?? (() => Date.now());
  const status: EventIndexerStatus = { lastRunAt: null, lastError: null, cursor: null, events: 0 };
  let stopped = false;
  let running = false;
  let cooldownUntil = 0;

  const client =
    store && ctx.config.rpcUrl
      ? createPublicClient({
          chain: defineChain({
            id: ctx.config.chainId,
            name: "Hedera",
            nativeCurrency: { name: "HBAR", symbol: "HBAR", decimals: 18 },
            rpcUrls: { default: { http: [ctx.config.rpcUrl] } },
          }),
          transport: http(ctx.config.rpcUrl, { timeout: 10_000, retryCount: 0 }),
        })
      : null;

  const runOnce = async (): Promise<IndexResult> => {
    if (running || stopped) return { ...EMPTY, skipped: true };
    // Back off after the RPC says 429 instead of walking into it every tick.
    if (Date.now() < cooldownUntil) return { ...EMPTY, skipped: true };
    running = true;
    try {
      if (!store || !client || !ctx.config.deploymentBlock) {
        return { ...EMPTY, skipped: true };
      }
      let cursor = await store.getCursor(ctx.config.chainId, "logs");
      if (!cursor) {
        await seedIndexerCursor(store, {
          chainId: ctx.config.chainId,
          deploymentBlock: ctx.config.deploymentBlock,
        });
        cursor = await store.getCursor(ctx.config.chainId, "logs");
      }
      if (!cursor) throw new Error("indexer cursor missing after seed");

      const head = Number(await client.getBlockNumber());
      const range = nextRange(cursor.blockNumber, head, options.batchSize ?? 400);
      if (!range) {
        status.lastRunAt = now();
        status.cursor = cursor.blockNumber;
        return { ...EMPTY, skipped: false, cursor: cursor.blockNumber };
      }

      const addresses = Object.values(ctx.config.contracts).filter(
        (address): address is Address => typeof address === "string" && ADDRESS_RE.test(address),
      );
      const logs =
        addresses.length === 0
          ? []
          : await client.getLogs({
              fromBlock: BigInt(range.from),
              toBlock: BigInt(range.to),
              address: addresses,
            });

      const blockNumbers = [...new Set(logs.map((log) => String(log.blockNumber)))];
      const blockTimes = new Map<string, number>();
      for (const blockNumber of blockNumbers) {
        const block = await client.getBlock({ blockNumber: BigInt(blockNumber) });
        blockTimes.set(blockNumber, Number(block.timestamp));
      }

      const events = decodeContractLogs({
        chainId: ctx.config.chainId,
        logs,
        contracts: ctx.config.contracts as Record<string, Address | undefined>,
        blockTimes,
      });

      const batch = await ingestEventBatch(store, {
        chainId: ctx.config.chainId,
        events,
        from: String(range.from),
        to: String(range.to),
        marketTopicId: ctx.config.topics?.market ?? null,
      });

      // Push the change to every open console instead of waiting for its poll.
      const kinds = projectionKinds(events);
      if (kinds.length > 0) ctx.events.publish("projection", { kinds });

      status.lastRunAt = now();
      status.lastError = null;
      status.cursor = batch.cursor;
      status.events += events.length;
      return {
        skipped: false,
        from: String(range.from),
        to: batch.cursor,
        events: events.length,
        cursor: batch.cursor,
        error: null,
      };
    } catch (error) {
      status.lastRunAt = now();
      status.lastError = (error as Error).message.slice(0, 280);
      if (/429|too many requests|rate limit/i.test(status.lastError)) {
        cooldownUntil = Date.now() + 120_000;
      }
      return { ...EMPTY, error: status.lastError };
    } finally {
      running = false;
    }
  };

  const timer = setInterval(() => {
    void runOnce();
  }, options.intervalMs ?? 15_000);
  timer.unref?.();
  void runOnce();

  return {
    runOnce,
    stop() {
      stopped = true;
      clearInterval(timer);
    },
    status: () => ({ ...status }),
  };
}
