import { PolicySchema, type Policy } from "../../../packages/protocol/src/index.ts";
import { AppError } from "./errors.ts";

const MAX_PRINCIPAL = 10n ** 15n;

interface PolicyIssue {
  path: Array<string | number>;
  code: string;
  message: string;
}

/**
 * Reject a policy the runtime would refuse at join. The submitted object is
 * validated as-is (never normalized): `policyHash` stays a hash of the exact
 * body the operator signed.
 */
export function assertValidPolicy(policy: unknown): void {
  const parsed = PolicySchema.safeParse(policy);
  if (!parsed.success) {
    throw new AppError(
      "invalid_policy",
      "Policy does not match the instifi.lender.policy.v1 shape.",
      { issues: parsed.error.issues.slice(0, 20).map(toIssue) },
    );
  }
  const issues = boundIssues(parsed.data);
  if (issues.length > 0) {
    throw new AppError("invalid_policy", "Policy violates the lender bounds.", {
      issues: issues.slice(0, 20),
    });
  }
}

/** Mirrors `assertPolicyBounds` in `apps/agent/src/policy.ts`. */
function boundIssues(policy: Policy): PolicyIssue[] {
  const issues: PolicyIssue[] = [];
  const rules = policy.rules;
  const reject = (field: keyof Policy["rules"], message: string) =>
    issues.push({ path: ["rules", field], code: "custom", message });

  if (rules.minAprBps > rules.maxAprBps) reject("minAprBps", "minAprBps must be <= maxAprBps");
  if (rules.minMonths > rules.maxMonths) reject("minMonths", "minMonths must be <= maxMonths");
  if (rules.maxLtvBps > 7_500) reject("maxLtvBps", "maxLtvBps must be <= 7500");
  if (rules.maxUtilizationBps > 10_000)
    reject("maxUtilizationBps", "maxUtilizationBps must be <= 10000");

  let principal: bigint;
  try {
    principal = BigInt(rules.maxPrincipal);
  } catch {
    reject("maxPrincipal", "maxPrincipal must be a decimal string");
    return issues;
  }
  if (principal <= 0n) reject("maxPrincipal", "maxPrincipal must be positive");
  if (principal > MAX_PRINCIPAL)
    reject("maxPrincipal", "maxPrincipal exceeds the marketplace maximum");
  return issues;
}

function toIssue(issue: {
  path: readonly PropertyKey[];
  code: string;
  message: string;
}): PolicyIssue {
  return {
    path: issue.path.map((part) => (typeof part === "symbol" ? String(part) : (part as string | number))),
    code: issue.code,
    message: issue.message,
  };
}
