import { terms as financeTerms } from "../../../packages/protocol/src/index.ts";
import { AppError } from "./errors.ts";
import { isOnline } from "./agent-heartbeat.ts";
import type { Faucet } from "./faucet.ts";
import type { Store } from "./db/index.ts";
import type { HcsWorkers } from "./hcs/worker.ts";
import type { ChainSync } from "./sync.ts";
import type { EventIndexer } from "./indexer/worker.ts";
import type { ApiConfig } from "./config.ts";
import type { ChainReads, OracleReading } from "./chain.ts";
import type { IdempotencyStore } from "./idempotency.ts";
import type { SseHub } from "./events.ts";
import type { ApiStore } from "./store.ts";
import type {
  AgentRecord,
  DecisionRecord,
  LoanRecord,
  OfferRecord,
  OnboardingRecord,
  RequestRecord,
  VaultAccounting,
} from "./types.ts";
import type {
  AgentSummary,
  InstallmentStatus,
  InstallmentView,
  LoanView,
  OfferView,
  OracleView,
  RequestTerms,
} from "./schemas.ts";

export interface ServiceContext {
  config: ApiConfig;
  store: ApiStore;
  chain: ChainReads;
  faucet: Faucet;
  /** Null when no DATABASE_URL is configured; HCS and projections stay off. */
  dataStore: Store | null;
  hcs: HcsWorkers | null;
  /** Hydrates projection tables from the deployment when a database is empty. */
  chainSync: ChainSync | null;
  /** Projects contract logs from the deployment block. */
  eventIndexer: EventIndexer | null;
  events: SseHub;
  idempotency: IdempotencyStore;
  now: () => number;
  isTest: boolean;
}

const BPS = 10_000n;
const PRICE_SCALE = 10n ** 18n;

const zeroHash = (): `0x${string}` => "0x".padEnd(66, "0") as `0x${string}`;
const zeroAddress = (): `0x${string}` => "0x".padEnd(42, "0") as `0x${string}`;

export const bpsOf = (value: bigint): number => Number(value);

export const toBig = (value: string | bigint | number): bigint => BigInt(value);

export const money = (value: bigint): string => value.toString();

/** `terms()` from `@instifi/protocol`, normalised for API responses. */
export function quoteTerms(principal: string, aprBps: number, months: number) {
  const result = financeTerms(toBig(principal), toBig(aprBps), toBig(months));
  return {
    installment: result.emi.toString(),
    finalInstallment: result.finalAmount.toString(),
    totalRepayment: result.total.toString(),
  };
}

export const collateralValue = (collateral: string, price: string): string =>
  ((toBig(collateral) * toBig(price)) / PRICE_SCALE).toString();

export const ltvBps = (total: string, value: string): number =>
  toBig(value) === 0n ? 10_000 : Number((toBig(total) * BPS) / toBig(value));

/** Fail-closed product reads: memory storage is only usable under `NODE_ENV=test`. */
export function requireProductStore(ctx: ServiceContext): void {
  if (!ctx.store.durable && !ctx.isTest) {
    throw new AppError(
      "not_configured",
      "PostgreSQL is not configured. Product reads are disabled outside the test profile.",
      { capability: "postgres" },
    );
  }
}

export function requireChain(ctx: ServiceContext): void {
  if (!ctx.chain.available) {
    throw new AppError("not_configured", "Chain RPC is not configured for this deployment.", {
      capability: "rpc",
    });
  }
}

/* ------------------------------------------------------------------ */
/* Oracle                                                              */
/* ------------------------------------------------------------------ */

export function oracleView(ctx: ServiceContext, reading: OracleReading): OracleView {
  const now = ctx.now();
  const ageSeconds =
    reading.updatedAt === null ? null : Math.max(0, now - reading.updatedAt);
  return {
    kind: ctx.config.oracle.kind,
    source: ctx.config.oracle.source,
    price: reading.price,
    updatedAt: reading.updatedAt,
    ageSeconds,
    maxAgeSeconds: reading.maxAgeSeconds,
    fresh: reading.fresh,
    evaluatedAtBlock: reading.blockNumber,
  };
}

export async function readOracle(ctx: ServiceContext): Promise<OracleView> {
  return oracleView(ctx, await ctx.chain.oracle());
}

