import { z } from "zod";

export const PROTOCOL_VERSION = "instifi.lender" as const;

export const NETWORKS = ["hedera-testnet", "anvil-test"] as const;
export const NetworkSchema = z.enum(NETWORKS);
export type Network = z.infer<typeof NetworkSchema>;

export const atomic = z.string().regex(/^(0|[1-9][0-9]*)$/).max(78);
export const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
export const bytes32 = z.string().regex(/^0x[0-9a-fA-F]{64}$/);
export const bps = z.number().int().min(0).max(10_000);

export const RequestStatus = z.enum(["NONE", "OPEN", "FUNDED", "CANCELLED", "EXPIRED"]);
export const OfferStatus = z.enum([
  "NONE",
  "RESERVED",
  "ACCEPTED",
  "CANCELLED",
  "REJECTED",
  "EXPIRED",
  "REPLACED",
]);
export const LoanStatus = z.enum(["NONE", "ACTIVE", "REPAID", "DEFAULTED", "LIQUIDATED"]);
export const AgentStatus = z.enum(["NONE", "ACTIVE", "PAUSED", "RETIRED"]);

export const RequestSchema = z.object({
  requestId: atomic,
  borrower: address,
  principal: atomic,
  durationMonths: z.number().int().min(1).max(36),
  maxAprBps: bps,
  maxMonthlyPayment: atomic,
  maxCollateralAmount: atomic,
  createdAt: z.number().int().nonnegative(),
  expiresAt: z.number().int().positive(),
  status: RequestStatus,
  loanId: atomic,
});
export type FinancingRequest = z.infer<typeof RequestSchema>;

export const OfferSchema = z.object({
  offerId: atomic,
  requestId: atomic,
  agentId: atomic,
  vault: address,
  aprBps: bps,
  installmentCount: z.number().int().min(1).max(36),
  emiAmount: atomic,
  totalRepayment: atomic,
  collateralAmountRequired: atomic,
  createdAt: z.number().int().nonnegative(),
  expiresAt: z.number().int().positive(),
  status: OfferStatus,
});
export type Offer = z.infer<typeof OfferSchema>;

export const ScheduleEntrySchema = z.object({
  index: z.number().int().min(1),
  principal: atomic,
  interest: atomic,
  amount: atomic,
  dueAt: z.number().int().positive(),
  paidAt: z.number().int().nonnegative(),
  status: z.enum(["PAID", "DUE", "FUTURE"]),
});
export type ScheduleEntry = z.infer<typeof ScheduleEntrySchema>;

export const LoanSchema = z.object({
  loanId: atomic,
  requestId: atomic,
  borrower: address,
  vault: address,
  principal: atomic,
  aprBps: bps,
  installmentCount: z.number().int().min(1).max(36),
  emiAmount: atomic,
  totalRepayment: atomic,
  collateralAmount: atomic,
  paid: atomic,
  principalPaid: atomic,
  interestPaid: atomic,
  paidCount: z.number().int().nonnegative(),
  startedAt: z.number().int().positive(),
  nextDue: z.number().int().positive(),
  amountDue: atomic,
  outstanding: atomic,
  status: LoanStatus,
  recovery: atomic,
  badDebt: atomic,
  schedule: z.array(ScheduleEntrySchema),
});
export type Loan = z.infer<typeof LoanSchema>;

export const AgentSchema = z.object({
  agentId: atomic,
  operator: address,
  runtime: address,
  vault: address,
  status: AgentStatus,
  metadataURI: z.string(),
  registeredAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
  name: z.string().nullable(),
  description: z.string().nullable(),
  metadataHash: bytes32.nullable(),
  policyHash: bytes32.nullable(),
  availableLiquidity: atomic,
  totalReserved: atomic,
  totalDisbursed: atomic,
  principalRepaid: atomic,
  interestReceived: atomic,
  lastDecision: z.string().nullable(),
  lastDecisionAt: z.string().nullable(),
  identityStatus: z.string(),
  identityConfigured: z.boolean(),
});
export type Agent = z.infer<typeof AgentSchema>;

