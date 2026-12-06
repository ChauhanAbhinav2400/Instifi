import type { Address, Hex } from "./types.ts";
import { decodeContractLogs, projectionKinds } from "./indexer/worker.ts";
import { AppError } from "./errors.ts";
import {
  agentStatus,
  loanFromChain,
  offerFromChain,
  requestFromChain,
  type ServiceContext,
} from "./service.ts";
import type { AgentRecord } from "./types.ts";

/**
 * State sync from the deployment into the platform store.
 *
 * The product tables (`agents`, `requests`, `offers`, `loans`) are projections.
 * A fresh database, or one written by a different machine, has none of them even
 * though the contracts do, so every list looked empty and decision/market paths
 * rejected agents the chain already knows. The counters on the registry, the
 * marketplace and the loan contract are the authoritative index: read 1..count
 * and upsert whatever is missing. Idempotent, so it can run on every tick.
 *
 * Platform state is deliberately not synced: onboarding invites, signed
 * decisions, faucet cooldowns and audit rows belong to one database. HCS is the
 * shared log for decisions.
 */

export interface SyncResult {
  skipped: boolean;
  agents: number;
  requests: number;
  offers: number;
  loans: number;
  error: string | null;
}

export interface SyncStatus {
  lastRunAt: number | null;
  lastError: string | null;
  hydrated: Omit<SyncResult, "skipped" | "error">;
}

export interface ChainSync {
  runOnce(): Promise<SyncResult>;
  stop(): void;
  status(): SyncStatus;
}

const EMPTY: SyncResult = {
  skipped: false,
  agents: 0,
  requests: 0,
  offers: 0,
  loans: 0,
  error: null,
};

function agentFromChain(ctx: ServiceContext, agentId: string, raw: Record<string, unknown>): AgentRecord {
  const index = Number(raw.status);
  const mapped = agentStatus(Number.isFinite(index) ? index : 0);
  return {
    agentId,
    chainId: ctx.config.chainId,
    operator: String(raw.operator) as Address,
    runtime: String(raw.runtime) as Address,
    vault: String(raw.vault) as Address,
    status: (mapped === "NONE" ? "PENDING" : mapped) as AgentRecord["status"],
    name: null,
    description: null,
    metadataURI: typeof raw.metadataURI === "string" ? raw.metadataURI : null,
    metadataHash: null,
    policyHash: null,
    registeredAt: Number(raw.registeredAt) || null,
    onboardingId: null,
    consentDeadline: null,
    registrationTxHash: null,
    lastDecision: null,
    accounting: null,
  };
}

const sameHex = (a: string | null | undefined, b: string | null | undefined): boolean =>
  (a ?? null)?.toLowerCase() === (b ?? null)?.toLowerCase();

/** Converge one registry agent into the store. Returns true when the row changed. */
export async function syncAgentFromChain(ctx: ServiceContext, agentId: string): Promise<boolean> {
  const raw = await ctx.chain.getAgent(agentId);
  if (!raw) return false;
  const existing = await ctx.store.getAgent(agentId);
  const hashes = await ctx.chain.metadataHashes(agentId).catch(() => null);
  const next = agentFromChain(ctx, agentId, raw);
  // The registry is the source of truth for the pinned hashes. A read that
  // cannot supply them must not overwrite the ones already stored with 0x0.
  next.metadataHash = hashes?.metadataHash ?? existing?.metadataHash ?? null;
  next.policyHash = hashes?.policyHash ?? existing?.policyHash ?? null;
  next.name = next.name ?? existing?.name ?? null;
  next.description = next.description ?? existing?.description ?? null;
  next.metadataURI = next.metadataURI ?? existing?.metadataURI ?? null;
  // The registry knows nothing about the onboarding that produced the agent;
  // an upsert must not wipe what /confirm recorded.
  next.onboardingId = existing?.onboardingId ?? null;
  next.consentDeadline = existing?.consentDeadline ?? null;
  next.registrationTxHash = existing?.registrationTxHash ?? null;
  next.lastDecision = existing?.lastDecision ?? null;
  next.accounting = existing?.accounting ?? null;
  // Convergence, not just first fill: a status change or a rotated runtime on
  // chain must reach the row. A retired agent left as ACTIVE in the database
  // would still pass the offer preflight. Addresses and hashes compare
  // case-insensitively: the chain returns checksummed addresses while the
  // Postgres store keeps them lowercased, which upserted every agent per tick.
  if (
    existing &&
    existing.status === next.status &&
    sameHex(existing.operator, next.operator) &&
    sameHex(existing.runtime, next.runtime) &&
    sameHex(existing.vault, next.vault) &&
    existing.metadataURI === next.metadataURI &&
    sameHex(existing.metadataHash, next.metadataHash) &&
    sameHex(existing.policyHash, next.policyHash) &&
    existing.registeredAt === next.registeredAt
  ) {
    return false;
  }
  await ctx.store.upsertAgent(next);
  return true;
}

