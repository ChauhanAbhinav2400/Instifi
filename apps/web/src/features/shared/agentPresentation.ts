import type { AgentSummary, IdentityStatus, VaultAccounting } from "../../api/types.ts";
import type { BadgeTone } from "../../ui/Badge.tsx";

export const PROFILE_FALLBACK = "Profile not published";

export function agentName(agent: AgentSummary | null | undefined): string {
  if (agent?.identity.status === 'VERIFIED' && agent.identity.ensName) return agent.identity.ensName;
  const name = agent?.profile?.name?.trim();
  return name ? name : PROFILE_FALLBACK;
}

export function agentDescription(agent: AgentSummary | null | undefined): string {
  const description = agent?.profile?.description?.trim();
  return description ? description : "No public description.";
}

export function identityCopy(identity: AgentSummary["identity"] | null | undefined): {
  label: string;
  body: string;
  tone: BadgeTone;
} {
  const status: IdentityStatus = identity?.status ?? "NOT_CONFIGURED";
  switch (status) {
    case "NOT_CONFIGURED":
      return {
        label: "Not configured",
        body: "Identity verification is not configured on this deployment.",
        tone: "warning",
      };
    case "FAILED":
    case "MISMATCH":
    case "REVOKED":
    case "STALE":
    case "RESOLUTION_ERROR":
      return {
        label: status.replaceAll('_', ' '),
        body: identity?.reason || "Identity verification requires a refresh.",
        tone: "danger",
      };
    case "VERIFIED":
      return {
        label: "Verified",
        body: identity?.ensName?.trim() ? identity.ensName : "Verified identity.",
        tone: "success",
      };
    case "UNVERIFIED":
    default:
      return {
        label: "Not verified",
        body: "This agent has no verified identity record.",
        tone: "neutral",
      };
  }
}

export function lastDecisionCopy(agent: AgentSummary | null | undefined): string {
  const decision = agent?.lastDecision;
  if (!decision) return "No signed decision yet.";
  const rationale = decision.rationale?.trim();
  if (rationale) return rationale;
  return decision.requestId
    ? `${decision.action} on request #${decision.requestId}`
    : `Signed decision: ${decision.action}`;
}

export function sumAtomic(values: Array<string | null | undefined>): bigint {
  let total = 0n;
  for (const value of values) {
    if (!value) continue;
    try {
      total += BigInt(value);
    } catch {
      /* ignore malformed projections rather than inventing a total */
    }
  }
  return total;
}

export function vaultValue(accounting: VaultAccounting | null | undefined, key: keyof VaultAccounting): string {
  return accounting?.[key] ?? "0";
}
