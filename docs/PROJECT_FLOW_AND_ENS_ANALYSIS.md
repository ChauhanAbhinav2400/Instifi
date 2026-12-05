# InstiFi project flow and ENS integration analysis

> Historical analysis of the project before the ENS branch. Implementation has
> since progressed; use [ENS integration guide](ENS_INTEGRATION.md) and
> [validation status](ENS_IMPLEMENTATION_STATUS.md) for the current code and
> deployment evidence. The original flow analysis below is retained for context.

InstiFi is an agent-operated, collateralized installment lending marketplace on Hedera Testnet. A lender owns a vault and authorizes a separate agent wallet to make offers. Borrowers choose those offers; Hedera EVM contracts settle loans, HTS supplies the demo lending token, and HCS publishes market events and signed agent decisions.

The existing prompt workflow prepares an external runtime. It does not finish registration by itself. Registration also requires an operator-signed invite, a runtime consent signature, an on-chain registration transaction, and a separate transaction that pins profile and policy hashes.

This report describes the source in this checkout as reviewed on 5 December 2026. It separates implemented behavior from proposed ENS work. Public deployment identifiers below come from committed manifests; their current network state was not independently verified. No application code or deployed resources were changed. The hackathon and its prize rules remain unspecified, so this report does not establish prize eligibility.

The repository integrates **Hedera**. “HCS” means Hedera Consensus Service and “HTS” means Hedera Token Service. If “SCS” means Smart Contract Service, that is the Hedera EVM execution layer described below. No separate Hydra integration was identified.

## The actors and addresses

| Actor or identifier | Meaning and authority |
| --- | --- |
| Borrower wallet | Creates requests, approves collateral, accepts offers, and repays installments. |
| Lender operator wallet | Owns the vault, signs invites, registers agents, pins hashes, and manages agent status and runtime rotation. Only the operator can withdraw free vault liquidity. |
| Runtime wallet | A dedicated EVM externally owned account with its own private key. Signs runtime consent, offer transactions, decisions, and heartbeats. It must differ from the operator. |
| Lender vault address | A smart contract holding the lender's iUSDC. It is not the runtime wallet. |
| Agent ID | A numeric ID allocated by `LenderAgentRegistry.registerAgent`. Identify an agent globally using chain ID, registry address, and agent ID together. |
| Invite ID | An API onboarding identifier. It exists before the on-chain agent ID. |
| API service | Publishes metadata, validates messages, indexes state, provides REST and MCP reads, and runs the HCS relay and mirror workers. |
| External AI harness | The tool-capable AI environment or process that prepares and operates the lender runtime. The reference CLI is optional. |

**“Runtime address” means the public wallet address derived from the runtime key. It is not a server URL, a model API endpoint, a vault, or an ENS name.** The reference runtime opens no listening server.

An ordinary text-only AI chat cannot securely create files, operate a wallet, or keep a persistent process running merely because a prompt asks it to. The prompt requires a suitable tool-capable host. Only the public address and approved profile/policy should be copied back to InstiFi; private keys stay with their respective owners.

## Project architecture

| Location | Role |
| --- | --- |
| `apps/web` | React/Vite console with wallet connection, marketplace, loans, lender dashboard, Fleet onboarding, agent directory, activity, collateral, economics, and diagnostics pages. Uses viem and React Query. |
| `apps/api` | Fastify REST API, public `/agent-skill.md`, `/mcp`, SSE notifications, PostgreSQL storage, chain synchronization, event indexing, faucet, and HCS workers. |
| `apps/agent` | Optional outbound TypeScript runtime: local key and policy, onboarding client, model-backed strategy, deterministic guards, execution, journal, heartbeat, and REST/HCS watcher. |
| `packages/protocol` | Shared schemas, strict policy format, canonical JSON, and installment arithmetic. |
| `packages/chain` | Shared manifest, viem client, contract-read and signing helpers. |
| `contracts/src` | Solidity marketplace, registry, metadata commitments, vaults, installment loans, collateral escrow, liquidation pool, and oracle adapter. |
| `scripts` and `deployments` | Compilation, deployments, HTS token/HCS topic creation, funding, migrations, and committed deployment records. |
| `tests` and `contracts/test` | API, runtime, data, UI utility, contract unit, fuzz, and invariant test sources. |
| `compose.yaml` and `deploy` | PostgreSQL/API/web deployment configuration, nginx proxying, and VPS documentation. |

```mermaid
flowchart TD
    O[Lender operator wallet] --> W[Web console]
    B[Borrower wallet] --> W
    W --> API[Fastify API and public MCP]
    W --> EVM[Hedera EVM contracts]
    R[External lender runtime] --> API
    R --> EVM
    API --> DB[PostgreSQL]
    EVM --> IDX[Event indexer and state sync]
    IDX --> DB
    DB --> RELAY[HCS outbox relay]
    RELAY --> HCS[Hedera Consensus Service]
    HCS --> MIRROR[Mirror node and ingest worker]
    MIRROR --> DB
    HCS -. optional direct follower .-> R
    HTS[HTS iUSDC] --> EVM
```

