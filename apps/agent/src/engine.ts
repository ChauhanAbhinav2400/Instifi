import type {
  Address,
  AgentRecord,
  EngineDecision,
  GuardReason,
  OfferView,
  OracleView,
  Policy,
  RequestTerms,
  VaultAccounting,
  Hex,
} from "./types.ts";
import { policyHash } from "./policy.ts";

export type RequestStateFacts = {
  revision: number;
  lastActionAt: number;
  offerId?: string | null;
  /** A pending or unreconciled intent blocks a new action. */
  pending?: boolean;
  reconciled?: boolean;
};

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

export type FinanceTerms = {
  emi: bigint;
  total: bigint;
  finalAmount: bigint;
};

const BPS = 10_000n;
const RATE_SCALE = 10n ** 18n;
const E18 = 10n ** 18n;

export function evaluate(policy: Policy, facts: EvaluationFacts): EngineDecision {
  const localHash = policyHash(policy);

  // 1. Pinned policy hash.
  if (facts.policyHashPinned && facts.policyHashPinned.toLowerCase() !== localHash.toLowerCase()) {
    return abstain("policy_hash_mismatch", undefined, true);
  }

  // 2. Policy expiry.
  if (policy.rules.validUntil !== null && policy.rules.validUntil <= facts.chainTime) {
    return abstain("policy_expired", undefined, true);
  }

  // 3-5. Registration, eligibility, and key separation.
  if (!facts.agent) return abstain("not_registered");
  if (facts.agent.runtime.toLowerCase() !== facts.runtime.toLowerCase()) {
    return abstain("not_registered", "runtime_wallet_mismatch");
  }
  const eligible =
    facts.eligible ?? facts.agent.eligible ?? facts.agent.status === "ACTIVE";
  if (!eligible) return abstain("not_eligible");
  if (
    facts.agent.operator.toLowerCase() === facts.runtime.toLowerCase() ||
    facts.agent.vault.toLowerCase() === facts.runtime.toLowerCase()
  ) {
    return abstain("key_separation");
  }

  // 6-7. Request state.
  if (facts.request.status !== "OPEN") return abstain("request_closed");

  const ownOffer = effectiveLiveOffer(facts);
  if (facts.request.expiresAt <= facts.chainTime) {
    if (ownOffer) return { kind: "CANCEL", action: "CANCEL", offerId: ownOffer.offerId, reason: "request_expired" };
    return abstain("request_expired");
  }

  // 8. Assets.
  if (facts.expectedAssets?.loanToken && facts.request.loanToken &&
      facts.expectedAssets.loanToken.toLowerCase() !== facts.request.loanToken.toLowerCase()) {
    return abstain("unsupported_asset", "loan_token");
  }
  if (facts.expectedAssets?.collateralToken && facts.request.collateralToken &&
      facts.expectedAssets.collateralToken.toLowerCase() !== facts.request.collateralToken.toLowerCase()) {
    return abstain("unsupported_asset", "collateral_token");
  }

  // 9. Principal.
  const principal = toBigInt(facts.request.principal);
  const maxPrincipal = toBigInt(policy.rules.maxPrincipal);
  if (principal === null || maxPrincipal === null) return abstain("principal_limit", "invalid_principal");
  if (principal <= 0n) return abstain("principal_limit");
  if (principal > maxPrincipal) return abstain("principal_limit");
  if (principal < 1_000_000n) return abstain("principal_limit", "below_marketplace_minimum");

  // 10. Term.
  if (!Number.isInteger(facts.request.durationMonths)) return abstain("term_limit");
  if (
    facts.request.durationMonths < policy.rules.minMonths ||
    facts.request.durationMonths > policy.rules.maxMonths
  ) {
    return abstain("term_limit");
  }

  // 11-12. Oracle.
  if (!facts.oracle || facts.oracle.price === null || facts.oracle.updatedAt === null) {
    return abstain("oracle_invalid");
  }
  const price = toBigInt(facts.oracle.price);
  if (price === null || price <= 0n) return abstain("oracle_invalid", "price_nonpositive");
  if (facts.oracle.updatedAt > facts.chainTime + 60) {
    return abstain("oracle_invalid", "future_timestamp");
  }
  const effectiveMaxAge = Math.min(
    policy.rules.oracleMaxAgeSeconds,
    facts.oracle.maxAgeSeconds ?? policy.rules.oracleMaxAgeSeconds,
  );
  if (facts.chainTime - facts.oracle.updatedAt > effectiveMaxAge) {
    return abstain("oracle_stale");
  }
  if (facts.oracle.fresh === false) return abstain("oracle_stale", "oracle_not_fresh");

  // 13. Vault facts are required for LTV/utilization.
  if (!facts.vault) return abstain("insufficient_liquidity", "vault_facts_missing");
  const available = toBigInt(facts.vault.availableLiquidity);
  const reserved = toBigInt(facts.vault.totalReserved);
  if (available === null || reserved === null) {
    return abstain("insufficient_liquidity", "invalid_vault_accounting");
  }

  // 14. Liquidity net of an existing reservation.
  const replacedReservation = ownOffer ? toBigInt(ownOffer.reservedAmount) ?? principal : 0n;
  const freeLiquidity = available + replacedReservation;
  if (freeLiquidity < principal) return abstain("insufficient_liquidity");

  // 15. Post-action utilization.
  const totalLiquidity = available + reserved;
  const postReserved = reserved - replacedReservation + principal;
  const postUtilization = utilizationBps(postReserved, totalLiquidity);
  if (postUtilization > policy.rules.maxUtilizationBps) return abstain("utilization_limit");

  const currentUtilization = utilizationBps(reserved, totalLiquidity);

  // APR proposal and collateral sizing.
  const bestCompetitor = bestCompetitorApr(facts.offers, facts.agent.agentId);
  const apr = proposeApr(policy, facts.request.durationMonths, currentUtilization, bestCompetitor);
  if (apr < policy.rules.minAprBps || apr > policy.rules.maxAprBps) {
    return abstain("apr_out_of_range");
  }
  if (apr > facts.request.maxAprBps) {
    if (facts.request.maxAprBps < policy.rules.minAprBps) return abstain("apr_out_of_range", "request_below_floor");
    return abstain("apr_out_of_range", "request_max_apr");
  }

  const finance = tryFinanceTerms(principal, apr, facts.request.durationMonths);
  if (!finance) return abstain("apr_out_of_range", "finance_terms_invalid");

  const maxInstallment = toBigInt(facts.request.maxInstallment);
  if (maxInstallment !== null && (finance.emi > maxInstallment || finance.finalAmount > maxInstallment)) {
    return abstain("installment_limit");
  }

  const maxCollateral = toBigInt(facts.request.maxCollateral);
  const collateral = requiredCollateral(finance.total, policy.rules.maxLtvBps, price);
  if (collateral === null) return abstain("ltv_exceeded", "collateral_rounding");
  if (maxCollateral !== null && collateral > maxCollateral) {
    return abstain("ltv_exceeded", "collateral_above_request_max");
  }
  const collateralValue = (collateral * price) / E18;
  if (finance.total * BPS > collateralValue * BigInt(policy.rules.maxLtvBps)) {
    return abstain("ltv_exceeded");
  }

  // 16-18. Revision, cooldown, and improvement for a replacement.
  const state = facts.state ?? null;
  if (ownOffer) {
    const revision = state?.revision ?? 0;
    if (revision >= policy.rules.maxRevisions) return abstain("revision_cap");
    if (state && state.lastActionAt > 0 && facts.chainTime - state.lastActionAt < policy.rules.repriceCooldownSeconds) {
      return abstain("cooldown");
    }
    if (ownOffer.aprBps - apr < policy.rules.minImprovementBps) {
      return abstain("no_improvement");
    }
  }

  // 19. Offer expiry.
  const expiresAt = Math.min(facts.chainTime + policy.rules.offerValiditySeconds, facts.request.expiresAt);
  if (expiresAt <= facts.chainTime + 60 || expiresAt > facts.request.expiresAt) {
    return abstain("offer_expiry");
  }

  // 20. APR range (already checked, kept explicit for the guard order).
  if (!Number.isInteger(apr) || apr < 0 || apr > 10_000) return abstain("apr_out_of_range");

  // 21. Duplicate live terms.
  if (ownOffer && sameTerms(ownOffer, apr, collateral, expiresAt) && ownOffer.expiresAt > facts.chainTime + 60) {
    return abstain("duplicate_offer");
  }

  // 22. Pending intent or unreconciled receipt.
  if (state?.pending || state?.reconciled) return abstain("pending_reconciliation");

  // 23. Global action budget.
  if (facts.actionsThisHour !== undefined && facts.maxActionsPerHour !== undefined &&
      facts.actionsThisHour >= facts.maxActionsPerHour) {
    return abstain("action_rate_limit");
  }

  if (ownOffer) {
    return {
      kind: "REPRICE",
      action: "REPLACE",
      offerId: ownOffer.offerId,
      aprBps: apr,
      collateral,
      expiresAt,
      reason: `reprice_${policy.objective}`,
    };
  }

  return {
    kind: "BID",
    action: "SUBMIT",
    aprBps: apr,
    collateral,
    expiresAt,
    reason: `policy_${policy.objective}`,
  };
}