export async function requireFreshOracle(ctx: ServiceContext): Promise<OracleView> {
  const view = await readOracle(ctx);
  if (!view.fresh || view.price === null) {
    throw new AppError("oracle_stale", "The price oracle is stale or unavailable.", {
      source: view.source,
      ageSeconds: view.ageSeconds,
      maxAgeSeconds: view.maxAgeSeconds,
    });
  }
  return view;
}

/* ------------------------------------------------------------------ */
/* Vault accounting                                                    */
/* ------------------------------------------------------------------ */

export function emptyAccounting(vault: string, asOfBlock: string): VaultAccounting {
  return {
    availableLiquidity: "0",
    totalReserved: "0",
    totalDisbursed: "0",
    principalRepaid: "0",
    interestReceived: "0",
    asOfBlock,
  };
}

export async function readAccounting(
  ctx: ServiceContext,
  vault: string,
  fallback?: VaultAccounting | null,
): Promise<VaultAccounting> {
  if (ctx.chain.available) {
    const accounting = await ctx.chain.vaultAccounting(vault as `0x${string}`).catch(() => null);
    if (accounting) {
      return {
        availableLiquidity: accounting.available,
        totalReserved: accounting.reserved,
        totalDisbursed: accounting.disbursed,
        principalRepaid: accounting.principalRepaid,
        interestReceived: accounting.interestReceived,
        asOfBlock: await ctx.chain.blockNumber(),
      };
    }
  }
  return fallback ?? emptyAccounting(vault, "0");
}

/* ------------------------------------------------------------------ */
/* Agents                                                              */
/* ------------------------------------------------------------------ */

export function identityOf(ctx: ServiceContext) {
  if (!ctx.config.ensEnabled) {
    return {
      configured: false,
      status: "NOT_CONFIGURED" as const,
      reason: "ENS is not configured on this deployment.",
    };
  }
  return {
    configured: true,
    status: "UNVERIFIED" as const,
    reason: "ENS resolution is enabled but no verified name is indexed.",
  };
}

export async function agentSummaryOf(
  ctx: ServiceContext,
  record: AgentRecord,
  options: { live?: boolean } = {},
): Promise<AgentSummary> {
  const identity = identityOf(ctx);
  // The registry is the source of truth for status. A row written before a
  // registration fix, or by an older deploy, must not keep reporting PENDING.
  // A summary that only feeds a count may skip this read entirely.
  const live = options.live ?? true;
  const onchain = live && ctx.chain.available
    ? await ctx.chain.getAgent(record.agentId).catch(() => null)
    : null;
  const onchainStatus =
    onchain && typeof onchain.status === "number" ? agentStatus(onchain.status) : null;
  const status =
    onchainStatus === "ACTIVE" || onchainStatus === "PAUSED" || onchainStatus === "RETIRED"
      ? (onchainStatus as AgentRecord["status"])
      : record.status;
  return {
    agentId: record.agentId,
    operator: record.operator,
    runtime: record.runtime,
    vault: record.vault,
    status,
    name: record.name,
    description: record.description,
    metadataURI: record.metadataURI,
    metadataHash: record.metadataHash,
    policyHash: record.policyHash,
    registeredAt: record.registeredAt,
    lastSeenAt: record.lastSeenAt ?? null,
    online: isOnline(record.lastSeenAt, ctx.now()),
    lastDecision: record.lastDecision,
    identity,
    identityConfigured: identity.configured,
    identityStatus: identity.status,
    vaultAccounting: {
      vault: record.vault,
      ...(live ? await readAccounting(ctx, record.vault, record.accounting) : record.accounting ?? emptyAccounting(record.vault, "0")),
    },
  };
}

export async function agentSummaries(
  ctx: ServiceContext,
  filter: { status?: string; operator?: string; live?: boolean } = {},
): Promise<AgentSummary[]> {
  requireProductStore(ctx);
  const records = await ctx.store.listAgents();
  const out: AgentSummary[] = [];
  for (const record of records) {
    if (filter.operator && record.operator.toLowerCase() !== filter.operator.toLowerCase()) continue;
    if (filter.status && record.status !== filter.status) continue;
    out.push(await agentSummaryOf(ctx, record, { live: filter.live }));
  }
  return out;
}