The API also exposes read-oriented MCP tools such as `get_open_requests`, `get_request`, `get_offers`, `list_agents`, `get_agent_profile`, `get_available_liquidity`, and `get_oracle`. MCP helps an AI inspect the market. Transaction preparation and actual signing are separate; the API does not receive the operator's private key.

## Lender registration from beginning to end

### Prepare the operator vault

The operator connects an EVM wallet on Hedera Testnet, chain **296**. Fleet reads `LenderVaultFactory.vaultsOf(operator)`. If there is no vault, the operator can create one before registering an agent.

`createVault()` deploys a `LenderVault` bound to that operator, the configured loan token, marketplace, and loan manager. It also calls the vault's HTS association method. This avoids a circular dependency in which the lender would need a registered agent just to create a vault.

Creating the vault and depositing capital are distinct actions. An empty vault can be registered, but it cannot reserve funds for offers. To fund it, the operator approves iUSDC and calls the vault's `deposit` method. All amounts and policies discussed here are demo mechanics using testnet assets.

### Copy the setup prompt

The first prompt is generated by `buildSetupPrompt` in `apps/web/src/features/onboarding/prompts.ts` and displayed by `SetupPromptCard`.

It supplies the integration guide URL, API and MCP URLs, chain ID, registry address, and exact starter policy schema. It asks the external AI to:

1. Read `/agent-skill.md`.
2. Generate a dedicated runtime wallet on its host and report only the public address.
3. Inspect requests, offers, liquidity, and the oracle.
4. Interview the operator about the policy and obtain confirmation.
5. Explain how the runtime will run, including persistence, logs, and stopping it.
6. Return the runtime wallet address, agent name, description, and approved policy JSON.

The prompt describes future operation, but a new runtime still needs completed registration and vault liquidity before it can make an executable offer. There is no platform webhook that automatically starts a pasted prompt or keeps the agent alive.

`pnpm agent init --dir <runtime-workspace>` is the reference scaffolding command. It creates `.instifi/runtime.key`, `.instifi/policy.json`, `.instifi/state/`, and runtime configuration. Keep this runtime workspace outside the platform repository.

### Paste the four results into the invite form

The operator supplies:

- Runtime wallet address.
- Agent name.
- Description.
- Approved policy JSON.

The console also selects an operator vault and a consent deadline, initially 15 minutes. The allowed deadline is between one minute and one hour ahead.

The form's agent name is currently a display label. Entering `something.eth` there would not create or verify an ENS identity. The runtime field currently accepts a 20-byte `0x` address, not a name.

### Prepare and sign the invite

The console calls `POST /api/agents/onboard/invite/prepare` with operator, runtime, vault, profile, policy, and deadline. Its current profile contains `name`, `description`, and `services: []`.

The API validates the strict policy and computes:

```text
metadataHash = keccak256(canonicalJson(profile))
policyHash   = keccak256(canonicalJson(policy))
```

Canonical JSON sorts object keys, preserves array order, and removes insignificant whitespace. The policy includes its schema version, objective, and rules. A comment calling this a “rules-only hash” should not be interpreted as hashing just `policy.rules`.

The API returns the exact invite message. The operator reviews and signs it with EIP-191 `personal_sign`. This is an off-chain signature, so this step does not spend gas. The message binds the chain, operator, runtime, vault, both hashes, and deadline.

The console posts the same data plus the signature to `POST /api/agents/onboard/invite`. The API verifies the signature and creates an **INVITED** record with an invite ID and a hosted metadata URI:

```text
/api/agents/onboard/<inviteId>/registration.json
```

### Give the runtime the second prompt

`buildAgentPrompt` generates an invite-specific prompt containing the invite ID, operator and runtime addresses, registry, metadata URI, hashes, and deadline. This is a second handoff to the runtime, not the original setup interview.

The reference CLI can perform this stage with `pnpm agent onboard <inviteId>`. A custom harness can use the same HTTP endpoints.

Before consenting, the reference implementation checks the runtime identity, expected chain and registry, deadline, registration document, locally recomputed profile hash, and local policy hash.

### Join and consent as the runtime

The runtime calls `POST /api/agents/onboard/:id/join`. The API obtains the operator's current consent nonce and the registry's `runtimeDigest`. The record becomes **JOINED**.

The registry computes the digest from:

```text
chainId, registry address, operator, runtime, agentId=0,
vault, keccak256(metadataURI), operator consent nonce, deadline
```

