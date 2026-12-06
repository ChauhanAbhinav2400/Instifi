import { ceilDiv, terms as financeTerms } from "../../../packages/protocol/src/index.ts";
import type {
  Address, AgentRecord, EngineDecision, GuardReason, Hex, OfferView,
  OracleView, Policy, RequestTerms, VaultAccounting,
} from "./types.ts";
import { policyHash } from "./policy.ts";

export type RequestStateFacts = { revision: number; lastActionAt: number; offerId?: string | null; pending?: boolean; reconciled?: boolean };

export type EvaluationFacts = {
  request: RequestTerms;
  offers: OfferView[];
  oracle: OracleView | null;
  chainTime: number;
  agent: AgentRecord | null;
  eligible?: boolean | null;
  vault: VaultAccounting | null;
  runtime: Address;
  expectedAssets?: { loanToken?: Address; collateralToken?: Address };
  state?: RequestStateFacts | null;
  liveOffer?: OfferView | null;
  policyHashPinned?: Hex | null;
  actionsThisHour?: number;
  maxActionsPerHour?: number;
};

const BPS = 10_000n;
const E18 = 10n ** 18n;

export type DecideOverride = { aprBps?: number; collateral?: bigint };

export function evaluate(
  policy: Policy,
  facts: EvaluationFacts,
  override: DecideOverride = {},
): EngineDecision {
  const localHash = policyHash(policy);
  if (facts.policyHashPinned && facts.policyHashPinned.toLowerCase() !== localHash.toLowerCase()) {
    return abstain("policy_hash_mismatch", undefined, true);
  }
  if (policy.rules.validUntil !== null && policy.rules.validUntil <= facts.chainTime) {
    return abstain("policy_expired", undefined, true);
  }
  if (!facts.agent) return abstain("not_registered");
  if (facts.agent.runtime.toLowerCase() !== facts.runtime.toLowerCase()) return abstain("not_registered", "runtime_wallet_mismatch");
  const eligible = facts.eligible ?? facts.agent.eligible ?? facts.agent.status === "ACTIVE";
  if (!eligible) return abstain("not_eligible");
  if (
    facts.agent.operator.toLowerCase() === facts.runtime.toLowerCase() ||
    facts.agent.vault.toLowerCase() === facts.runtime.toLowerCase()
  ) {
    return abstain("key_separation");
  }
  if (facts.request.status !== "OPEN") return abstain("request_closed");
  const ownOffer = effectiveLiveOffer(facts);
  // A RESERVED offer past expiresAt still holds its vault reservation, and the
  // marketplace rejects a new submit until that offer is released. Every own
  // reservation is checked, not just the first: one decision cancels one
  // offer, and the next tick picks up any other expired one.
  const ownReserved = ownReservedOffers(facts);
  const expiredOffer = ownReserved.find((offer) => offer.expiresAt <= facts.chainTime);
  if (expiredOffer) {
    return { kind: "CANCEL", action: "CANCEL", offerId: expiredOffer.offerId, reason: "offer_expired" };
  }
  if (facts.request.expiresAt <= facts.chainTime) {
    const toCancel = ownOffer ?? ownReserved[0] ?? null;
    return toCancel
      ? { kind: "CANCEL", action: "CANCEL", offerId: toCancel.offerId, reason: "request_expired" }
      : abstain("request_expired");
  }
  if (facts.expectedAssets?.loanToken && facts.request.loanToken &&
      facts.expectedAssets.loanToken.toLowerCase() !== facts.request.loanToken.toLowerCase()) {
    return abstain("unsupported_asset", "loan_token");
  }
  if (facts.expectedAssets?.collateralToken && facts.request.collateralToken &&
      facts.expectedAssets.collateralToken.toLowerCase() !== facts.request.collateralToken.toLowerCase()) {
    return abstain("unsupported_asset", "collateral_token");
  }
  const principal = toBigInt(facts.request.principal);
  const maxPrincipal = toBigInt(policy.rules.maxPrincipal);
  if (principal === null || maxPrincipal === null) return abstain("principal_limit", "invalid_principal");
  if (principal <= 0n || principal > maxPrincipal) return abstain("principal_limit");
  if (principal < 1_000_000n) return abstain("principal_limit", "below_marketplace_minimum");
  if (!Number.isInteger(facts.request.durationMonths)) return abstain("term_limit");
  if (facts.request.durationMonths < policy.rules.minMonths || facts.request.durationMonths > policy.rules.maxMonths) {
    return abstain("term_limit");
  }
  if (!facts.oracle || facts.oracle.price === null || facts.oracle.updatedAt === null) return abstain("oracle_invalid");
  const price = toBigInt(facts.oracle.price);
  if (price === null || price <= 0n) return abstain("oracle_invalid", "price_nonpositive");
  if (facts.oracle.updatedAt > facts.chainTime + 60) return abstain("oracle_invalid", "future_timestamp");
  const effectiveMaxAge = Math.min(
    policy.rules.oracleMaxAgeSeconds,
    facts.oracle.maxAgeSeconds ?? policy.rules.oracleMaxAgeSeconds,
  );
  if (facts.chainTime - facts.oracle.updatedAt > effectiveMaxAge) return abstain("oracle_stale");
  if (facts.oracle.fresh === false) return abstain("oracle_stale", "oracle_not_fresh");
  if (!facts.vault) return abstain("insufficient_liquidity", "vault_facts_missing");
  const available = toBigInt(facts.vault.availableLiquidity);
  const reserved = toBigInt(facts.vault.totalReserved);
  if (available === null || reserved === null) return abstain("insufficient_liquidity", "invalid_vault_accounting");
  const replacedReservation = ownOffer ? (toBigInt(ownOffer.reservedAmount) ?? principal) : 0n;
  if (available + replacedReservation < principal) return abstain("insufficient_liquidity");
  const totalLiquidity = available + reserved;
  const postReserved = reserved - replacedReservation + principal;
  const postUtilization = utilizationBps(postReserved, totalLiquidity);
  if (postUtilization > policy.rules.maxUtilizationBps) return abstain("utilization_limit");
  const currentUtilization = utilizationBps(reserved, totalLiquidity);
  const bestCompetitor = bestCompetitorApr(facts.offers, facts.agent.agentId);
  const apr =
    override.aprBps ??
    proposeApr(policy, facts.request.durationMonths, currentUtilization, bestCompetitor);
  if (apr < policy.rules.minAprBps || apr > policy.rules.maxAprBps) return abstain("apr_out_of_range");
  if (apr > facts.request.maxAprBps) {
    return abstain("apr_out_of_range", facts.request.maxAprBps < policy.rules.minAprBps ? "request_below_floor" : "request_max_apr");
  }
  const finance = tryFinanceTerms(principal, apr, facts.request.durationMonths);
  if (!finance) return abstain("apr_out_of_range", "finance_terms_invalid");
  const maxInstallment = toBigInt(facts.request.maxInstallment);
  if (maxInstallment !== null && (finance.emi > maxInstallment || finance.finalAmount > maxInstallment)) {
    return abstain("installment_limit");
  }
  const maxCollateral = toBigInt(facts.request.maxCollateral);
  const collateral =
    override.collateral ?? requiredCollateral(finance.total, policy.rules.maxLtvBps, price);
  if (collateral === null) return abstain("ltv_exceeded", "collateral_rounding");
  if (maxCollateral !== null && collateral > maxCollateral) return abstain("ltv_exceeded", "collateral_above_request_max");
  const collateralValue = (collateral * price) / E18;
  if (finance.total * BPS > collateralValue * BigInt(policy.rules.maxLtvBps)) return abstain("ltv_exceeded");
  const state = facts.state ?? null;
  if (ownOffer) {
    const revision = state?.revision ?? 0;
    if (revision >= policy.rules.maxRevisions) return abstain("revision_cap");
    if (state && state.lastActionAt > 0 && facts.chainTime - state.lastActionAt < policy.rules.repriceCooldownSeconds) {
      return abstain("cooldown");
    }
    if (ownOffer.aprBps - apr < policy.rules.minImprovementBps) return abstain("no_improvement");
  }
  const expiresAt = Math.min(facts.chainTime + policy.rules.offerValiditySeconds, facts.request.expiresAt);
  if (expiresAt <= facts.chainTime + 60 || expiresAt > facts.request.expiresAt) return abstain("offer_expiry");
  if (!Number.isInteger(apr) || apr < 0 || apr > 10_000) return abstain("apr_out_of_range");
  if (ownOffer && sameTerms(ownOffer, apr, collateral, expiresAt) && ownOffer.expiresAt > facts.chainTime + 60) {
    return abstain("duplicate_offer");
  }
  if (state?.pending || state?.reconciled) return abstain("pending_reconciliation");
  if (
    facts.actionsThisHour !== undefined &&
    facts.maxActionsPerHour !== undefined &&
    facts.actionsThisHour >= facts.maxActionsPerHour
  ) {
    return abstain("action_rate_limit");
  }
  if (ownOffer) {
    return {
      kind: "REPRICE", action: "REPLACE", offerId: ownOffer.offerId,
      aprBps: apr, collateral, expiresAt, reason: `reprice_${policy.objective}`,
    };
  }
  return { kind: "BID", action: "SUBMIT", aprBps: apr, collateral, expiresAt, reason: `policy_${policy.objective}` };
}