export async function getAgentSummary(
  ctx: ServiceContext,
  agentId: string,
): Promise<AgentSummary> {
  requireProductStore(ctx);
  const record = await ctx.store.getAgent(agentId);
  if (!record) throw new AppError("agent_not_found", `Agent ${agentId} was not found.`, { agentId });
  return agentSummaryOf(ctx, record);
}

export async function findAgentRecord(
  ctx: ServiceContext,
  agentId: string,
): Promise<AgentRecord> {
  const record = await ctx.store.getAgent(agentId);
  if (!record) throw new AppError("agent_not_found", `Agent ${agentId} was not found.`, { agentId });
  return record;
}

/* ------------------------------------------------------------------ */
/* Requests                                                            */
/* ------------------------------------------------------------------ */

export function requestTermsOf(ctx: ServiceContext, record: RequestRecord): RequestTerms {
  return {
    requestId: record.requestId,
    chainId: record.chainId,
    marketplace: record.marketplace,
    borrower: record.borrower,
    principal: record.principal,
    loanToken: record.loanToken,
    collateralToken: record.collateralToken,
    durationMonths: record.durationMonths,
    maxAprBps: record.maxAprBps,
    maxInstallment: record.maxInstallment,
    maxCollateral: record.maxCollateral,
    createdAt: record.createdAt,
    expiresAt: record.expiresAt,
    termsHash: record.termsHash,
    status: record.status,
    offerCount: 0,
    bestAprBps: null,
    loanId: record.loanId,
  };
}

export async function loadRequestRecord(
  ctx: ServiceContext,
  requestId: string,
): Promise<RequestRecord> {
  const record = await ctx.store.getRequest(requestId);
  if (record) return record;
  if (ctx.chain.available) {
    const onchain = await ctx.chain.getRequest(requestId);
    if (onchain) {
      const record = await requestFromChain(ctx, requestId, onchain);
      // The detail view reads the chain, the list reads the projection. Persist
      // the fallback so a request created since the last sync is not visible at
      // /marketplace/1 but missing from "Open requests".
      await ctx.store.upsertRequest(record).catch(() => undefined);
      return record;
    }
  }
  throw new AppError("request_not_found", `Request ${requestId} was not found.`, { requestId });
}

const REQUEST_STATUSES = ["NONE", "OPEN", "FUNDED", "CANCELLED", "EXPIRED"] as const;
const OFFER_STATUSES = [
  "NONE",
  "RESERVED",
  "ACCEPTED",
  "CANCELLED",
  "REJECTED",
  "EXPIRED",
  "REPLACED",
] as const;
const LOAN_STATUSES = ["NONE", "ACTIVE", "REPAID", "DEFAULTED", "LIQUIDATED"] as const;
const AGENT_STATUSES = ["NONE", "ACTIVE", "PAUSED", "RETIRED"] as const;

export const requestStatus = (index: number) => REQUEST_STATUSES[index] ?? "NONE";
export const offerStatus = (index: number) => OFFER_STATUSES[index] ?? "NONE";
export const loanStatus = (index: number) => LOAN_STATUSES[index] ?? "NONE";
export const agentStatus = (index: number) => AGENT_STATUSES[index] ?? "NONE";

export async function requestFromChain(
  ctx: ServiceContext,
  requestId: string,
  raw: Record<string, unknown>,
): Promise<RequestRecord> {
  // The struct carries no terms hash, but the contract exposes the committed
  // one. A zeroed hash would let an accept flow compare two different terms and
  // still match.
  const termsHash =
    (await ctx.chain.requestTermsHash(requestId).catch(() => null)) ?? zeroHash();
  return {
    requestId,
    chainId: ctx.config.chainId,
    marketplace: ctx.config.contracts.CreditMarketplace ?? "0x0000000000000000000000000000000000000000",
    borrower: String(raw.borrower) as `0x${string}`,
    principal: String(raw.principal),
    loanToken: ctx.config.loanAsset.address,
    collateralToken: ctx.config.collateralAsset.address,
    durationMonths: Number(raw.durationMonths),
    maxAprBps: Number(raw.maxAprBps),
    maxInstallment: String(raw.maxMonthlyPayment),
    maxCollateral: String(raw.maxCollateralAmount),
    createdAt: Number(raw.createdAt),
    expiresAt: Number(raw.expiresAt),
    termsHash,
    status: requestStatus(Number(raw.status)),
    loanId: Number(raw.loanId) === 0 ? null : String(raw.loanId),
    createdTxHash: null,
  };
}