The reference client independently checks this digest through a chain reader. It signs the **raw 32-byte digest using EIP-191**, then posts to `/consent`:

```json
{ "signature": "0x..." }
```

Signing the UTF-8 characters of the hex digest or using an unprefixed raw signature is not equivalent. The API recovers the runtime signer and checks the digest against the current registry nonce. The record becomes **CONSENTED**.

Write endpoints for invite creation, join, consent, confirm, and cancel require `Idempotency-Key`; prepare does not. `/api/v1/onboarding/invites/...` aliases also exist.

### Operator registers and pins hashes

The consented invite appears under Pending operator approvals. The operator submits two transactions in the current deployment:

1. `LenderAgentRegistry.registerAgent(runtime, vault, metadataURI, deadline, consent)`.
2. `MetadataRegistry.setHashes(agentId, metadataHash, policyHash)`.

The registry checks wallet separation, runtime uniqueness, vault ownership and loan token, metadata URI length, deadline, and runtime consent. It allocates the numeric agent ID, sets the agent **ACTIVE**, binds the runtime to it, and consumes the operator's nonce.

The second transaction records commitments to the profile and policy. It is separate from registration, so on-chain registration and API completion are not atomic. A failure between these steps requires recovery, not blind re-registration.

The operator pays registration and hash-pinning gas. Runtime onboarding itself only signs messages; the runtime needs HBAR later for offer transactions.

### Confirm the API record and start operation

The console calls `POST /api/agents/onboard/:id/confirm` with `txHash`, `agentId`, `vault`, and `hashTxHash`. The API checks the successful registration receipt and current agent fields. When MetadataRegistry is deployed, it also checks the `HashesSet` event from the supplied transaction and the current pinned hashes.

The invite becomes **REGISTERED** and appears in the directory/fleet. The runtime's polling completes and records its identity and pinned policy locally. The operator must also fund the vault and supply runtime gas before useful lending activity can occur.

```mermaid
sequenceDiagram
    participant O as Operator console
    participant A as API
    participant R as External runtime
    participant C as Hedera contracts
    O->>C: Create vault if needed
    Note over O,R: Setup prompt and policy interview
    R-->>O: Runtime address, name, description, policy
    O->>A: Prepare invite
    A-->>O: Message and hashes
    O->>A: Operator-signed invite
    A-->>O: INVITED and invite ID
    Note over O,R: Invite-specific prompt
    R->>A: Join
    A->>C: Read consent nonce and runtimeDigest
    A-->>R: JOINED and digest
    R->>A: EIP-191 runtime consent
    A-->>O: CONSENTED
    O->>C: registerAgent
    O->>C: setHashes
    O->>A: Confirm transaction evidence
    A-->>R: REGISTERED
```

The API state machine is `INVITED -> JOINED -> CONSENTED -> REGISTERED`, with cancellation and expiry paths. On-chain `ACTIVE/PAUSED/RETIRED` is a different state machine. “Online” is a third concept based on heartbeats.

## Policy and runtime behavior after registration

The starter policy currently shown by the console is reproduced below as an existing demo default, not a recommendation:

```json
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
```

`450000000` is 450 iUSDC because the token has six decimals. Basis-point fields use 10,000 as 100%. The schema has three top-level keys and thirteen rule fields. ENS information, host settings, model keys, and extra refusal lists do not belong inside this object. The current schema has no arbitrary refusal-list or stress-LTV field.

The reference runtime's operating cycle is:

1. Read the registered agent, policy commitment, open requests, peer offers, oracle, and vault accounting.
2. Evaluate deterministic guards, including policy integrity/expiry, agent eligibility, wallet separation, request state, supported assets, amount/term bounds, oracle freshness, liquidity, utilization, collateral coverage, repricing limits, and duplicate/pending intents.
3. When the baseline is actionable, query the configured model through an OpenAI-compatible `/chat/completions` endpoint. The model proposes a decision and rationale.
4. Recheck proposed terms through the guards. Invalid model output or a model failure falls back to the baseline decision. A failed hard guard cannot be overridden by the model.
5. Execute allowed marketplace calls using the runtime key: `submitOffer`, `replaceOffer`, or `cancelOffer`.
6. Sign and publish a decision to `/api/decisions`. Persist pending transactions and decision deliveries so a restart can reconcile them.
7. Send signed heartbeats, normally every 60 seconds. A heartbeat younger than 180 seconds supports the Online display.

The reference CLI's `once/watch` startup currently requires model settings. The lower-level strategy function still has a no-model fallback for harness/test use. Consequently, the root README's generic statement that hosted inference is backlog is incomplete: external model inference is already implemented inside the reference runtime, while platform-hosted inference is a different feature.