export const abstainDecision = (reason: GuardReason, detail?: string): EngineDecision =>
  abstain(reason, detail);

function proposeApr(policy: Policy, durationMonths: number, utilization: number, bestCompetitorApr: number | null): number {
  const rules = policy.rules;
  const base = rules.minAprBps + Math.floor(utilization / 40) + Math.floor(durationMonths * 8);
  let candidate = base;
  if (policy.objective === "competitive" && bestCompetitorApr !== null) {
    candidate = Math.min(base, bestCompetitorApr - rules.minImprovementBps);
  } else if (policy.objective === "yield") {
    candidate = base + Math.floor(rules.maxLtvBps / 25);
  }
  return Math.max(rules.minAprBps, Math.min(rules.maxAprBps, Math.round(candidate)));
}

function effectiveLiveOffer(facts: EvaluationFacts): OfferView | null {
  return ownReservedOffers(facts).find((offer) => offer.expiresAt > facts.chainTime) ?? null;
}

/** Own RESERVED offers, with the chain-reported live offer first when given. */
function ownReservedOffers(facts: EvaluationFacts): OfferView[] {
  const own = facts.offers.filter((offer) => {
    if (offer.status !== "RESERVED") return false;
    if (facts.agent?.agentId && offer.agentId) return offer.agentId === facts.agent.agentId;
    if (facts.runtime && offer.agentAddress) return offer.agentAddress.toLowerCase() === facts.runtime.toLowerCase();
    return false;
  });
  const live = facts.liveOffer;
  if (!live || live.status !== "RESERVED") return own;
  return [live, ...own.filter((offer) => offer.offerId !== live.offerId)];
}