export function proposeApr(
  policy: Policy,
  durationMonths: number,
  utilization: number,
  bestCompetitorApr: number | null,
): number {
  const rules = policy.rules;
  const base =
    rules.minAprBps + Math.floor(utilization / 40) + Math.floor(durationMonths * 8);

  let candidate = base;
  if (policy.objective === "competitive" && bestCompetitorApr !== null) {
    candidate = Math.min(base, bestCompetitorApr - rules.minImprovementBps);
  } else if (policy.objective === "yield") {
    candidate = base + Math.floor(rules.maxLtvBps / 25);
  }

  return Math.max(rules.minAprBps, Math.min(rules.maxAprBps, Math.round(candidate)));
}

export function effectiveLiveOffer(facts: EvaluationFacts): OfferView | null {
  const candidate = facts.liveOffer ?? findOwnOffer(facts);
  if (!candidate) return null;
  if (candidate.status !== "RESERVED") return null;
  if (candidate.expiresAt <= facts.chainTime) return null;
  return candidate;
}

export function findOwnOffer(facts: EvaluationFacts): OfferView | null {
  const own = facts.offers.find((offer) => {
    if (offer.status !== "RESERVED") return false;
    if (facts.agent?.agentId && offer.agentId) return offer.agentId === facts.agent.agentId;
    if (facts.runtime && offer.agentAddress) {
      return offer.agentAddress.toLowerCase() === facts.runtime.toLowerCase();
    }
    return false;
  });
  return own ?? null;
}