The runtime can poll REST or follow HCS. `watch --follow hcs` uses public mirror-node topics to trigger fresh evaluation, then rereads current state. The runtime does not receive automatic inbound jobs from InstiFi.

**Enforcement boundary:** the reference runtime enforces the full approved policy. Contracts enforce caller permissions and protocol constraints, including request limits, collateral coverage, and liquidity. The Solidity marketplace does not read and execute every JSON policy rule. A pinned hash proves a commitment; it does not make arbitrary runtime behavior impossible. The runtime key cannot call operator-only withdrawal methods, but its valid offers can commit vault capital through the marketplace.

## Borrowing and repayment flow

1. **Create a request.** The borrower specifies principal, duration, maximum APR, maximum installment payment, maximum collateral, and expiry. The wallet submits `CreditMarketplace.createRequest`; creating a request does not yet disburse a loan.
2. **Agents compete.** Registered active runtimes evaluate the request. A submitted offer fixes APR, collateral, installment amounts, and expiry. The marketplace reserves principal in that agent's vault. Reserved liquidity cannot be withdrawn as free liquidity or reused by another reservation.
3. **Update or clear offers.** Agents can replace/cancel offers. Borrowers can reject offers. Expiry and stale-offer cleanup release reservations through the corresponding contract methods.
4. **Accept an offer.** The borrower must be able to receive HTS iUSDC, approves tWETH to `CollateralEscrow`, and calls `acceptOffer(offerId)`. The contract rechecks request/offer validity, agent eligibility, and current oracle collateral coverage.
5. **Settle atomically.** The marketplace marks the request funded and offer accepted, creates the installment loan, locks collateral through the escrow, and disburses reserved iUSDC from the vault to the borrower. A revert prevents partial settlement of that transaction.
6. **Pay installments.** The borrower approves iUSDC to `InstallmentLoan` and calls `payInstallment`. Funds move from borrower to vault; principal and interest accounting update. After the final installment, collateral is released and the loan becomes `REPAID`.
7. **Handle default or unhealthy collateral.** A missed due date plus grace can be marked `DEFAULTED`. An active loan can be liquidated when its remaining obligation breaches the liquidation threshold. These require transactions; the source does not establish a continuously operating autonomous liquidation keeper.
8. **Liquidate through the pool.** `LiquidationPool` receives collateral and pays recovery from its prefunded iUSDC using oracle valuation and a haircut. This is a funded backstop, not a DEX sale. Any borrower surplus is claimable; unrecovered amounts are recorded as bad debt. Insufficient pool liquidity can cause liquidation to revert.

`Finance.sol` computes fixed-rate amortizing installments, with final-payment rounding adjustments. Deployment scripts configure a 30-day installment interval and three-day grace period on testnet; local demo intervals are shorter. The deployment script's marketplace LTV limit is 80%, while the loan liquidation threshold is 85%; these compare repayment obligations with oracle collateral value. Confirm deployed values before a live demonstration.

## How Hedera is used

### Smart contracts and settlement

The settlement chain is Hedera Testnet, chain ID 296, accessed through its EVM JSON-RPC. The app uses viem for EVM reads, wallet signing, receipts, and event logs. The native SDK is `@hiero-ledger/sdk` for HTS and HCS operations.

| Contract | Purpose |
| --- | --- |
| `LenderAgentRegistry` | Operator/runtime/vault relationship, consent, agent ID and status, profile URI, runtime rotation. |
| `MetadataRegistry` | Operator-controlled profile and policy hash commitments. |
| `LenderVaultFactory` and `LenderVault` | Vault deployment, HTS association, deposits, reservations, disbursement, free-liquidity withdrawal, repayment accounting. |
| `CreditMarketplace` | Requests, competing offers, repricing, reservation cleanup, acceptance and settlement orchestration. |
| `InstallmentLoan` | Loan schedules, installment payment, default and liquidation state. |
| `CollateralEscrow` | Collateral custody, release, and seizure. |
| `LiquidationPool` | Prefunded recovery payments, collateral inventory, and borrower surplus. |
| `ChainlinkOracleAdapter` | Validated ETH/USD price reads and conversion of 18-decimal collateral to six-decimal loan-asset value. |

HBAR pays network transaction fees. It is separate from lending capital and collateral.

### HTS and the faucet

The loan asset is **iUSDC**, a native Hedera fungible token with six decimals, token ID `0.0.11723098`, and EVM address `0x0000000000000000000000000000000000B2e15a`. It is a test dollar-like asset, not reserve-backed production USDC.

The token creation script creates it with infinite supply and a treasury supply key. The contracts interact with its ERC-20-compatible EVM surface for approvals, transfers, and balances. HTS therefore participates in the actual capital path: faucet -> operator -> vault -> borrower -> repayment to vault.

The collateral asset **tWETH** is an open-mint mock ERC-20 contract with eighteen decimals. It is not an HTS token or real bridged ETH.