function bestCompetitorApr(offers: OfferView[], ownAgentId: string | undefined): number | null {
  const others = offers.filter((offer) => offer.status === "RESERVED" && (!ownAgentId || offer.agentId !== ownAgentId));
  return others.length === 0 ? null : Math.min(...others.map((offer) => offer.aprBps));
}

function utilizationBps(reserved: bigint, totalLiquidity: bigint): number {
  if (totalLiquidity <= 0n) return 10_000;
  const value = (reserved * BPS) / totalLiquidity;
  if (value < 0n) return 0;
  return value > BPS ? 10_000 : Number(value);
}

function requiredCollateral(total: bigint, maxLtvBps: number, price: bigint): bigint | null {
  if (price <= 0n || maxLtvBps <= 0) return null;
  return ceilDiv(ceilDiv(total * BPS, BigInt(maxLtvBps)) * E18, price);
}

function sameTerms(offer: OfferView, aprBps: number, collateral: bigint, expiresAt: number): boolean {
  if (offer.aprBps !== aprBps || offer.expiresAt !== expiresAt) return false;
  const existing = toBigInt(offer.collateral);
  return existing !== null && existing === collateral;
}

function tryFinanceTerms(principal: bigint, aprBps: number, months: number): { emi: bigint; total: bigint; finalAmount: bigint } | null {
  if (!Number.isInteger(aprBps) || !Number.isInteger(months) || months < 1 || months > 36) return null;
  try {
    return financeTerms(principal, BigInt(aprBps), BigInt(months));
  } catch {
    return null;
  }
}

function toBigInt(value: string | number | bigint | null | undefined): bigint | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "bigint") return value;
  if (typeof value === "number") return Number.isSafeInteger(value) && value >= 0 ? BigInt(value) : null;
  if (!/^(0|[1-9][0-9]*)$/.test(value)) return null;
  try {
    return BigInt(value);
  } catch {
    return null;
  }
}

const abstain = (reason: GuardReason, detail?: string, fatal?: boolean): EngineDecision =>
  ({ kind: "ABSTAIN", action: "ABSTAIN", reason, detail, fatal });
