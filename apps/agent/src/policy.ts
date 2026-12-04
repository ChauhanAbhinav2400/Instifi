import { keccak256, stringToHex } from "viem";
import { z } from "zod";
import { atomic, bps, canonicalJson } from "../../../packages/protocol/src/index.ts";
import type { Hex, Policy, PolicyHashInput } from "./types.ts";
export { canonicalJson };
export class PolicyError extends Error {
  readonly code: "invalid_policy" | "policy_bounds";
  readonly issues: string[];
  constructor(code: PolicyError["code"], issues: string[]) {
    super(issues.join("; "));
    this.name = "PolicyError";
    this.code = code;
    this.issues = issues;
  }
}
const months = z.number().int().min(1).max(36);
export const PolicyRulesSchema = z
  .object({
    minAprBps: bps,
    maxAprBps: bps,
    maxPrincipal: atomic,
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
    throw new PolicyError(
      "invalid_policy",
      parsed.error.issues.map((issue) => {
        const path = issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
        return `${path}${issue.message}`;
      }),
    );
  }
  const policy = parsed.data as Policy;
  assertPolicyBounds(policy);
  return policy;
}
/** Cross-field invariants that a field schema cannot express. */
export function assertPolicyBounds(policy: Policy): void {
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
    throw new PolicyError("policy_bounds", issues);
  }
  if (principal <= 0n) issues.push("maxPrincipal must be positive");
  if (principal > 10n ** 15n) issues.push("maxPrincipal exceeds the marketplace maximum");
  if (issues.length > 0) throw new PolicyError("policy_bounds", issues);
}
export function policyHashInput(policy: Policy): PolicyHashInput {
  return { schemaVersion: policy.schemaVersion, objective: policy.objective, rules: policy.rules };
}
/** Rules-only hash. Watcher settings, URLs and identities are deliberately excluded. */
export function policyHash(policy: Policy): Hex {
  return keccak256(stringToHex(canonicalJson(policyHashInput(policy))));
}