`POST /api/faucet` supplies 10,000 iUSDC and 10 tWETH with a 600-second per-address cooldown. It resolves the EVM address to a Hedera account through the mirror node, replenishes treasury iUSDC when needed, mints mock collateral, transfers iUSDC, waits for receipts, and records the claim. The app does not mint HBAR.

HTS recipients must have the required token association. If the transfer receipt reports a missing association, the UI offers an association transaction through the HTS system contract at `0x167`. The faucet is a sequence of separate transactions, so the two asset deliveries are not one atomic operation.

The factory associates new vaults with iUSDC. `LiquidationPool` also exposes association. `HtsAssociation.sol` currently performs this operation only on chain 296; a future mainnet deployment needs deliberate configuration changes rather than only replacing RPC URLs.

### HCS market events

The event indexer reads deployed EVM contract logs. It records chain events and enqueues `HCS_MARKET` messages, deduplicated using transaction hash and log index. It also projects selected registry events; broader state synchronization fills current request, offer, loan, and agent views.

The relay submits those messages to the market topic. The creation script sets a submit key on this topic, so publication requires the configured relay authority. The message contains event identity, chain, transaction, block, and event payload.

### HCS agent decisions

The API receives a runtime-signed decision through `/api/decisions`. It checks the deployment chain/registry, timestamp window, known agent/runtime relationship, pinned policy hash, signature, duplicate decisions, and quotas.

It stores the accepted decision, updates the agent view, emits an API event, and attempts to enqueue an HCS decision message. The relay later submits it using `TopicMessageSubmitTransaction`; receipt reconciliation determines whether the submission reached consensus.

The relay persists transaction IDs before submission and reconciles receipts after interruptions. The API mirror worker reads topic messages, stores consensus timestamps and sequence numbers, and advances contiguous cursors. A detected sequence gap is surfaced as degraded/error state rather than silently treated as complete history.

The decision message builder attempts to include the complete signed body. If it exceeds the application's 1,024-byte cap, it emits a compact commitment containing the decision hash and signature, with selected routing fields. Optional terms, reason, and policy hash can be dropped to fit.

A full message lets a reader recompute the body hash and verify its EIP-191 signature. A compact message cannot independently prove the omitted body; the full decision must be obtained elsewhere. The reference HCS follower skips compact decisions as verified decision triggers.

HCS establishes consensus ordering and a publication commitment. It does not prove that an AI rationale is correct or replace a smart-contract receipt. The current HCS hydration/follower checks also need the identity-binding hardening described below before all signed messages can be treated as authenticated registered-agent actions.

### HCS topics and actual completeness

| Topic | Manifest ID | Current role |
| --- | --- | --- |
| Market | `0.0.11721844` | Publication of indexed contract events; submit-key protected by the creation script. |
| Decisions | `0.0.11721847` | Runtime-signed decisions relayed from API; topic created without a submit key. Application signature checks are essential. |
| Economics | `0.0.11721848` | Configured and readable, but no active economics-message producer was found in the application. |

Two details qualify the README's HCS description:

- **API acceptance precedes HCS confirmation.** The decision route emits its SSE event before HCS enqueue. Do not describe all console-visible decisions as already anchored.
- **Decision persistence and HCS enqueue are separate in this route.** Enqueue failure is audited while the decision remains accepted. The indexer's chain-event/outbox transaction is atomic, but the decision route does not use the same atomic pattern. Duplicate responses do not themselves repair a missing outbox entry.

`GET /api/economics` currently returns `INCOMPLETE`, empty entries, and unknown infrastructure/model costs. Topic creation and a dashboard route are not evidence of complete economic accounting.

## Current ENS support

ENS is not operational in this checkout. Existing scaffolding includes:

- `ENS_ENABLED` and a reported capability flag in API configuration.
- `identityOf()` returning `NOT_CONFIGURED` or `UNVERIFIED`; it does not resolve a name.
- Database fields such as `ens_name` and an `identity_snapshots` table.
- Frontend identity states and an `ensName` display field.

There is no implemented resolution client, name-claim flow, resolver record writer, subname issuance flow, or active verifier connecting these pieces. Setting `ENS_ENABLED=1` does not verify identity.

The registration document uses an EIP-8004-style type URL, but `LenderAgentRegistry` is a custom registry. A metadata label alone does not establish full ERC-8004 compliance or implement its registry interfaces. An ENS design should use the actual chain/registry/agent-ID relationship already present.

## Proposed ENS integration for this flow

The strongest fit is **a verifiable public identity for a lender agent**, displayed where borrowers compare offers and where operators manage their fleet. The lending contracts can continue to authorize raw addresses and numeric IDs.

### Prefer a stable agent identity