/** Converge one request and the offers hanging off it. */
export async function syncRequestFromChain(
  ctx: ServiceContext,
  requestId: string,
  options: { limit?: number } = {},
): Promise<{ request: boolean; offers: number }> {
  const result = { request: false, offers: 0 };
  const existingRequest = await ctx.store.getRequest(requestId);
  const rawRequest = await ctx.chain.getRequest(requestId);
  if (!rawRequest) return result;
  const request = await requestFromChain(ctx, requestId, rawRequest);
  if (
    !existingRequest ||
    existingRequest.status !== request.status ||
    existingRequest.loanId !== request.loanId ||
    existingRequest.expiresAt !== request.expiresAt
  ) {
    await ctx.store.upsertRequest(request);
    result.request = true;
  }

  const offerIds = await ctx.chain.getRequestOfferIds(requestId).catch(() => []);
  for (const offerId of offerIds.slice(0, options.limit ?? 200)) {
    const raw = await ctx.chain.getOffer(offerId);
    if (!raw) continue;
    const next = await offerFromChain(ctx, request, offerId, raw);
    const existing = await ctx.store.getOffer(offerId);
    if (
      existing &&
      existing.status === next.status &&
      existing.expiresAt === next.expiresAt &&
      existing.aprBps === next.aprBps &&
      existing.collateral === next.collateral
    ) {
      continue;
    }
    await ctx.store.upsertOffer(next);
    result.offers += 1;
  }
  return result;
}

/** Converge one loan into the store. Returns true when the row changed. */
export async function syncLoanFromChain(ctx: ServiceContext, loanId: string): Promise<boolean> {
  const raw = await ctx.chain.getLoan(loanId);
  if (!raw) return false;
  const next = await loanFromChain(ctx, loanId, raw);
  const existing = await ctx.store.getLoan(loanId);
  if (
    existing &&
    existing.status === next.status &&
    existing.paid === next.paid &&
    existing.paidCount === next.paidCount &&
    existing.outstandingObligation === next.outstandingObligation &&
    existing.nextDue === next.nextDue
  ) {
    return false;
  }
  await ctx.store.upsertLoan(next);
  return true;
}

/** Where the rotating tail of each id family resumes on the next pass. */
export interface SyncCursors {
  agents: number;
  requests: number;
  loans: number;
}

/**
 * The ids one pass converges when there are more than `limit`: the newest half
 * of the window (where activity is) plus a rotating slice of the older ids, so
 * every id is revisited within a bounded number of passes. Ids are 1-based.
 */
export function syncWindow(
  count: number,
  limit: number,
  cursor = 1,
): { ids: string[]; next: number } {
  const total = Math.max(0, Math.floor(count));
  const size = Math.max(1, Math.floor(limit));
  if (total <= size) {
    return { ids: Array.from({ length: total }, (_, i) => String(i + 1)), next: 1 };
  }
  const newestSize = Math.ceil(size / 2);
  const olderEnd = total - newestSize;
  const tailSize = size - newestSize;
  const ids: string[] = [];
  let next = cursor >= 1 && cursor <= olderEnd ? cursor : 1;
  if (tailSize > 0) {
    const end = Math.min(next + tailSize - 1, olderEnd);
    for (let id = next; id <= end; id += 1) ids.push(String(id));
    next = end + 1 > olderEnd ? 1 : end + 1;
  }
  for (let id = olderEnd + 1; id <= total; id += 1) ids.push(String(id));
  return { ids, next };
}

export async function syncFromChain(
  ctx: ServiceContext,
  options: { limit?: number; cursors?: SyncCursors } = {},
): Promise<SyncResult> {
  const limit = options.limit ?? 200;
  if (!ctx.chain.available) return { ...EMPTY, skipped: true };
  const counts = await ctx.chain.counts();
  if (!counts) return { ...EMPTY, skipped: true };

  const result: SyncResult = { ...EMPTY, skipped: false };
  // Only the oldest `limit` ids used to be read, so once a deployment passed
  // that many agents/requests/loans the newest (the active ones) never synced.
  const cursors = options.cursors;
  const ids = (family: keyof SyncCursors, count: number) => {
    const window = syncWindow(count, limit, cursors?.[family] ?? 1);
    if (cursors) cursors[family] = window.next;
    return window.ids;
  };

  for (const agentId of ids("agents", counts.agents)) {
    if (await syncAgentFromChain(ctx, agentId)) result.agents += 1;
  }
  for (const requestId of ids("requests", counts.requests)) {
    const synced = await syncRequestFromChain(ctx, requestId, { limit });
    if (synced.request) result.requests += 1;
    result.offers += synced.offers;
  }
  for (const loanId of ids("loans", counts.loans)) {
    if (await syncLoanFromChain(ctx, loanId)) result.loans += 1;
  }
  return result;
}