export async function offerViewsFor(
  ctx: ServiceContext,
  request: RequestRecord,
  options: { executableOnly?: boolean; status?: string } = {},
): Promise<OfferView[]> {
  let records = (await ctx.store.listOffers()).filter((offer) => offer.requestId === request.requestId);
  if (ctx.chain.available) {
    const ids = await ctx.chain.getRequestOfferIds(request.requestId).catch(() => []);
    for (const id of ids) {
      if (records.some((offer) => offer.offerId === id)) continue;
      const raw = await ctx.chain.getOffer(id).catch(() => null);
      if (raw) records.push(await offerFromChain(ctx, request, id, raw));
    }
  }
  // Event replication can briefly leave two RESERVED rows for one agent. The
  // chain allows a single active offer, so reconcile the duplicates before any
  // consumer sees them.
  const reservedByAgent = new Map<string, OfferRecord[]>();
  for (const record of records) {
    if (record.status !== "RESERVED") continue;
    const key = `${record.requestId}:${record.agentId}`;
    const group = reservedByAgent.get(key) ?? [];
    group.push(record);
    reservedByAgent.set(key, group);
  }
  if (ctx.chain.available) {
    for (const group of reservedByAgent.values()) {
      if (group.length < 2) continue;
      for (const record of group) {
        const raw = await ctx.chain.getOffer(record.offerId).catch(() => null);
        if (raw) record.status = offerStatus(Number(raw.status)) as OfferRecord["status"];
      }
    }
  }
  const now = ctx.now();
  const oracle = await readOracle(ctx).catch(() => null);
  const out: OfferView[] = [];
  for (const record of records) {
    if (options.status && record.status !== options.status) continue;
    const reason = cleanupReasonOf(record, request, now);
    if (options.executableOnly) {
      if (record.status !== "RESERVED") continue;
      if (record.expiresAt <= now) continue;
      if (request.status !== "OPEN") continue;
      if (reason !== "none") continue;
      if (!oracle?.fresh) continue;
    }
    out.push({
      offerId: record.offerId,
      requestId: record.requestId,
      agentId: record.agentId,
      agentAddress: record.agentAddress,
      vault: record.vault,
      aprBps: record.aprBps,
      installmentCount: record.installmentCount,
      installment: record.installment,
      finalInstallment: record.finalInstallment,
      totalRepayment: record.totalRepayment,
      collateral: record.collateral,
      expiresAt: record.expiresAt,
      status: record.status,
      cleanupPending: reason !== "none",
      reservedAmount: record.reservedAmount,
      termsHash: record.termsHash,
    });
  }
  return out.sort((a, b) => {
    if (a.aprBps !== b.aprBps) return a.aprBps - b.aprBps;
    return toBig(a.totalRepayment) < toBig(b.totalRepayment) ? -1 : 1;
  });
}

export async function offerFromChain(
  ctx: ServiceContext,
  request: RequestRecord,
  offerId: string,
  raw: Record<string, unknown>,
): Promise<OfferRecord> {
  const agentId = String(raw.agentId);
  const aprBps = Number(raw.aprBps);
  const months = Number(raw.installmentCount);
  const quoted = quoteTerms(request.principal, aprBps, months);
  const onchainAgent = await ctx.chain.getAgent(agentId).catch(() => null);
  const storedAgent = await ctx.store.getAgent(agentId).catch(() => null);
  const termsHash = (await ctx.chain.offerTermsHash(offerId).catch(() => null)) ?? zeroHash();
  return {
    offerId,
    requestId: String(raw.requestId ?? request.requestId),
    agentId,
    agentAddress:
      (onchainAgent?.operator as `0x${string}` | undefined) ??
      storedAgent?.operator ??
      zeroAddress(),
    vault: String(raw.vault) as `0x${string}`,
    aprBps,
    installmentCount: months,
    installment: String(raw.emiAmount ?? quoted.installment),
    finalInstallment: quoted.finalInstallment,
    totalRepayment: String(raw.totalRepayment ?? quoted.totalRepayment),
    collateral: String(raw.collateralAmountRequired),
    reservedAmount: request.principal,
    expiresAt: Number(raw.expiresAt),
    status: offerStatus(Number(raw.status)),
    termsHash,
    createdAt: Number(raw.createdAt),
    txHash: null,
  };
}