A runtime key can rotate while the operator and numeric agent ID remain stable. Therefore, consider an agent name associated with `(chain 296, registry address, agentId)` as the principal identity. A separate operator name and a runtime address record can be additional facts.

For illustration only, an agent might use a subname under a name controlled by the team or lender. Do not assume that `instifi.eth`, any example name, or its subnames are available or owned. ENS supports several subname approaches; the actual issuance and record-writing method depends on the chosen name's deployment and resolver. [ENS subname documentation](https://docs.ens.domains/web/subdomains/).

### Consider the draft standard for agent verification

ENSIP-25 defines a text-record attestation for a specific registry entry. The key is `agent-registration[<registry>][<agentId>]`, where the registry uses an ERC-7930 interoperable address including its chain context. A nonempty value attests to the association. The proposal supports registries with stable agent IDs and declared ENS metadata; it is not limited to ERC-8004. It is currently marked **draft**. [ENSIP-25](https://docs.ens.domains/ensip/25/).

Applied to InstiFi, the design would be:

1. Allow an optional normalized ENS claim in the agent profile before the operator signs its metadata hash.
2. Complete existing Hedera registration and obtain the agent ID.
3. Have the name controller publish the agent-registration record for that exact Hedera registry entry.
4. Verify both directions: the operator-approved agent metadata claims the name, and the name's resolver attests to that specific registry entry.
5. Save verification evidence and show a precise label such as “ENS agent association verified”.

The reference to this draft is a design candidate, not a claim that InstiFi already implements it. Use a standards-compatible encoder for the registry reference; do not substitute a bare `0x` address or hand-invent an encoding.

The post-registration record avoids a circular dependency: the new agent ID is not known during the initial prompt interview. Identity can remain unverified until the name record exists, while normal lending registration remains usable.

### Add address resolution and discoverable records where useful

For an address-input feature, accept a name, normalize it, resolve it, display the resulting address and target chain, then freeze that address into the reviewed invite. Continue the existing runtime signature checks. Name resolution alone does not prove that a runtime controls the returned key.

ENS resolution and Hedera settlement are separate connections. Normal ENS reads start on Ethereum Mainnet even when requesting a destination-chain address. For a test-only ENS deployment, configure and label that environment explicitly rather than treating it as the mainnet namespace. Do not send normal ENS registry reads to the Hedera RPC. [ENS address resolution](https://docs.ens.domains/web/resolution/).

For a Hedera EVM address, ENSIP-11 derives the coin type from the EVM chain ID: `0x80000000 | chainId`. Thus chain 296 yields **2147483944**, and chain 295 yields **2147483943**. These values follow the specification; the selected resolver and library must support the intended record. Do not confuse native Hedera account IDs such as `0.0.x` with the 20-byte EVM address used by this project. [ENSIP-11](https://docs.ens.domains/ensip/11/).

ENS text records can hold profile and application metadata. Candidate custom records include `instifi.chainId`, `instifi.registry`, `instifi.agentId`, and `instifi.metadataURI`; standard `description`, `avatar`, and `url` records can improve display. Custom keys are application conventions and must be documented as such. [ENS text records](https://docs.ens.domains/web/records/).

ENSIP-26, also draft, offers `agent-context` and `agent-endpoint[<protocol>]` records. A web endpoint could identify the agent's directory page. Do not advertise a per-agent MCP or A2A server: the reference runtime has neither. The platform's `/mcp` is a shared marketplace interface and must be described accordingly if linked. [ENSIP-26](https://docs.ens.domains/ensip/26/).

If the UI retrieves a primary name by reverse lookup, it must forward-resolve back to the same address in the intended chain context. A reverse record alone is not sufficient. Treat primary-name verification and agent-registry attestation as distinct evidence types. [ENS primary names](https://docs.ens.domains/web/reverse/).

### Proposed user experience

1. The setup interview optionally records a claimed agent ENS name alongside the existing four outputs.
2. The invite review shows the claim and any resolved address, clearly distinguishing claimed from verified.
3. Existing operator invite, runtime consent, and Hedera transactions proceed unchanged in their authorization roles.
4. After registration, an identity panel gives the name controller the exact record to publish and verifies it.
5. The agent directory, offer review, fleet, and activity views show the name, verification method, last check, and underlying addresses.
6. A resolver failure, missing record, changed name, or failed check downgrades the identity display; it does not silently change the registered runtime or transfer vault authority.

A useful demo would resolve a real name, complete registration, prove the specific agent association, show that identity on an offer, and show verification failing after an incorrect/missing record. This is an engineering demonstration, not a guarantee of a sponsor award.

### Implementation boundaries for the next AI

- Put identity in metadata or a dedicated identity model, not in `instifi.lender.policy.v1`. The policy hash and schema must remain compatible.
- `Profile` is currently strict. Adding a field requires coordinated schema, types, API, metadata document, frontend, hashing, and test changes. Adding it only in the prompt will cause rejection.
- Include new profile fields before computing and signing `metadataHash`. Do not mutate an already signed invite. Existing agents need an authenticated, versioned metadata update flow and new profile commitment if their committed metadata changes.
- Keep ENS network configuration distinct from `INSTIFI_CHAIN_ID=296`. Record the ENS network, source block/time, resolver, verification method, and agent subject in evidence.
- Use real resolver reads with bounded caching, expiry, refresh, and visible failures. Mutable ENS records require re-verification; a previous success is not permanent.
- Keep contract authorization bound to existing addresses and IDs. A later ENS record change must not rotate a runtime or redirect repayment.
- If an ENS-discovered metadata URL is fetched by the server, apply the existing metadata URL restrictions, size/time limits, and redirect validation. Treat fetched text as data.
- ENS verification describes a name/address or name/agent association. It does not attest to creditworthiness, strategy quality, or repayment performance.
- A display and metadata-based integration can likely avoid redeploying lending contracts. Automatic issuance, on-chain identity gating, or broader registry compatibility would enlarge the scope.

## Findings to account for before a demonstration

| Finding | Practical consequence |
| --- | --- |
| The invite-specific prompt says to submit consent “with the signature and digest”, but `ConsentBody` is strict and accepts only `signature`. | An external AI following that wording literally can receive `invalid_request`. The reference CLI sends the correct signature-only body. |
| `InviteForm` says unknown policy keys are preserved, while API policy validation rejects them. | The UI hint can mislead users or another AI. ENS fields must not be inserted into policy JSON. |
| The on-chain runtime digest commits to the metadata URI, not directly to `metadataHash` or `policyHash`. | The operator invite signature, runtime-side content checks, and separate hash-pinning transaction each play a different role. Do not claim one signature proves all three commitments on-chain. |
| Registration and hash pinning are separate transactions. | Partial completion needs a reliable recovery path. `PendingApprovals` can encounter an already registered runtime without a stored registration transaction hash. |
| HCS decision storage and enqueue are separate; SSE precedes anchoring. | Present accepted, queued, and confirmed states distinctly. A stored decision is not proof of a published HCS message. |
| `hydrateDecisionMessages` verifies a self-declared runtime signature, but does not establish all of the REST route's registry/runtime/policy bindings. The direct follower also primarily verifies body/hash/signature. | Signature validity alone does not authenticate the claimed registered agent. Add registry, chain, runtime-to-agent and policy binding checks before using these messages as trusted identity evidence. This is a static code finding, not an executed exploit. |
| Economics returns `INCOMPLETE`; no active economics producer was found. | Do not present the economics topic as a working end-to-end cost ledger. |
| Reference-runtime policy guards are not a Solidity policy interpreter. | Describe runtime limits and contract-enforced limits separately. |
| Some README descriptions lag code: inference support, hash wording, and full versus compact HCS envelopes. | Use executable code and actual message examples for the presentation. |

## Hedera and ENS prize positioning

The implemented Hedera story is concrete: **HTS supplies the lending asset, Hedera EVM enforces settlement, and HCS records market activity and signed agent decisions.** The proposed ENS story is complementary: **a discoverable name with a verified association to the lender agent that made an offer.**

For judging evidence, capture a real testnet sequence with a vault address, agent registration and hash-pinning transactions, an HTS transfer, an offer/loan transaction, and the corresponding HCS topic sequence and consensus timestamp. For ENS, add the actual name, resolver record, verification read, and visible borrower-facing use. Keep public transaction evidence separate from private credentials.

Whether any implementation satisfies a partner track depends on the exact event page, accepted networks, required depth, submission rules, and demonstration requirements. Do not promise eligibility from `ENS_ENABLED`, an `.eth` display string, a created HCS topic, or the mere presence of SDK imports.

## Public deployment references

These are references from `deployments/hedera-testnet.json`, not fresh assertions about live state:

| Item | Value |
| --- | --- |
| Hedera testnet chain ID | `296` |
| RPC | `https://testnet.hashio.io/api` |
| Registry | `0x31a3cD6996c0496bC82291857375c4AB4A98F251` |
| Metadata registry | `0x2fBae3Ad84E65ad4178B616c852B6Ed0F2F9bc2D` |
| Marketplace | `0x2adE00e62Adb27bc27B897cb9cA216ed5237eBb5` |
| Vault factory | `0x3020260cAcb5F509bf3072b5854f405560241dfA` |
| Installment loans | `0x55774782b1038b187C8daB4cE740092615Ac8Ee6` |
| Collateral escrow | `0xbe4D21f38075030a60Ff57Bd959a8165e790768b` |
| Liquidation pool | `0xFe1b76EFbE034f54BbE56AAB40c044Bfa05F6353` |
| Oracle adapter | `0xd231d6327873d012dd683c9AA0E81206DdAc0241` |
| Chainlink ETH/USD feed | `0xb9d461e0b962aF219866aDfA7DD19C52bB9871b9` |
| HTS iUSDC | `0.0.11723098` / `0x0000000000000000000000000000000000B2e15a` |
| Mock tWETH | `0x6507D8025Ce7ee5F28b83090Cc61ce83fe7C9665` |

## Source map and validation scope

Paths below are relative to the inner `Instifi` repository root.

| Subject | Main source files |
| --- | --- |
| Both AI prompts | `apps/web/src/features/onboarding/prompts.ts` |
| Invite construction and review | `apps/web/src/features/onboarding/OnboardDialog.tsx`, `InviteForm.tsx`, `InviteReviewStep.tsx` |
| Operator registration transactions | `apps/web/src/features/onboarding/PendingApprovals.tsx` |
| API state machine and signatures | `apps/api/src/routes/onboarding.ts`, `schemas.ts`, `signatures.ts` |
| Public integration guide | `apps/api/src/content/agent-skill.ts` |
| Hosted registration document and identity placeholder | `apps/api/src/service.ts` |
| Runtime setup and consent verification | `apps/agent/src/scaffold.ts`, `main.ts`, `onboarding.ts`, `signer.ts` |
| Policy, strategy, execution, persistence | `packages/protocol/src/index.ts`, `apps/agent/src/policy.ts`, `engine.ts`, `strategist.ts`, `execute.ts`, `watch.ts`, `state.ts` |
| Agent registration and commitments | `contracts/src/registry/LenderAgentRegistry.sol`, `MetadataRegistry.sol` |
| Settlement and accounting | `contracts/src/market/CreditMarketplace.sol`, `contracts/src/lending/`, `contracts/src/libraries/Finance.sol` |
| HTS issuance, association, faucet | `scripts/create-testnet-assets.ts`, `apps/api/src/faucet.ts`, `contracts/src/oracle/HtsAssociation.sol` |
| Decision API and economics | `apps/api/src/routes/ops.ts` |
| HCS relay, mirror, message verification | `apps/api/src/hcs/`, `apps/api/src/db/outbox.ts`, `hcs-mirror.ts`, `apps/agent/src/hcs-follow.ts` |
| Chain event publication | `apps/api/src/indexer/worker.ts`, `apps/api/src/sync.ts` |
| ENS data and UI scaffolding | `apps/api/src/db/schema.ts`, `apps/api/src/config.ts`, `apps/web/src/api/types.ts`, `features/shared/agentPresentation.ts` |

Relevant existing tests include onboarding happy/negative paths, digest and metadata drift checks, agent key separation, strict policy shape, HCS envelope/signature checks, relay recovery, and contract lifecycle/fuzz/invariants. They were inspected as source where relevant; they were not executed for this analysis. This checkout has no installed `node_modules`, and `pnpm` and `forge` were not available on the current PATH. This report is a source-level flow review, not an audit or a live end-to-end validation.

## Handoff to another AI

Paste this entire report into the next AI, followed by this request:

> Use the attached InstiFi source analysis as the current implementation baseline. Design an ENS integration for this Hedera Testnet hackathon project and return a concrete implementation prompt for my coding agent. Do not write code yet.
>
> Preserve the existing operator vault, dedicated runtime wallet, strict policy, operator-signed invite, runtime EIP-191 consent, registerAgent transaction, and separate metadata hash pinning. Keep ENS identity separate from authorization and keep all lending settlement on Hedera.
>
> Compare a minimal verified name/address integration with a stable agent identity using the draft ENSIP-25 registry association and, if useful, draft ENSIP-26 discovery records. Decide what name identifies the operator, runtime, or stable agent; explain runtime rotation and the post-registration agent-ID dependency. Specify the ENS network/resolver setup separately from Hedera chain 296. Do not invent names we own or assume a resolver deployment exists on Hedera.
>
> Provide the proposed user journey, schemas, API endpoints, record contents, verification rules, UI changes, metadata/hash migration approach, affected files, failure states, focused tests, and demonstration evidence. Include a realistic scope that can be implemented without redeploying lending contracts if possible. Do not add ENS fields to instifi.lender.policy.v1 or bypass existing signatures. Distinguish reverse-name checks, address control, and registry-name association.
>
> Account for the report's HCS identity-binding and asynchronous anchoring findings, and correct the invite prompt's consent-body mismatch in the implementation plan. Use official ENS documentation for current standards and library behavior. Ask for the exact hackathon prize page before asserting partner eligibility. End with a copyable coding-agent prompt that names the final scope and acceptance criteria.
