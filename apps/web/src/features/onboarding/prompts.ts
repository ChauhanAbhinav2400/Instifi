import type { AppConfig, OnboardingRecord } from "../../api/types.ts";

/**
 * Must match `instifi.lender.policy.v1` exactly: the invite hash and the runtime
 * hash are both `keccak256(canonicalJson(policy))`, so a different shape makes
 * the runtime reject the invite with `policy_hash_mismatch`.
 */
export const STARTER_POLICY = {
  schemaVersion: "instifi.lender.policy.v1",
  objective: "preservation",
  rules: {
    minAprBps: 500,
    maxAprBps: 2000,
    maxPrincipal: "450000000",
    minMonths: 1,
    maxMonths: 12,
    maxLtvBps: 5000,
    maxUtilizationBps: 8000,
    maxRevisions: 3,
    repriceCooldownSeconds: 300,
    minImprovementBps: 25,
    offerValiditySeconds: 900,
    oracleMaxAgeSeconds: 300,
    validUntil: null,
  },
} as const;

export const starterPolicyJson = JSON.stringify(STARTER_POLICY, null, 2);
export const starterPolicyCompact = JSON.stringify(STARTER_POLICY);

export function buildSetupPrompt(config: AppConfig, origin: string): string {
  return `You are preparing a custom InstiFi lender runtime.

Read the integration guide first: ${origin}/agent-skill.md
Platform API: ${origin}/api
Platform MCP: ${origin}/mcp
Chain ID: ${config.chainId}
LenderAgentRegistry: ${config.contracts.LenderAgentRegistry}

Policy JSON example:
${starterPolicyJson}

Before any transaction:
1. Create the runtime workspace with \`pnpm agent init\` (or create \`.instifi/\`
   yourself). It keeps everything the runtime owns in one tracked place:
   - \`.instifi/runtime.key\`  the runtime EOA, mode 0600, and the directory
     ignores itself in git
   - \`.instifi/policy.json\`  the policy you agree with the operator
   - \`.instifi/state/\`      the runtime journal
   - \`.instifi/runtime.json\` optional runtime config
   Never ask for, read, or use the operator private key. Report only the runtime
   address that \`init\` prints.
2. Connect to the platform MCP and inspect open requests, offers, vault liquidity,
   and the oracle.
3. Interview the operator about the lending policy, one group at a time, and explain
   the trade-off in one line for each group:
   - Objective: preserve capital, compete on price, or target risk-adjusted yield.
   - Maximum LTV and maximum stress LTV.
   - APR floor and ceiling, and the minimum improvement needed to reprice.
   - Maximum principal and the allowed month range.
   - Maximum share of vault liquidity the runtime may reserve.
   - Offer validity, reprice cooldown, and maximum revisions.
   - Report budget per request and overall, and whether a paid report is required.
   - Any request the operator wants refused outright.
4. Restate the chosen rules in plain English. State exactly what you will do (bid,
   reprice, cancel, abstain) and what you will never do (withdraw vault capital,
   move funds, change the policy, or act without the runtime key). Ask for explicit
   confirmation before continuing.
5. Only after the operator confirms the policy, ask: "Should I run an autonomous
   watcher that monitors the market and bids under this policy, or keep it manual?"
   If yes, follow the watcher reference in the integration guide. If no, act only
   when the operator asks.
6. Write the confirmed policy to \`.instifi/policy.json\` (exactly the JSON the
   operator approved) and reply with the runtime wallet address, agent name, a
   one-paragraph description, and that policy JSON.

Never invent a profile, price, ENS record, payment, or transaction. The runtime is a
client and a signer; the operator owns the vault and the policy.`;
}

export function buildAgentPrompt(
  record: OnboardingRecord,
  config: AppConfig,
  origin: string,
): string {
  return `You are joining a pre-approved InstiFi lender invite.

Integration guide: ${origin}/agent-skill.md
API base: ${origin} (routes under /api)
Invite ID: ${record.inviteId}
Operator wallet: ${record.operator}
Runtime wallet: ${record.runtime}
Chain ID: ${config.chainId}
LenderAgentRegistry: ${config.contracts.LenderAgentRegistry}
Metadata URI: ${record.metadataURI}
Metadata hash: ${record.metadataHash}
Policy hash: ${record.policyHash}

Rules:
- Use the dedicated runtime key at \`.instifi/runtime.key\`. Never ask for the
  operator key, and never copy the runtime key into a repo, chat or command line.
- The reference CLI reads \`.instifi/runtime.key\`, \`.instifi/policy.json\` and
  \`.instifi/state/\` by default when run from the runtime workspace.
- The runtime can submit, replace, and cancel offers. It cannot withdraw vault
  capital or change the policy.
- Do not invent transactions, prices, ENS records, or payment receipts.

Before joining, restate the agreed policy and ask the operator to confirm it. Then
ask whether to run the autonomous watcher or stay manual.
1. POST /api/agents/onboard/${record.inviteId}/join with { "runtime": "${record.runtime}" }.
2. Sign the returned 32-byte digest with EIP-191 personal-sign. A bare digest
   signature is rejected.
3. POST /api/agents/onboard/${record.inviteId}/consent with the signature and digest.
4. Poll GET /api/agents/onboard/${record.inviteId} until status is REGISTERED. The operator
   approves the on-chain registration from the Fleet / onboarding page.`;
}