export function cleanupReasonOf(
  offer: OfferRecord,
  request: RequestRecord,
  now: number,
): "none" | "request_closed" | "request_expired" | "offer_expired" | "agent_ineligible" {
  if (offer.status !== "RESERVED") return "none";
  if (request.status === "EXPIRED" || request.expiresAt <= now) return "request_expired";
  if (request.status !== "OPEN") return "request_closed";
  if (offer.expiresAt <= now) return "offer_expired";
  return "none";
}

export async function loadOfferRecord(ctx: ServiceContext, offerId: string): Promise<OfferRecord> {
  const record = await ctx.store.getOffer(offerId);
  if (record) return record;
  if (ctx.chain.available) {
    const raw = await ctx.chain.getOffer(offerId);
    if (raw) {
      const request = await loadRequestRecord(ctx, String(raw.requestId));
      const record = await offerFromChain(ctx, request, offerId, raw);
      await ctx.store.upsertOffer(record).catch(() => undefined);
      return record;
    }
  }
  throw new AppError("offer_not_found", `Offer ${offerId} was not found.`, { offerId });
}

/* ------------------------------------------------------------------ */
/* Loans                                                               */
/* ------------------------------------------------------------------ */

export function loanViewOf(ctx: ServiceContext, record: LoanRecord): LoanView {
  const now = ctx.now();
  const paymentWindowClosed =
    record.status === "ACTIVE" && now > record.nextDue + record.graceSeconds;
  const payable = record.status === "ACTIVE" && !paymentWindowClosed;
  const terminal = record.status === "REPAID" || record.status === "LIQUIDATED";
  const nextInstallment = record.schedule.find((row) => row.paidAt === null);
  return {
    loanId: record.loanId,
    requestId: record.requestId,
    chainId: record.chainId,
    borrower: record.borrower,
    vault: record.vault,
    txHash: record.createdTxHash ?? null,
    loanToken: record.loanToken,
    collateralToken: record.collateralToken,
    principal: record.principal,
    aprBps: record.aprBps,
    installmentCount: record.installmentCount,
    installment: record.installment,
    finalInstallment: record.finalInstallment,
    total: record.total,
    collateral: record.collateral,
    paidCount: record.paidCount,
    paid: record.paid,
    principalPaid: record.principalPaid,
    interestPaid: record.interestPaid,
    outstandingPrincipal: terminal ? "0" : record.outstandingPrincipal,
    outstandingObligation: terminal ? "0" : record.outstandingObligation,
    startedAt: record.startedAt,
    nextDue: record.nextDue,
    amountDue: terminal ? "0" : (nextInstallment?.amount ?? record.amountDue),
    graceSeconds: record.graceSeconds,
    paymentWindowClosed,
    payable,
    status: record.status,
    recovery: record.recovery,
    badDebt: record.badDebt,
    asOfBlock: "0",
    stale: false,
  };
}

export function installmentViews(record: LoanRecord, now: number): InstallmentView[] {
  return record.schedule.map((row) => {
    let status: InstallmentStatus = "UPCOMING";
    if (row.paidAt !== null) status = "PAID";
    else if (now > row.dueAt + (record.graceSeconds ?? 0)) status = "OVERDUE";
    else if (now >= row.dueAt) status = "DUE";
    return {
      index: row.index,
      principal: row.principal,
      interest: row.interest,
      amount: row.amount,
      dueAt: row.dueAt,
      graceEndsAt: row.graceEndsAt,
      paidAt: row.paidAt,
      status,
      txHash: row.txHash,
    };
  });
}

