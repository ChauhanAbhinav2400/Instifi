import { keccak256, stringToHex } from "viem";
import { z } from "zod";
import type { Hex, Policy, PolicyHashInput } from "./types.ts";

export class PolicyError extends Error {
  readonly code: "invalid_policy" | "policy_bounds";
  readonly issues: string[];

  constructor(code: "invalid_policy" | "policy_bounds", issues: string[]) {
    super(issues.join("; "));
    this.name = "PolicyError";
    this.code = code;
    this.issues = issues;
  }
}

const decimal = z
  .string()
  .max(78)
  .regex(/^(0|[1-9][0-9]*)$/, "must be a decimal string of base units");

const bps = z.number().int().min(0).max(10_000);
const months = z.number().int().min(1).max(36);

export const PolicyRulesSchema = z
  .object({
    minAprBps: bps,
    maxAprBps: bps,
    maxPrincipal: decimal,
    minMonths: months,
    maxMonths: months,
    maxLtvBps: z.number().int().min(1_000).max(7_500),
    maxUtilizationBps: z.number().int().min(100).max(10_000),
    maxRevisions: z.number().int().min(0).max(20),
    repriceCooldownSeconds: z.number().int().min(5).max(3_600),
    minImprovementBps: z.number().int().min(1).max(1_000),
    offerValiditySeconds: z.number().int().min(60).max(3_600),
    oracleMaxAgeSeconds: z.number().int().min(60).max(3_600),
    validUntil: z.number().int().positive().nullable(),
  })
  .strict();

export const PolicySchema = z
  .object({
    schemaVersion: z.literal("instifi.lender.policy.v1"),
    objective: z.enum(["preservation", "competitive", "yield"]),
    rules: PolicyRulesSchema,
  })
  .strict();

export function parsePolicy(input: unknown): Policy {
  const parsed = PolicySchema.safeParse(input);
  if (!parsed.success) {
    throw new PolicyError("invalid_policy", formatIssues(parsed.error.issues));
  }
  const policy = parsed.data as Policy;
  assertPolicyBounds(policy);
  return policy;
}

/**
 * Checks the cross-field invariants that JSON Schema cannot express. Every
 * bound is validated here so a typo cannot silently widen the policy.
 */
export function assertPolicyBounds(policy: Policy): void {
  const issues = policyBoundIssues(policy);
  if (issues.length > 0) throw new PolicyError("policy_bounds", issues);
}

export function policyBoundIssues(policy: Policy): string[] {
  const issues: string[] = [];
  const r = policy.rules;

  if (r.minAprBps > r.maxAprBps) issues.push("minAprBps must be <= maxAprBps");
  if (r.minMonths > r.maxMonths) issues.push("minMonths must be <= maxMonths");
  if (r.maxLtvBps > 7_500) issues.push("maxLtvBps must be <= 7500");
  if (r.maxUtilizationBps > 10_000) issues.push("maxUtilizationBps must be <= 10000");

  let principal: bigint;
  try {
    principal = BigInt(r.maxPrincipal);
  } catch {
    issues.push("maxPrincipal must be a decimal string");
    return issues;
  }
  if (principal <= 0n) issues.push("maxPrincipal must be positive");
  if (principal > 10n ** 15n) issues.push("maxPrincipal exceeds the marketplace maximum");

  return issues;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

function canonicalize(value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) {
    return value.map((item) => (item === undefined ? null : canonicalize(item)));
  }
  if (value && typeof value === "object") {
    const source = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      const child = source[key];
      if (child === undefined) continue;
      out[key] = canonicalize(child);
    }
    return out;
  }
  return value;
}

export function policyHashInput(policy: Policy): PolicyHashInput {
  return {
    schemaVersion: policy.schemaVersion,
    objective: policy.objective,
    rules: policy.rules,
  };
}

/**
 * Rules-only hash. Watcher settings, URLs, log level, state paths, and
 * identities are deliberately outside the input.
 */
export function policyHash(policy: Policy): Hex {
  return keccak256(stringToHex(canonicalJson(policyHashInput(policy))));
}

export function isPolicyExpired(policy: Policy, chainTime: number): boolean {
  return policy.rules.validUntil !== null && policy.rules.validUntil <= chainTime;
}

function formatIssues(issues: readonly z.ZodIssue[]): string[] {
  return issues.map((issue) => {
    const path = issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
    return `${path}${issue.message}`;
  });
}