import type { Address } from "./types.ts";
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

export async function syncFromChain(
  ctx: ServiceContext,
  options: { limit?: number } = {},
): Promise<SyncResult> {
  const limit = options.limit ?? 200;
  if (!ctx.chain.available) return { ...EMPTY, skipped: true };
  const counts = await ctx.chain.counts();
  if (!counts) return { ...EMPTY, skipped: true };

  const result: SyncResult = { ...EMPTY, skipped: false };

  const agentIds = Array.from({ length: Math.min(counts.agents, limit) }, (_, i) => String(i + 1));
  for (const agentId of agentIds) {
    const raw = await ctx.chain.getAgent(agentId);
    if (!raw) continue;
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
    // Convergence, not just first fill: a status change or a rotated runtime on
    // chain must reach the row. A retired agent left as ACTIVE in the database
    // would still pass the offer preflight.
    if (
      existing &&
      existing.status === next.status &&
      existing.operator === next.operator &&
      existing.runtime === next.runtime &&
      existing.vault === next.vault &&
      existing.metadataURI === next.metadataURI &&
      existing.metadataHash === next.metadataHash &&
      existing.policyHash === next.policyHash &&
      existing.registeredAt === next.registeredAt
    ) {
      continue;
    }
    await ctx.store.upsertAgent(next);
    result.agents += 1;
  }

  const requestIds = Array.from({ length: Math.min(counts.requests, limit) }, (_, i) => String(i + 1));
  for (const requestId of requestIds) {
    const existingRequest = await ctx.store.getRequest(requestId);
    const rawRequest = await ctx.chain.getRequest(requestId);
    if (!rawRequest) continue;
    const request = await requestFromChain(ctx, requestId, rawRequest);
    if (
      !existingRequest ||
      existingRequest.status !== request.status ||
      existingRequest.loanId !== request.loanId ||
      existingRequest.expiresAt !== request.expiresAt
    ) {
      await ctx.store.upsertRequest(request);
      result.requests += 1;
    }

    // Offers hang off a request; hydrate the ones this database has never seen.
    const offerIds = await ctx.chain.getRequestOfferIds(requestId).catch(() => []);
    for (const offerId of offerIds.slice(0, limit)) {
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
  }

  const loanIds = Array.from({ length: Math.min(counts.loans, limit) }, (_, i) => String(i + 1));
  for (const loanId of loanIds) {
    const raw = await ctx.chain.getLoan(loanId);
    if (!raw) continue;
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
      continue;
    }
    await ctx.store.upsertLoan(next);
    result.loans += 1;
  }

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

  const runOnce = async (): Promise<SyncResult> => {
    if (running || stopped) return { ...EMPTY, skipped: true };
    running = true;
    try {
      const result = await syncFromChain(ctx, { limit: options.limit });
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