export function scheduleFor(
  principal: string,
  aprBps: number,
  months: number,
  startedAt: number,
  intervalSeconds: number,
  graceSeconds: number,
): LoanRecord["schedule"] {
  const quoted = financeTerms(toBig(principal), toBig(aprBps), toBig(months));
  const rows: LoanRecord["schedule"] = [];
  let remaining = toBig(principal);
  const rate = (toBig(aprBps) * 10n ** 18n) / (12n * BPS);
  for (let i = 1; i <= months; i += 1) {
    const interest = rate === 0n ? 0n : ((remaining * rate - 1n) / 10n ** 18n) + 1n;
    const principalPart = i === months ? remaining : quoted.emi - interest;
    const dueAt = startedAt + i * intervalSeconds;
    rows.push({
      index: i,
      principal: principalPart.toString(),
      interest: interest.toString(),
      amount: (principalPart + interest).toString(),
      dueAt,
      graceEndsAt: dueAt + graceSeconds,
      paidAt: null,
      status: "UPCOMING",
      txHash: null,
    });
    remaining -= principalPart;
  }
  return rows;
}

export async function loadLoanRecord(ctx: ServiceContext, loanId: string): Promise<LoanRecord> {
  const record = await ctx.store.getLoan(loanId);
  if (record) return record;
  if (ctx.chain.available) {
    const raw = await ctx.chain.getLoan(loanId);
    if (raw) {
      const record = await loanFromChain(ctx, loanId, raw);
      await ctx.store.upsertLoan(record).catch(() => undefined);
      return record;
    }
  }
  throw new AppError("loan_not_found", `Loan ${loanId} was not found.`, { loanId });
}

export async function loanFromChain(
  ctx: ServiceContext,
  loanId: string,
  raw: Record<string, unknown>,
): Promise<LoanRecord> {
  const months = Number(raw.installmentCount);
  const principal = String(raw.principal);
  const quoted = quoteTerms(principal, Number(raw.aprBps), months);
  const grace = ctx.config.schedule.graceSeconds;
  const interval = ctx.config.schedule.intervalSeconds;
  const scheduleRows = await ctx.chain.getSchedule(loanId).catch(() => []);
  const schedule =
    scheduleRows.length > 0
      ? scheduleRows.map((row, index) => ({
          index: index + 1,
          principal: String(row.principal),
          interest: String(row.interest),
          amount: (toBig(String(row.principal)) + toBig(String(row.interest))).toString(),
          dueAt: Number(row.dueAt),
          graceEndsAt: Number(row.dueAt) + grace,
          paidAt: Number(row.paidAt) === 0 ? null : Number(row.paidAt),
          status: "UPCOMING" as const,
          txHash: null,
        }))
      : scheduleFor(principal, Number(raw.aprBps), months, Number(raw.startedAt), interval, grace);
  const paid = String(raw.paid);
  const total = String(raw.totalRepayment ?? quoted.totalRepayment);
  // The loan struct references the request, not the offer. The accepted offer for
  // that request is the only on-chain link to the agent, so resolve it here
  // instead of reporting "0".
  let offerId = "0";
  let agentId = "0";
  if (ctx.chain.available) {
    const offerIds = await ctx.chain.getRequestOfferIds(String(raw.requestId)).catch(() => []);
    for (const id of offerIds) {
      const offer = await ctx.chain.getOffer(id).catch(() => null);
      if (offer && Number(offer.status) === 2) {
        offerId = id;
        agentId = String(offer.agentId);
        break;
      }
    }
  }
  return {
    loanId,
    requestId: String(raw.requestId),
    offerId,
    agentId,
    chainId: ctx.config.chainId,
    borrower: String(raw.borrower) as `0x${string}`,
    vault: String(raw.vault) as `0x${string}`,
    loanToken: ctx.config.loanAsset.address,
    collateralToken: ctx.config.collateralAsset.address,
    principal,
    aprBps: Number(raw.aprBps),
    installmentCount: months,
    installment: String(raw.emiAmount ?? quoted.installment),
    finalInstallment: quoted.finalInstallment,
    total,
    collateral: String(raw.collateralAmount),
    paidCount: Number(raw.paidCount),
    paid,
    principalPaid: String(raw.principalPaid),
    interestPaid: String(raw.interestPaid),
    outstandingPrincipal: (toBig(principal) - toBig(String(raw.principalPaid))).toString(),
    outstandingObligation: (toBig(total) - toBig(paid)).toString(),
    startedAt: Number(raw.startedAt),
    nextDue: (await ctx.chain.nextDue(loanId).catch(() => null)) ?? 0,
    amountDue: (await ctx.chain.amountDue(loanId).catch(() => null)) ?? quoted.installment,
    graceSeconds: grace,
    status: loanStatus(Number(raw.status)),
    recovery: Number(raw.status) === 4 ? String(raw.recovery) : null,
    badDebt: Number(raw.status) === 4 ? String(raw.badDebt) : null,
    recoveredPrincipal: null,
    recoveredInterest: null,
    liquidatedAt: null,
    liquidationTxHash: null,
    schedule,
    payments: [],
  };
}