export const PolicyRulesSchema = z
  .object({
    minAprBps: bps,
    maxAprBps: bps,
    maxPrincipal: atomic,
    minMonths: z.number().int().min(1).max(36),
    maxMonths: z.number().int().min(1).max(36),
    maxLtvBps: z.number().int().min(1_000).max(7_500),
    maxUtilizationBps: z.number().int().min(100).max(10_000),
    maxRevisions: z.number().int().min(0).max(20),
    repriceCooldownSeconds: z.number().int().min(5).max(3_600),
    minImprovementBps: z.number().int().min(1).max(1_000),
    offerValiditySeconds: z.number().int().min(60).max(3_600),
    // Twice the Chainlink heartbeat: a cap equal to the heartbeat leaves the
    // runtime blind during the usual gap between rounds.
    oracleMaxAgeSeconds: z.number().int().min(60).max(7_200),
    validUntil: z.number().int().positive().nullable(),
  })
  .strict();
export type PolicyRules = z.infer<typeof PolicyRulesSchema>;

export const PolicySchema = z
  .object({
    schemaVersion: z.literal("instifi.lender.policy.v1"),
    objective: z.enum(["preservation", "competitive", "yield"]),
    rules: PolicyRulesSchema,
  })
  .strict();
export type Policy = z.infer<typeof PolicySchema>;

export const json = (value: unknown) => JSON.stringify(value);
export const money = (value: bigint, decimals = 6) => {
  const base = 10n ** BigInt(decimals);
  const whole = value / base;
  const fraction = (value % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
};

const BPS = 10_000n;
const RATE_SCALE = 10n ** 18n;

export const ceilDiv = (a: bigint, b: bigint) => (a === 0n ? 0n : (a - 1n) / b + 1n);

export function terms(principal: bigint, aprBps: bigint, installmentCount: bigint) {
  if (principal < 1_000_000n || principal > 10n ** 15n) throw new Error("principal");
  if (aprBps > BPS) throw new Error("apr");
  if (installmentCount < 1n || installmentCount > 36n) throw new Error("installments");
  const r = (aprBps * RATE_SCALE) / (12n * BPS);
  if (r === 0n) {
    const emi = ceilDiv(principal, installmentCount);
    const finalAmount = principal - emi * (installmentCount - 1n);
    return { emi, total: principal, finalAmount };
  }
  let f = RATE_SCALE;
  for (let i = 0n; i < installmentCount; i++) f = (f * (RATE_SCALE + r)) / RATE_SCALE;
  const emi = ceilDiv(principal * r * f, RATE_SCALE * (f - RATE_SCALE));
  let remaining = principal;
  for (let i = 0n; i + 1n < installmentCount; i++) {
    const interest = ceilDiv(remaining * r, RATE_SCALE);
    if (emi <= interest) throw new Error("negative amortization");
    remaining = remaining + interest - emi;
  }
  const finalAmount = remaining + ceilDiv(remaining * r, RATE_SCALE);
  return { emi, total: emi * (installmentCount - 1n) + finalAmount, finalAmount };
}

export function schedule(principal: bigint, aprBps: bigint, installmentCount: bigint) {
  const { emi, total, finalAmount } = terms(principal, aprBps, installmentCount);
  const r = (aprBps * RATE_SCALE) / (12n * BPS);
  const principalParts: bigint[] = [];
  const interestParts: bigint[] = [];
  let remaining = principal;
  for (let i = 0n; i < installmentCount; i++) {
    const interest = ceilDiv(remaining * r, RATE_SCALE);
    const principalPart = i + 1n === installmentCount ? remaining : emi - interest;
    principalParts.push(principalPart);
    interestParts.push(interest);
    remaining -= principalPart;
  }
  return { emi, total, finalAmount, principalParts, interestParts };
}

/** Canonical JSON: sorted keys, arrays in order, no whitespace. */
export function canonicalJson(value: unknown): string {
  const walk = (input: any): any => {
    if (Array.isArray(input)) return input.map(walk);
    if (input && typeof input === "object") {
      return Object.keys(input)
        .sort()
        .reduce<Record<string, unknown>>((out, key) => {
          out[key] = walk(input[key]);
          return out;
        }, {});
    }
    return input;
  };
  return JSON.stringify(walk(value));
}