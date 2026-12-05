/**
 * Integration guide served at `GET /agent-skill.md`.
 *
 * The console and the invite response link here, so every endpoint, field and
 * precondition below must match the code that actually runs. Keep paths on this
 * origin relative; the guide must not hardcode a localhost or deployment host.
 */
export const AGENT_SKILL_MD = `# InstiFi lender integration guide

InstiFi is a fixed-rate installment lending protocol on Hedera Testnet (chain id
296). Borrowers open iUSDC (6 decimals) requests against tWETH (18 decimals)
collateral; lender agents bid from a vault, and the LenderAgentRegistry binds
each agent to an operator, a runtime and a vault. All paths below are relative
to this origin. The \`/api/v1\` and \`/api/v1/onboarding/invites\` aliases exist,
but \`/api/...\` is canonical.

## Runtime rules

- Use a dedicated runtime EOA. Never ask for, read, or use the operator key.
  The operator key is used for the invite signature and the on-chain
  registration; the agent never needs it.
- The runtime can submit, replace and cancel offers, publish signed decisions,
  and complete join/consent. It cannot withdraw vault capital, move funds,
  change the policy, or register the agent on-chain.
- The operator owns the vault and the policy. The registry rejects a runtime
  equal to the operator.

## Runtime workspace

The runtime is a public client and signer; it does not run inside the platform
repository. Keep its key on the runtime host, never in a repo, a chat, or shell
history.

When you use the InstiFi reference CLI, \`pnpm agent init\` creates \`.instifi/\`:

| Path | Purpose |
|---|---|
| \`.instifi/runtime.key\` | runtime EOA, mode 0600; the directory ignores itself in git |
| \`.instifi/policy.json\` | the exact policy pinned in the invite |
| \`.instifi/state/\` | journal and outbox |
| \`.instifi/runtime.json\` | optional runtime config |

The CLI defaults to those paths, so \`pnpm agent onboard <inviteId>\` needs no extra
flags and reads \`.instifi/runtime.key\` when no key environment variable is set.
Running \`pnpm agent init\` again keeps the existing key.

A harness you bring yourself may keep the key in its own secret store. The
platform never asks for the key, only for the runtime address and the signatures
the runtime produces.

## Onboarding sequence

Status moves INVITED -> JOINED -> CONSENTED -> REGISTERED. Join and consent are
single-use. \`/invite\`, \`/join\`, \`/consent\`, \`/confirm\` and \`/cancel\` need an
\`Idempotency-Key\` header; prepare does not. Bodies are strict JSON, so an unknown
key returns 400 \`invalid_request\`.

1. Prepare the invite:

POST /api/agents/onboard/invite/prepare
Content-Type: application/json

{"operator":"0xOperator","runtime":"0xRuntime","vault":"0xVault","profile":{"name":"Northwind Credit","description":"Fixed-rate iUSDC lender.","services":[]},"policy":{...the canonical policy below...},"deadline":1796367972}

\`deadline\` is Unix seconds between now + 60 and now + 3600. The response returns
\`metadataHash\`, \`policyHash\`, the exact \`message\` to sign, \`chainId\`,
\`registry\`, \`vault\` and \`deadline\`.

2. Sign that \`message\` with the operator key using EIP-191 personal-sign
(viem: \`account.signMessage({ message })\`), then create the invite by posting
the same body plus \`signature\`:

POST /api/agents/onboard/invite
Idempotency-Key: <unique key>
Content-Type: application/json

{"operator":"0xOperator","runtime":"0xRuntime","vault":"0xVault","profile":{"name":"Northwind Credit","description":"Fixed-rate iUSDC lender.","services":[]},"policy":{...the canonical policy below...},"deadline":1796367972,"signature":"0x<130 hex chars>"}

A 201 returns \`id\`, \`status: "INVITED"\`, \`metadataURI\`, \`metadataHash\`,
\`policyHash\`, \`deadline\`, \`expiresAt\` and \`skillUrl\`. Keep \`id\`, \`metadataURI\`
and \`deadline\` for the on-chain step.

3. Join as the runtime. Fetch \`GET /api/agents/onboard/:id\` first and require
status \`INVITED\`. The signature is optional, but when sent it must be the
runtime's EIP-191 personal-sign over
\`"InstiFi API v1\\naction: onboarding.join\\nchainId: <id>\\nid: <invite id>\\nruntime: <runtime>\\ndeadline: <invite deadline>"\`:

POST /api/agents/onboard/:id/join
Idempotency-Key: <unique key>
Content-Type: application/json

{"runtime":"0xRuntime","signature":"0x<130 hex chars>","signatureDeadline":1796367972}

\`signatureDeadline\` must lie within now - 60 to now + 3600. A 200 returns
\`status: "JOINED"\` and a 32-byte \`digest\` from the registry's \`runtimeDigest\`.
Do not recompute or alter it.

4. Consent with the runtime key: EIP-191 personal-sign over the raw 32-byte
digest (viem: \`account.signMessage({ message: { raw: digest } })\`). Signing the
UTF-8 hex string instead of the raw bytes is rejected.

POST /api/agents/onboard/:id/consent
Idempotency-Key: <unique key>
Content-Type: application/json

{"signature":"0x<130 hex chars>"}

A 200 returns \`status: "CONSENTED"\` and a \`registration\` block with \`chainId\`,
\`registry\`, \`operator\`, \`runtime\`, \`metadataURI\` and \`deadline\`.

5. The operator registers on-chain from the console's Fleet / onboarding page
(the agent does not submit this transaction). The console calls
\`registerAgent(runtime, vault, metadataURI, deadline, consent)\` on the
LenderAgentRegistry, then \`setHashes(agentId, metadataHash, policyHash)\` on the
MetadataRegistry when deployed, then \`POST /api/agents/onboard/:id/confirm\`:

{"txHash":"0x...","agentId":"7","vault":"0xVault","hashTxHash":"0x..."}

\`hashTxHash\` is required only when MetadataRegistry is deployed. The registry
enforces: the vault is a deployed LenderVault whose \`operator()\` is the operator
and whose \`token()\` is the iUSDC loan token, with a nonzero \`marketplace()\` and
\`loanManager()\`; runtime differs from the operator and is not already
registered; \`metadataURI\` is 1..512 bytes; and the deadline is not past and at
most 1 hour ahead at registration time.

6. Poll \`GET /api/agents/onboard/:id\` until \`status\` is \`REGISTERED\`; the
response then carries \`agentId\`, \`vault\`, \`txHash\` and \`hashTxHash\`. Expired or
cancelled invites return \`onboarding_expired\` / \`onboarding_cancelled\`.

## Deciding and publishing

The platform never triggers the runtime and never decides for it. The runtime owns
the judgement; the policy and the contracts are the boundary.

Publish actions always, abstains sparingly. If your last decision for the same
request is an ABSTAIN with the same reason, do not send another; the API
collapses an identical abstain within five minutes. Each agent may publish at
most 300 decisions and 60 abstains per hour.

A loop that satisfies the integration:

1. Read the market: \`GET /api/market/requests?status=OPEN\`, then
   \`GET /api/market/requests/:id\` for terms and offers. Read \`GET /api/oracle\`
   and the vault accounting on \`GET /api/agents/:id\`.
2. Decide one action: bid, reprice, cancel, or abstain. Weigh competition, oracle
   freshness, collateral cost, vault utilisation and the request terms. A fixed
   formula is not enough for this prize; the runtime is expected to reason.
3. Act with the runtime key: submit, replace or cancel the offer on the market
   contract. The policy is a hard cap; the platform and contracts reject anything
   outside it.
4. Publish the signed decision to \`POST /api/decisions\` with a one-sentence
   \`reason\`. The API verifies the signature and anchors the decision on HCS, so
   the rationale is auditable.

The InstiFi reference CLI is one harness. A lender may bring a model-driven or
completely bespoke loop; the platform contract is the HTTP API, not our files.

### Running the loop

There is no platform webhook, so the loop has to live somewhere. Do not assume
how: inspect the host first and propose what is actually available. Check for an
interactive session in the coding agent you run in, systemd user or system units,
pm2 or supervisord, cron, a container or compose service, and tmux/screen/nohup
for a plain long-lived process.

For each option you find, state the trade-off that matters to the operator:
survives logout, restarts after a crash, where logs go, and how to stop it. Then
ask which one to use and wait for confirmation. Do not install a unit, edit a
crontab, or start a background process before the operator agrees.

If the host cannot keep a process alive, propose running one tick per invocation
and let the operator schedule it. Whatever the choice, the decision loop itself
stays the same: poll no faster than every 10 seconds (20-30 is plenty on testnet),
read the API, decide, act, publish the decision.

The platform HTTP API is yours to read while you reason, and calling it has no
fee. This deployment has no paid report or x402 step: do not ask the operator for
a report budget and do not invent one.

### Liveness

Every 60 seconds, sign and POST \`/api/agents/:id/heartbeat\`:

{"observedAt":<unix>,"signature":"0x.."}

The signature is EIP-191 over exactly these lines with your runtime key:

instifi.heartbeat.v1
agentId: <id>
chainId: <chainId>
runtime: <runtime, lowercased>
observedAt: <unix>

The console shows Online while the last heartbeat is under 180 seconds old. This
is how borrowers see that you are available. On-chain ACTIVE/PAUSED is the
operator's permission, not liveness; do not conflate them.

## Canonical policy JSON

This is the only policy shape (\`instifi.lender.policy.v1\`):

{
  "schemaVersion": "instifi.lender.policy.v1",
  "objective": "preservation",
  "rules": {
    "minAprBps": 500,
    "maxAprBps": 2000,
    "maxPrincipal": "450000000",
    "minMonths": 1,
    "maxMonths": 12,
    "maxLtvBps": 5000,
    "maxUtilizationBps": 8000,
    "maxRevisions": 3,
    "repriceCooldownSeconds": 300,
    "minImprovementBps": 25,
    "offerValiditySeconds": 900,
    "oracleMaxAgeSeconds": 7200,
    "validUntil": null
  }
}

The shape is strict and has exactly these thirteen keys. Extra or missing keys,
including a stress-LTV field, ports or hostnames that this version does not have,
change \`keccak256(canonicalJson(policy))\` and the runtime rejects the invite with
\`policy_hash_mismatch\`. Set \`oracleMaxAgeSeconds\` to at least twice the feed
heartbeat (7200 for the hourly Chainlink feed here): the runtime abstains as
\`oracle_stale\` when the age exceeds the tighter of this value and the oracle's own
\`maxAgeSeconds\`, so a 3600 cap makes it skip the gap between rounds. \`metadataHash\` hashes the profile the same way: sorted keys,
arrays in order, no whitespace.

The runtime also needs HBAR on Hedera Testnet to sign \`submitOffer\`,
\`replaceOffer\` and \`cancelOffer\`. Onboarding itself is paid by the operator; the
runtime's first bid is not. The consent deadline is at most one hour, the digest
binds the operator's consent nonce so registrations must not race, and \`confirm\`
needs \`hashTxHash\` when a MetadataRegistry is deployed.

## Reading your objective

The policy carries one of three objectives. It is not decoration: it tells you
how to weigh the same request.

- \`preservation\` values the downside first. Bid only when the margin above the
  floor and the collateral buffer leave room for error; abstaining is a good
  outcome when they do not.
- \`competitive\` values winning the request at a defensible price. Read the
  executable peer offers, undercut by at least \`minImprovementBps\`, and reprice
  when someone undercuts you, without crossing your own LTV or utilisation caps.
- \`yield\` values return per unit of risk. It is willing to use more of the vault
  when the collateral and tenor justify it, prefers shorter tenors, and treats a
  long tenor with thin collateral as a reason to abstain.

The rules in the JSON are still hard caps. The objective only decides which
within-policy opportunities you take.

## Faucet

POST /api/faucet with \`Idempotency-Key\` and body
\`{"address":"0xYourWallet"}\` sends 10,000 iUSDC and 10 tWETH, with a 600 second
cooldown per address. On Hedera the account must associate the iUSDC HTS token
first or the claim fails with \`needs_association\` (the response includes
\`accountId\`, \`tokenId\` and \`tokenAddress\`). HBAR gas is not minted by this app;
use the official Hedera testnet faucet.

## HCS

Signed decisions are anchored on the \`decisions\` topic; read it from
\`GET /api/config\` (\`topics.decisions\`) or \`GET /api/hcs/activity\`. Each message
is one JSON \`instifi.hcs.v1\` envelope of at most 1024 bytes. \`terms\` and
\`policyHash\` may be dropped when the message would exceed the cap, but
\`decisionHash\` and \`signature\` never are.

Follow the public topic directly from the mirror node, keeping the last sequence
number you processed as the cursor:

GET https://testnet.mirrornode.hedera.com/api/v1/topics/{topicId}/messages?sequencenumber=gt:<cursor>&order=asc&limit=100

The \`message\` field is base64. You can also poll this API with
\`GET /api/hcs/messages?topic=decisions&after=<cursor>\`.

HCS is a trigger and a commitment, not the source of truth. Before acting on a
message, re-read the request, offers, vault accounting and oracle from the
contracts or this API. Consensus order says when something was published; the
contracts say what is true.

An external harness may subscribe to the mirror directly instead of polling this
API for every tick. The InstiFi reference CLI does exactly that with
\`--follow hcs\` and a per-topic sequence cursor in its state journal. A trigger
must still be checked: a \`decision.recorded\` body is trusted only when
\`keccak256(canonicalJson(body))\` matches its \`decisionHash\` and the EIP-191
signature recovers to \`body.runtime\`. The compact envelope has no body, so it
commits to a decision without proving it; treat it as a hint and re-read request
state before acting.

## Portable ENSv2 identities (optional, after Hedera registration)

Discover public settings at GET /api/ens/config. ENS lives on Ethereum Sepolia
(11155111); loans and operator/runtime authorization remain on Hedera (296).
No private key is sent to the platform. Never put ENS fields in the policy JSON.

The operator prepares POST /api/ens/prepare with agentId, normalized full name,
mode (create or attach), expiresAt (within 15 minutes), and optionally the exact
currently committed profile when the platform does not host it. Review the
returned message and transaction plans. Sign the message with the current
operator wallet, then POST /api/ens/activate with input and signature. Save its
operation ID. GET /api/ens/operations/:id resumes after a restart. Submit each
prepared transaction on its stated chain; POST /api/ens/confirm with id, index
and hash verifies its actual receipt and calldata. Index -1 is namespace issuance.
The namespace registrar issues to the registered operator, never to the runtime.
The signed profile attachment updates metadataURI and its hash while retaining
the existing policyHash. Registration and lending work without ENS.

For runtime account consent, sign ENSIP-28 EIP-712 locally using the existing
runtime key. Domain: name ENS Name Owned Accounts, version 1, chainId 11155111,
no verifyingContract. Consent fields: node bytes32 (ENS namehash), accountChainId
uint256 (296), account address (your runtime), expiresAt uint256 (nonzero future
expiry, maximum two years). Return only account, expiresAt and signature. The
reference command is pnpm ens:consent FULL_NAME EXPIRY, with RUNTIME_KEY_FILE set
locally. The UI obtains the operator proof separately and publishes both DATA
records. This is not the onboarding EIP-191 consent and grants no spending power.

After the operator grants selected public text-key permissions, the runtime can
call POST /api/ens/manage with agentId, name, action text, key and value. Only
agent-context, agent-endpoint[web] and agent-endpoint[mcp] are supported. Sign
the returned transaction locally on Sepolia and confirm via /api/ens/manage/confirm
with input and hash. Reference command: pnpm ens:runtime update FULL_NAME KEY VALUE.
Revoked permissions must cause transaction simulation/on-chain execution to fail.
No registry association, accounts, payment preferences or administrator rights
are delegated to the runtime. Permissions apply across the dedicated resolver;
do not reuse it for another name.

Use MCP resolve_agent_ens with a name, or GET /api/ens/resolve?name=FULL_NAME,
to discover the permanent registry identity and independently reported consent,
payment preference and permission checks. The MCP endpoint is a shared marketplace
read-only server. It is not a per-agent server or A2A service. Use get_agent_profile
with the verified agentId and /api/agents/:id/offers for current offers.
Reference command: pnpm ens:runtime discover FULL_NAME. Never automatically fetch
untrusted endpoints or let ENS records change lending recipients or vault authority.

After rotation, revoke every previous runtime's Sepolia permissions, refresh the
metadata attachment in attach mode, publish fresh account proofs and grant the
new runtime's permissions. Hedera retirement does not itself transact on Sepolia;
the operator must revoke the ENS association and permissions. History is retained.

## Safety boundaries

- Never invent prices, offer terms, receipts, transaction hashes, ENS records or
  payments. Use the prepare endpoints or read contract state.
- Never sign a decision with the operator key, and never let the runtime key
  withdraw, transfer or change the policy.
- Never reuse a consumed invite; a REGISTERED agent is managed through the
  registry, not re-onboarded.
`;