export interface TransactionSyncResult {
  /** `pending` when the node has no receipt yet; the caller may retry. */
  status: "success" | "reverted" | "pending";
  agents: string[];
  requests: string[];
  loans: string[];
  /** Projection kinds the console should refetch (market, loans, agents). */
  kinds: string[];
}

/**
 * Converge exactly what one confirmed transaction touched.
 *
 * The background sync and the event indexer run on a 15 s cadence, so a
 * console that refetched right after its own receipt read the old row and the
 * loan card, offer list or request status lagged by up to a cycle. The
 * receipt's logs name the affected ids; re-reading those from the contracts
 * makes the very next GET current. The chain stays the source of truth: the
 * logs only choose what to re-read, nothing is trusted from the caller.
 */
export async function syncTransaction(cachedCtx: ServiceContext, txHash: Hex): Promise<TransactionSyncResult> {
  // The console calls this right after its own receipt, so every read must be
  // current. Through the 10 s read cache an accept re-read the offer as
  // RESERVED, resolved no accepted offer for the loan and failed the insert
  // (loans_offer_fkey), and the request stayed OPEN.
  const ctx: ServiceContext = cachedCtx.chain.uncached
    ? { ...cachedCtx, chain: cachedCtx.chain.uncached }
    : cachedCtx;
  const result: TransactionSyncResult = { status: "pending", agents: [], requests: [], loans: [], kinds: [] };
  if (!ctx.chain.available) return result;
  const receipt = await ctx.chain.transactionReceipt(txHash);
  if (!receipt) return result;
  result.status = receipt.status;
  if (receipt.status !== "success" || !receipt.logs?.length) return result;

  const events = decodeContractLogs({
    chainId: ctx.config.chainId,
    logs: receipt.logs,
    contracts: ctx.config.contracts as Record<string, Address | undefined>,
    blockTimes: new Map(),
  });
  const id = (value: unknown): string | null =>
    typeof value === "string" && /^[1-9][0-9]*$/.test(value) ? value : null;
  const agents = new Set<string>();
  const requests = new Set<string>();
  const loans = new Set<string>();
  for (const event of events) {
    const payload = event.payload;
    const agentId = id(payload.agentId);
    const requestId = id(payload.requestId);
    const loanId = id(payload.loanId);
    const offerId = id(payload.offerId);
    if (agentId) agents.add(agentId);
    if (requestId) requests.add(requestId);
    if (loanId) loans.add(loanId);
    // Offer-only events (status changes) name the offer, not its request.
    if (offerId && !requestId) {
      const offer = await ctx.store.getOffer(offerId);
      if (offer) requests.add(offer.requestId);
    }
  }
  // A loan event also moves its request (ACCEPTED, then terminal states).
  for (const loanId of loans) {
    const loan = await ctx.store.getLoan(loanId);
    if (loan) requests.add(loan.requestId);
  }

  for (const agentId of agents) await syncAgentFromChain(ctx, agentId);
  for (const requestId of requests) await syncRequestFromChain(ctx, requestId);
  for (const loanId of loans) await syncLoanFromChain(ctx, loanId);

  result.agents = [...agents];
  result.requests = [...requests];
  result.loans = [...loans];
  result.kinds = projectionKinds(events);
  if (result.kinds.length > 0) ctx.events.publish("projection", { kinds: result.kinds });
  return result;
}

export function startChainSync(
  ctx: ServiceContext,
  options: { intervalMs?: number; limit?: number; now?: () => number } = {},
): ChainSync {
  const now = options.now ?? (() => Date.now());
  const status: SyncStatus = {
    lastRunAt: null,
    lastError: null,
    hydrated: { agents: 0, requests: 0, offers: 0, loans: 0 },
  };
  let stopped = false;
  let running = false;
  const cursors: SyncCursors = { agents: 1, requests: 1, loans: 1 };

  const runOnce = async (): Promise<SyncResult> => {
    if (running || stopped) return { ...EMPTY, skipped: true };
    running = true;
    try {
      const result = await syncFromChain(ctx, { limit: options.limit, cursors });
      status.lastRunAt = now();
      status.lastError = result.error;
      if (!result.skipped) {
        status.hydrated.agents += result.agents;
        status.hydrated.requests += result.requests;
        status.hydrated.offers += result.offers;
        status.hydrated.loans += result.loans;
      }
      return result;
    } catch (error) {
      status.lastError =
        error instanceof AppError ? error.message : (error as Error).message.slice(0, 280);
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
    status: () => ({ ...status, hydrated: { ...status.hydrated } }),
  };
}