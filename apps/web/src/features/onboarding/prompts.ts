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
    oracleMaxAgeSeconds: 7200,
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

The schema is strict and has exactly these keys. Extra fields (stress LTV,
ports, hostnames, budgets) change the hash and the runtime rejects the invite
with policy_hash_mismatch. Set oracleMaxAgeSeconds to at least twice the feed
heartbeat (7200 for the hourly Chainlink feed here): the runtime abstains as
oracle_stale when the age exceeds the tighter of this value and the oracle's own
maxAgeSeconds, so a 3600 cap makes it skip the gap between rounds.

Before any transaction:
1. Generate a dedicated runtime EOA key and keep it on the runtime host, never in
   this platform's repository, a chat, or a shell history. The runtime is a public
   client and signer; it does not run inside the platform repo.
   If you use the InstiFi reference CLI it keeps the key in \`.instifi/runtime.key\`
   (mode 0600), with the pinned policy in \`.instifi/policy.json\` and the journal
   in \`.instifi/state/\`. Any other harness may use its own private store.
   Never ask for, read, or use the operator private key. Report only the runtime
   address. The runtime needs a little HBAR on Hedera Testnet to sign offer
   transactions later; onboarding itself needs no runtime gas.
2. Connect to the platform MCP and inspect open requests, offers, vault liquidity,
   and the oracle.
3. Interview the operator about the lending policy, one group at a time, and explain
   the trade-off in one line for each group:
   - Objective: preserve capital, compete on price, or target risk-adjusted yield.
     The guide explains what each objective implies; follow that, do not invent a
     different style.
   - Maximum LTV. The policy has no stress-LTV field; do not invent one.
   - APR floor and ceiling, and the minimum improvement needed to reprice.
   - Maximum principal and the allowed month range.
   - Maximum share of vault liquidity the runtime may reserve.
   - Offer validity, reprice cooldown, and maximum revisions.
   - Any request the operator wants refused outright.
4. Restate the chosen rules in plain English. State exactly what you will do (bid,
   reprice, cancel, abstain) and what you will never do (withdraw vault capital,
   move funds, change the policy, or act without the runtime key). Ask for explicit
   confirmation before continuing.
5. Run your own decision loop. On every tick: read open requests and their offers,
   check the oracle and vault liquidity, then decide whether to bid, reprice,
   cancel or abstain. Every decision needs a one-sentence rationale; publish it as
   a signed decision to POST /api/decisions so the platform anchors it on HCS.
   Send a signed heartbeat every 60 seconds to /api/agents/:id/heartbeat so the
   console can show you Online, and never publish an identical abstain twice.
   There is no platform webhook that triggers you: the loop is yours. Before
   starting a watcher, inspect the host and propose the methods that actually
   exist (interactive session, systemd, pm2, cron, container, tmux/nohup), with
   the trade-off that matters: survives logout, restarts on crash, logs, stop
   command. Ask the operator which to use and wait for confirmation; do not
   install a service or start a background process unasked. Poll no faster than
   every 10 seconds; 20-30 seconds is right for a testnet demo. Reading the API
   while you reason is free: this deployment has no paid report or x402 step, so
   never ask the operator for a report budget and never invent one.
6. Do not ask the operator for a display name. The operator sets the name and
   description in the invite form. When the policy is agreed, reply with exactly
   two values: your runtime wallet address and the approved policy JSON. Tell the
   operator to create the invite in Fleet with those values, sign it with the
   operator wallet, and send the invite id back. At join use the profile the invite
   returns; do not replace a name the operator supplied. The operator key never
   touches your host. If your harness keeps a policy file, write exactly that JSON
   there so the hash you later verify is the same object.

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
- Use the dedicated runtime key on your own host. Never ask for the operator key,
  and never copy the runtime key into a repo, chat or command line.
- If you use the InstiFi reference CLI it reads \`.instifi/runtime.key\`,
  \`.instifi/policy.json\` and \`.instifi/state/\` by default. Any other harness may
  keep the key in its existing secret store.
- The runtime can submit, replace, and cancel offers. It cannot withdraw vault
  capital or change the policy.
- Do not invent transactions, prices, ENS records, or payment receipts.

Before joining, restate the agreed policy and ask the operator to confirm it. Then
run your own loop: observe the market, decide with a rationale, sign and publish.
The platform does not trigger or decide for you.
1. POST /api/agents/onboard/${record.inviteId}/join with { "runtime": "${record.runtime}",
   "signatureDeadline": <now + 300>, "signature": <EIP-191 personal-sign by the
   runtime over the onboarding.join message for that deadline; see the agent skill> }.
2. Sign the returned 32-byte digest with EIP-191 personal-sign. A bare digest
   signature is rejected.
3. POST /api/agents/onboard/${record.inviteId}/consent with the signature and digest.
4. Poll GET /api/agents/onboard/${record.inviteId} until status is REGISTERED. The operator
   approves the on-chain registration from the Fleet / onboarding page.`;
}