export function bestCompetitorApr(offers: OfferView[], ownAgentId: string | undefined): number | null {
  const others = offers.filter(
    (offer) => offer.status === "RESERVED" && (!ownAgentId || offer.agentId !== ownAgentId),
  );
  if (others.length === 0) return null;
  return Math.min(...others.map((offer) => offer.aprBps));
}

export function utilizationBps(reserved: bigint, totalLiquidity: bigint): number {
  if (totalLiquidity <= 0n) return 10_000;
  const value = (reserved * BPS) / totalLiquidity;
  if (value < 0n) return 0;
  if (value > BPS) return 10_000;
  return Number(value);
}

export function requiredCollateral(total: bigint, maxLtvBps: number, price: bigint): bigint | null {
  if (price <= 0n || maxLtvBps <= 0) return null;
  const requiredValue = ceilDiv(total * BPS, BigInt(maxLtvBps));
  return ceilDiv(requiredValue * E18, price);
}

export function sameTerms(
  offer: OfferView,
  aprBps: number,
  collateral: bigint,
  expiresAt: number,
): boolean {
  if (offer.aprBps !== aprBps) return false;
  if (offer.expiresAt !== expiresAt) return false;
  const existing = toBigInt(offer.collateral);
  return existing !== null && existing === collateral;
}

export function tryFinanceTerms(principal: bigint, aprBps: number, months: number): FinanceTerms | null {
  if (principal < 1_000_000n || principal > 10n ** 15n) return null;
  if (!Number.isInteger(aprBps) || aprBps < 0 || aprBps > 10_000) return null;
  if (!Number.isInteger(months) || months < 1 || months > 36) return null;

  const r = (BigInt(aprBps) * RATE_SCALE) / (12n * BPS);
  if (r === 0n) {
    const emi = ceilDiv(principal, BigInt(months));
    const finalAmount = principal - emi * BigInt(months - 1);
    return { emi, total: principal, finalAmount };
  }

  let f = RATE_SCALE;
  for (let i = 0; i < months; i++) f = (f * (RATE_SCALE + r)) / RATE_SCALE;

  const numerator = principal * r * f;
  const denominator = RATE_SCALE * (f - RATE_SCALE);
  if (denominator === 0n) return null;
  const emi = ceilDiv(numerator, denominator);

  let remaining = principal;
  for (let i = 0; i + 1 < months; i++) {
    const interest = ceilDiv(remaining * r, RATE_SCALE);
    if (emi <= interest) return null;
    remaining = remaining + interest - emi;
  }
  const finalAmount = remaining + ceilDiv(remaining * r, RATE_SCALE);
  return { emi, total: emi * BigInt(months - 1) + finalAmount, finalAmount };
}

export function ceilDiv(a: bigint, b: bigint): bigint {
  if (b === 0n) throw new Error("division by zero");
  return a === 0n ? 0n : (a - 1n) / b + 1n;
}

export function toBigInt(value: string | number | bigint | null | undefined): bigint | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "bigint") return value;
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value >= 0 ? BigInt(value) : null;
  }
  if (!/^(0|[1-9][0-9]*)$/.test(value)) return null;
  try {
    return BigInt(value);
  } catch {
    return null;
  }
}

function abstain(reason: GuardReason, detail?: string, fatal?: boolean): EngineDecision {
  return { kind: "ABSTAIN", action: "ABSTAIN", reason, detail, fatal };
}