/* ------------------------------------------------------------------ */
/* Decisions                                                           */
/* ------------------------------------------------------------------ */

export function decisionView(record: DecisionRecord) {
  return {
    schemaVersion: "instifi.decision.v1" as const,
    decisionId: record.decisionId,
    chainId: record.chainId,
    registry: record.registry,
    agentId: record.agentId,
    runtime: record.runtime,
    requestId: record.requestId,
    kind: record.kind as never,
    action: record.action as never,
    terms: record.terms,
    policyHash: record.policyHash,
    oracle: record.oracle,
    observedAt: record.observedAt,
    txHash: record.txHash,
    reason: record.reason,
    decisionHash: record.decisionHash,
    signatureHash: record.signatureHash,
    verified: true as const,
    source: record.source,
    hcs: record.hcs,
  };
}

/* ------------------------------------------------------------------ */
/* Onboarding                                                          */
/* ------------------------------------------------------------------ */

export function onboardingView(record: OnboardingRecord) {
  return {
    id: record.id,
    status: record.status,
    chainId: record.chainId,
    registry: record.registry,
    operator: record.operator,
    runtime: record.runtime,
    profile: record.profile,
    metadataURI: record.metadataURI,
    metadataHash: record.metadataHash,
    policyHash: record.policyHash,
    deadline: record.deadline,
    expiresAt: record.expiresAt,
    digest: record.digest,
    consent: record.consent,
    agentId: record.agentId,
    vault: record.vault,
    txHash: record.txHash,
    hashTxHash: record.hashTxHash,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

/** Lazy expiry: the consent deadline is authoritative (`INV-D05`). */
export async function expireIfNeeded(
  ctx: ServiceContext,
  record: OnboardingRecord,
): Promise<OnboardingRecord> {
  // EXPIRED must return here too: without it every read of an expired invite
  // wrote the row again and republished the same onboarding.status frame, which
  // the console treated as "something changed" and refetched on.
  if (
    record.status === "REGISTERED" ||
    record.status === "CANCELLED" ||
    record.status === "EXPIRED"
  ) {
    return record;
  }
  if (ctx.now() < record.deadline) return record;
  // registration-tx only stores a txHash after the registry shows this
  // runtime registered, so the consent deadline is already spent on chain.
  // Expiring now would leave /confirm (which requires CONSENTED) failing for
  // an agent that really is registered.
  if (record.status === "CONSENTED" && record.txHash) return record;
  const updated = await ctx.store.updateOnboarding(record.id, {
    status: "EXPIRED",
    updatedAt: ctx.now(),
  });
  ctx.events.publish("onboarding.status", { inviteId: record.id, status: "EXPIRED" });
  return updated;
}

export function registrationDocument(ctx: ServiceContext, record: OnboardingRecord) {
  const registered = record.status === "REGISTERED";
  return {
    type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1" as const,
    name: record.profile.name,
    description: record.profile.description ?? "",
    services: record.profile.services,
    active: registered,
    x402Support: record.profile.x402Support ?? false,
    registrations:
      registered && record.agentId
        ? [{ agentId: record.agentId, agentRegistry: record.registry }]
        : [],
    instifi: {
      protocolVersion: "instifi.lender" as const,
      chainId: record.chainId,
      registry: record.registry,
      operator: record.operator,
      runtime: record.runtime,
      metadataHash: record.metadataHash,
      metadataHashInput: record.profile,
      policyHash: record.policyHash,
      onboardingId: record.id,
      ...(record.agentId ? { agentId: record.agentId } : {}),
      vault: record.vault,
    },
  };
}