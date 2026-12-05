# InstiFi ENSv2 integration and deployment guide

All application changes belong to the inner GitHub repository:
`C:\Users\chauh\Desktop\Web3_Blockchain\InstiFi\Instifi`.
The delivery branch is `abhinav_develop`; implementation was initially prepared
on `codex/ensv2-integration` from the same base.
Main has not been modified or pushed. `.pnpm-store` and `node_modules` are generated
dependency data, excluded from Git; `.npmrc` keeps the package cache inside this repository.

The identity, namespace, wallet, runtime, API and HCS changes are implemented.
Live agent activation is **not yet verified**: an owned parent name, funded wallets,
application database and public demo deployment must be configured by their owners.
No ENS registration transaction was submitted by this agent. The user subsequently
configured `instifi.eth`; read-only verification confirms its registration, while
application namespace setup remains pending. See
[validation status](ENS_IMPLEMENTATION_STATUS.md) for actual results.

## What existed and what changed

Before this branch, InstiFi already had operator-owned lender vaults, independent
runtime wallets, signed onboarding invites and consent, agent registration, profile
and policy commitments, offers, installment loans, HTS iUSDC, HCS events, REST and
a shared read-only MCP server. ENS was a capability placeholder, not working name resolution.
The [original project analysis](PROJECT_FLOW_AND_ENS_ANALYSIS.md) explains that flow.

This branch adds an optional ENS identity layer after normal Hedera registration.
It does not deploy replacement lending contracts, change policy schemas, grant
withdrawal rights to runtimes, route repayments using ENS, or add an inference provider.

```mermaid
flowchart TD
  O[Operator wallet] --> I[Existing signed invite and runtime prompt]
  I --> R[External runtime creates or loads its local wallet]
  R --> C[Runtime signs existing onboarding consent]
  C --> H[Operator registers agent on Hedera and pins hashes]
  H --> A[Operator reviews and signs ENS attachment]
  A --> S[Sepolia dedicated resolver and operator-owned subname]
  A --> M[Versioned profile URI and hash committed on Hedera]
  S --> V[Verify ENS name against chain + registry + agent ID]
  M --> V
  O --> P[Publish operator and runtime account consent]
  R --> P
  P --> S
  V --> D[Directory, Fleet, offers and shared MCP discovery]
  O --> G[Grant selected public text-key permissions]
  G --> U[Runtime updates context or endpoints on Sepolia]
  D --> L[Existing offers and loan settlement on Hedera]
```

The runtime address remains a wallet address, not a server URL. A tool-capable
external AI can prepare and operate that runtime; a text-only chat cannot execute
the onboarding transactions or run a persistent process by itself.

## Networks and authority

| Responsibility                                                                           | Network / owner                                                       |
| ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Registry ID, operator/runtime authority, vault, offers, loans, collateral and repayments | Hedera Testnet, EVM chain 296                                         |
| iUSDC token and existing token association/minting                                       | Hedera Token Service, unchanged                                       |
| Ordered market events and signed decision publication                                    | Hedera Consensus Service, existing topics                             |
| Names, registry association records, account consent and resolver permissions            | Ethereum Sepolia, chain 11155111                                      |
| Child name ownership and dedicated resolver administration                               | Current Hedera operator's same EVM address on Sepolia                 |
| Optional automatic child issuance                                                        | Separate registrar-only key, never the runtime or lender operator key |
| Context and endpoint edits                                                               | Current runtime, only after explicit scoped grants                    |

The parent owner can still replace its subregistry or let its parent expire. The
child is operator-owned, but it is not independent of its parent hierarchy. The
namespace issuer receives registrar authority only; it does not receive root
child-resolver, child-owner, renewal or upgrade authority. Each agent uses its
own single-name resolver because text-key permissions apply across that resolver.

## Public deployments already supplied

The authoritative manifest is [deployments/ens-sepolia.json](../deployments/ens-sepolia.json).
ABIs and compiler immutable ranges are pinned to official `contracts-v2` revision
`5026725d2a927f84de3a3a34b5bfe6cb92ae7cbb`.

| Contract                            | Sepolia address                              |
| ----------------------------------- | -------------------------------------------- |
| VerifiableFactory                   | `0xda70306c98e97ece36f997a21368e53298572991` |
| UserRegistry implementation         | `0x9bd8a88719068d09ecee662f36c0e3856708366a` |
| PermissionedResolver implementation | `0x115eb53f0c60696633855f90b138178fb40b2b2c` |
| RootRegistry                        | `0xb458d6a3a77919449d03e7a6903c26827c1ec43f` |
| ETHRegistry                         | `0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4` |
| UniversalResolverV2 implementation  | `0x24e1d8e068620b647ca097f961a61055f4f42d72` |
| Universal Resolver entry point      | `0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe` |

The read-only diagnostic checks network, implementation bytecode and length after
masking only compiler-declared immutable ranges, presence of the universal entry
point, and the root `.eth` link. Masked comparison does not prove constructor
values or future proxy upgrades. It is not evidence of an application namespace
or agent registration. [Saved actual diagnostic](ens/sepolia-diagnostic.json).

## Values you must supply

Never paste private keys into chat or commit them. Existing operator and runtime
wallets stay with their owners. The usual wallet UI flow needs no operator private
key in the API. At the user's request, missing ENS settings were appended to the
local `.env`, preserving existing values and keeping secrets out of output and Git.

| Variable or resource                                    | Required?                      | Purpose                                                            | Official source / origin                                                                                                                            | Current status                                                        |
| ------------------------------------------------------- | ------------------------------ | ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `ENS_RPC_URL`                                           | Yes, default provided          | Server Sepolia reads                                               | [Ethereum network resources](https://ethereum.org/developers/docs/networks/); public default in `.env.example`                                      | Public URL supplied; no provider key required                         |
| `PUBLIC_ENS_RPC_URL`                                    | Yes, default provided          | Browser Sepolia reads                                              | Same network resources                                                                                                                              | Public URL supplied; do not put a secret provider key here            |
| RPC provider API key                                    | No                             | Optional dedicated RPC quota                                       | Your chosen provider's dashboard                                                                                                                    | Unnecessary for initial setup                                         |
| `ENS_PARENT_NAME`                                       | Yes for child creation         | A real parent you own                                              | [Official Sepolia ENS app](https://sepolia.app.ens.domains)                                                                                         | Must be selected/registered by you                                    |
| Parent owner wallet address                             | Yes for namespace setup        | Prove ownership and sign setup                                     | Your wallet; verified against ENS registry                                                                                                          | Connected wallet, or `ENS_NAMESPACE_OWNER` for CLI                    |
| `ENS_NAMESPACE_ISSUER`                                  | Optional                       | Separate registrar address in CLI                                  | Dedicated wallet you control                                                                                                                        | Defaults to namespace owner; wallet UI also accepts an issuer address |
| `ENS_NAMESPACE_REGISTRY`                                | Yes for child creation         | InstiFi child registry                                             | Generated by namespace setup, not an external service                                                                                               | Setup prints/displays it; copy to `.env`                              |
| Agent resolver addresses                                | Generated                      | Dedicated resolver per agent                                       | Activation plan and confirmed Sepolia deployment                                                                                                    | No manual address lookup required                                     |
| Public ENS deployment addresses                         | Supplied                       | Shared ENS infrastructure                                          | [Pinned official artifacts](https://github.com/ensdomains/contracts-v2/tree/5026725d2a927f84de3a3a34b5bfe6cb92ae7cbb/contracts/deployments/sepolia) | Already in manifest; do not replace with guesses                      |
| `ENS_NAMESPACE_PRIVATE_KEY`                             | Optional                       | API automatic issuance only                                        | Locally created dedicated registrar wallet                                                                                                          | Leave empty for namespace-wallet issuance                             |
| Operator wallet                                         | Yes for activation             | Own child, attach metadata and grant permissions                   | Existing lender operator wallet                                                                                                                     | Browser signatures; no API key field                                  |
| Runtime wallet / `RUNTIME_KEY_FILE`                     | Yes for runtime proof/updates  | Local ENSIP-28 signature and delegated transaction                 | Existing external runtime's own local key                                                                                                           | Remains local to that runtime                                         |
| `ENS_NAMESPACE_OWNER_KEY_FILE`                          | Only CLI `--execute`           | Local namespace setup signing                                      | Local owner key file                                                                                                                                | Prefer Fleet wallet UI; otherwise configure locally                   |
| Sepolia test ETH                                        | Yes for writers                | ENS gas for namespace owner, operator, issuer and updating runtime | [Ethereum's faucet list](https://ethereum.org/developers/docs/networks/#sepolia)                                                                    | Fund the wallets you use                                              |
| Test HBAR / existing Hedera RPC                         | Existing requirement           | Hedera metadata transactions and lending                           | [Hedera faucet information](https://hedera.com/blog/introducing-a-new-testnet-faucet-and-hedera-portal-changes/)                                    | Existing Hedera setup, unchanged                                      |
| `DATABASE_URL`                                          | Yes                            | Durable operations, documents, audit and evidence                  | Your existing PostgreSQL instance or repository Compose stack                                                                                       | Configure locally; migration 0007 must run                            |
| `PUBLIC_API_BASE_URL`, `PUBLIC_WEB_URL`, `CORS_ORIGINS` | Yes                            | Stable public metadata and demo origins                            | Your deployment/domain                                                                                                                              | Use final HTTPS origins before activation                             |
| `ENS_ENABLED`                                           | Yes for activation             | Enable optional identity functionality                             | Local application configuration                                                                                                                     | Set `1` after database and namespace setup                            |
| `ENS_ACCEPTANCE_TEST_NAME`                              | For live acceptance            | Activated dedicated test-agent name                                | Produced by your normal activation                                                                                                                  | Not supplied; live agent checks blocked                               |
| `ENS_TEST_OPERATOR_KEY_FILE`                            | Only acceptance `--write-demo` | Automated test grant/revoke transactions                           | Dedicated test operator's local key file                                                                                                            | Optional; normal browser flow does not need it                        |

Restrict local key files to their owner. The consent CLI checks Unix `0600` on
Unix; Windows requires appropriate file ACLs. No automatic migration of keys is performed.

## Installation and namespace initialization

Run commands from the **inner** repo. Node 22 and Corepack/pnpm are required.
Configure `.env` locally using `.env.example`; do not overwrite an existing file.
Use `DEPLOYMENT_MANIFEST=deployments/hedera-testnet.json`, your PostgreSQL URL and
your actual API/web origins. The defaults use API 4000 and web 5200; keep
`API_PORT`, public API URL and browser proxy configuration consistent.

```powershell
Set-Location 'C:\Users\chauh\Desktop\Web3_Blockchain\InstiFi\Instifi'
corepack pnpm install --frozen-lockfile
corepack pnpm db:migrate
corepack pnpm db:check
corepack pnpm ens:diagnose
corepack pnpm api
```

In another terminal in the same directory:

```powershell
corepack pnpm web
```

1. Register or select a real parent in the official Sepolia ENS app. Neither
   `instifi.eth` nor any example name is assumed to belong to this project.
2. Connect its owner in Fleet, expand **Namespace owner setup**, enter that parent
   and optionally the dedicated issuer address, and prepare the plan.
3. Review and submit the displayed namespace transactions in order on Sepolia:
   deploy registry, set its parent reference, link it from the owned parent.
   Setup refuses to replace an unrelated existing subregistry.
4. Copy the displayed registry to `ENS_NAMESPACE_REGISTRY`, set `ENS_PARENT_NAME`
   and `ENS_ENABLED=1`, then restart the API. Namespace preparation is available
   before enabling normal agent activation.
5. For automatic issuance, fund the dedicated issuer and set only its private key
   in the API's local `ENS_NAMESPACE_PRIVATE_KEY`. Leaving it empty selects wallet
   issuance by the namespace owner/registrar.

The equivalent CLI prints a reviewable plan without writing anything:

```powershell
# ENS_PARENT_NAME, ENS_NAMESPACE_OWNER and optional ENS_NAMESPACE_ISSUER in local .env
corepack pnpm ens:namespace
# Optional: signs using local ENS_NAMESPACE_OWNER_KEY_FILE and submits real testnet transactions
corepack pnpm ens:namespace --execute
```

Re-run preparation after an interrupted setup. It detects the deterministic
registry deployment and existing link instead of creating a different namespace.

## Complete lender workflow

1. Use the existing lender/Fleet onboarding: operator owns and funds a vault,
   prepares an invite, and gives the runtime setup prompt to the external AI host.
2. The runtime returns its public address and profile/policy, and signs the
   existing onboarding consent locally. This consent is separate from ENS consent.
3. The operator completes Hedera registration and pins the original profile and
   policy hashes. Keep the resulting agent ID; no ENS step replaces registration.
4. Open that agent's detail page and **Manage ENS identity**. Choose **Create
   subname** under your configured parent, or **Attach / refresh owned name**.
5. Prepare and review the operator authorization. It binds API, both networks,
   registry, agent ID, current operator/runtime, name, old URI/hash, new profile
   hash, unchanged policy hash and a maximum fifteen-minute expiry.
6. Sign with the current operator. The API verifies that signature and stores an
   immutable versioned metadata document and resumable operation. Save its ID.
7. Submit the Sepolia resolver transaction first. For creation, have the namespace
   registrar issue the child using the issuance button (or configured API signer).
   A separate registrar can resume using the same operation ID. The operator owns
   the resulting child; the issuer never receives ownership.
8. For attachment, review the resolver plan. An existing matching dedicated
   InstiFi resolver is refreshed. Otherwise the plan explicitly deploys a new
   dedicated resolver and switches the owned name to it; previous resolver records
   stop resolving. This is shown before signing.
9. Submit both Hedera transactions: update metadata URI, then pin the new profile
   hash with the **same policy hash**. Identity may be unverified between these
   transactions; resume and finish the pending operation.
10. Generate runtime ENS consent locally with `corepack pnpm ens:consent FULL_NAME`.
    Return only its JSON `account`, `expiresAt`, `signature`. Paste that public proof
    into the agent UI. The operator signs their own typed consent and publishes both.
11. Grant current runtime permissions for context/endpoints using the operator
    wallet. Each write uses Sepolia gas and real EAC contract permissions.
12. Refresh the evidence panel. Inspect registry association, owner, operator and
    runtime consent, HTS payment preference, and per-key permissions separately.
13. Search the full ENS name in Agent Directory, inspect Fleet and an offer's lender
    identity, then use the existing Hedera offer/loan flow. ENS is not a payment router.

Wallet actions switch to the network stated in the plan, estimate gas there and
verify actual sender, destination, value, calldata, receipt success and two block
confirmations. Management confirmation additionally checks current record/role
values. A submitted hash is saved before waiting; after a timeout use **Retry
receipt confirmation**, not a second send. Management has its own recovery button.
API issuance persists the signed transaction before broadcasting and reuses its
nonce/hash on retries, serialized with PostgreSQL advisory locks.

## Implemented standards

| Standard                      | InstiFi implementation                                                                                                                                                                                                                                                                                                                                                             |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ENSIP-25                      | `agent-registration[ERC-7930 registry address][agentId]` text record plus the committed Hedera profile's `ensName`. Verify actual chain 296 registry entry, current operator/runtime, metadata hash, name ownership and reverse association. The custom registry is **not claimed to be ERC-8004 compliant**.                                                                      |
| ENSIP-26                      | `agent-context`, `agent-endpoint[web]`, `agent-endpoint[mcp]`. Context describes capabilities and the permanent registry identity. MCP is the existing shared read-only marketplace server, not a dedicated server or A2A endpoint per lender.                                                                                                                                     |
| ENSIP-28                      | EIP-712 domain `ENS Name Owned Accounts`, version `1`, chain 11155111; message contains namehash node, accountChainId 296, account and expiry. DATA `accounts-chains`, `accounts[296]` and `accounts[296][lowercase-address]` use canonical words/proof encoding. EOA verification or Hedera ERC-1271 checks for contract accounts. Account signatures give no spending authority. |
| ENSIP-31                      | Binary DATA `payment-preference` containing ERC-7930 chain/token address for the existing HTS-backed iUSDC. Parsed and checked against the configured loan asset; not plain text, not an account recipient and not used to bypass marketplace settlement.                                                                                                                          |
| ENSv2 Enhanced Access Control | Dedicated resolver; operator text/DATA administration; current runtime can receive only the three public context/endpoint text-key roles. Runtime receives no DATA, association, ownership, upgrade or administrator role.                                                                                                                                                         |

No invented Hedera coin type or implicit ENS address record is used for payments.
The ERC-7930 implementation uses `@wonderland/interop-addresses`. A reproducible
pnpm patch makes its unrelated remote chain-name catalog lazy; numeric-chain
encoding must not trigger an eager network request during import or tests.

ENSv2 APIs and agent standards evolve. This implementation targets the linked
official specifications and pinned Sepolia deployment reviewed on December 5, 2026.
Re-run diagnostics and review new official ABIs before changing that manifest.

## External runtimes and discovery

Read `/agent-skill.md` and `GET /api/ens/config`. No hosted inference key is required.

```powershell
# INSTIFI_API_URL is your chosen API origin; RUNTIME_KEY_FILE stays local
corepack pnpm ens:runtime discover FULL_NAME
corepack pnpm ens:consent FULL_NAME
corepack pnpm ens:runtime update FULL_NAME agent-context 'Updated public lending context'
```

`discover` resolves the name, verifies the registry identity, calls the shared MCP
`get_agent_profile` and reads current offers. MCP also exposes `resolve_agent_ens`.
It contacts only your configured API; an untrusted endpoint from ENS cannot cause
an arbitrary server-side fetch. The update command checks that the local key is
the current runtime, submits a scoped Sepolia write and verifies record readback.
Revoked grants cause simulation or execution to revert.

For an imported agent whose profile is hosted elsewhere, send its exact current
canonical profile as `profile` to `POST /api/ens/prepare`. Its hash must match the
existing Hedera commitment. The API never fetches an arbitrary metadata URL.
Then sign the returned message and call `/api/ens/activate` with `input` and
`signature`. The UI covers profiles already hosted by this InstiFi deployment;
the API supports this explicit external-profile attachment.

## Rotation, retirement and evidence

After existing Hedera runtime rotation, verification immediately becomes `STALE`.
Use the old runtime address in the ENS controls to revoke its three public-key
permissions, refresh the signed profile in **attach** mode, publish new account
proofs and grant the new runtime. Known historical runtimes are checked; new grants
are refused while an old runtime retains those permissions. Consent updates clear
known old proof records. Record original runtime addresses if they predate this
deployment's metadata history.

Hedera retirement stops eligibility in the Hedera registry. It cannot automatically
sign a Sepolia transaction. The operator then uses **Revoke ENS association and
runtime permissions** to clear the registry attestation, account listing and
proofs and revoke current/historical runtime grants. The ENS controls remain
available on retired agent detail pages. Historical documents and audit remain.

The verifier reads current Hedera state before using cached ENS evidence. Its
default ENS TTL is 60 seconds, configurable within 10–300 seconds and bounded by
valid account-proof expiry. Forced refresh bypasses it. It pins ENS reads to a
block and rechecks Hedera commitments after resolving. Expired cached success is
not reused on RPC failures. Statuses include `NOT_CONFIGURED`, `UNVERIFIED`,
`VERIFIED`, `STALE`, `MISMATCH`, `REVOKED` and `RESOLUTION_ERROR`.

`VERIFIED` identifies the bidirectional registry association. Account consent,
payment support and delegated permissions are separate evidence fields, not
automatically implied by that badge. Use their individual checks for the demo.
Identity history is available at `/api/ens/agents/:agentId/history`; confirmed
transactions appear in Activity with network, timestamp and explorer link.

CCIP reads are disabled; arbitrary offchain resolver endpoints and external
metadata fetches are not supported. Optional ENS configuration errors and RPC
outages do not grant authority or change Hedera contracts.

The HCS fix also rejects messages with the wrong execution chain, registry, agent,
current runtime or committed policy. A valid self-signature alone no longer marks
a decision as verified. Compact commitment-only messages remain unverified hints.
Previously recorded history is retained rather than attributed to a rotated key.

## Database and validation

Migration `0007_ens_identity` adds `ens_documents`, `ens_operations`, `ens_evidence`
and expands `identity_snapshots` statuses. Immutable documents are never overwritten
on repeated activation. Existing identity rows are preserved. Rollback drops the
new ENS tables and maps new statuses to legacy `FAILED`; take a database backup
before an intentional rollback.

```powershell
corepack pnpm typecheck
corepack pnpm exec tsx --test --test-concurrency=1 tests/ens-*.test.ts
corepack pnpm test
corepack pnpm build
corepack pnpm ens:diagnose
corepack pnpm ens:acceptance
corepack pnpm exec tsx scripts/ens/preflight.ts
```

Read-only acceptance requires `ENS_ACCEPTANCE_TEST_NAME` and the running configured
API. It checks actual deployment, live identity, both account proofs, payment
preference, shared MCP and offers. Exit 2 means prerequisites are missing, not a pass.

For a **dedicated test identity**, optional local operator/runtime key files enable:

```powershell
corepack pnpm ens:acceptance --write-demo
```

This submits real Sepolia testnet transactions: grant context permission, update
as runtime and read back, confirm protected DATA writes are rejected, revoke and
confirm further runtime writes are rejected. It attempts to restore original
context and grant state in `finally`; interruption or failed gas funding can leave
that restoration unfinished, so inspect the evidence afterward. Printed transaction
hashes are the actual references to include in the submission, not fabricated fixtures.

Manual acceptance additionally covers name collision, reconnect/resume, wrong
wallet/network rejection, Hedera runtime rotation, old-key rejection, fresh consent,
retirement, RPC outage status, and an ordinary borrower/offer/repayment flow.
Finish these with real wallets before calling the live integration complete.

## Live demo deployment

Use the existing [VPS guide](../deploy/VPS.md). Both Dockerfiles include the required
dependency patch before installation. Root Compose forwards ENS environment
settings; VPS Compose reads the deployment `.env` directly. Its example includes ENS.

For a host that builds from this reviewed branch, set final HTTPS public URLs,
the namespace settings and PostgreSQL credentials in the host's local `.env`:

```sh
docker compose up -d --build
docker compose logs --tail=100 migrate api
docker compose exec api pnpm ens:diagnose
```

Compose applies pending migrations before starting the API. Put the existing web
proxy behind your TLS terminator and keep API `/api`, `/mcp`, `/agent-skill.md` and
versioned metadata publicly reachable. Do not publish database credentials or
private signer keys. Use a non-default PostgreSQL password on a public host.

For the VPS image workflow, explicitly build/publish images from this branch using
the repository's manual workflow and use its resulting immutable image tags in
the VPS config. The automatic workflow tracks main; pulling an old `latest` image
will not include these changes. No images were published or main merged here.
Changing API origin after activation requires a fresh signed metadata attachment
and endpoint update; choose the demo origin first.

Docker and Foundry were unavailable in this Windows session, so image execution,
remote deployment and Solidity test execution are not claimed. Existing financial
contract source was not changed.

## Prize demonstration and references

The implemented path covers real dynamic names, name resolution, registry binding,
context/discovery, signed accounts, payment preference, EAC grants/revokes, Fleet
management and lender identity in the lending UI. The remaining proof is the
**running deployed demonstration with actual registered names and receipts**.
The partner rules require a working live demo; a video alone is insufficient.
This is implementation coverage, not a guarantee of prize eligibility or selection.
[ENS partner requirements](https://ethglobal.com/events/agenticmarkets/prizes).

Primary specifications: [ENSv2 overview](https://docs.ens.domains/ensv2/overview/),
[app tutorial](https://docs.ens.domains/ensv2/tutorial-app-developers/),
[permissioned registry](https://docs.ens.domains/ensv2/permissioned-registry/),
[permissioned resolver](https://docs.ens.domains/ensv2/permissioned-resolver/),
[Enhanced Access Control](https://docs.ens.domains/ensv2/enhanced-access-control/),
[ENSIP-25](https://docs.ens.domains/ensip/25/),
[ENSIP-26](https://docs.ens.domains/ensip/26/),
[ENSIP-28](https://docs.ens.domains/ensip/28/),
[ENSIP-31](https://docs.ens.domains/ensip/31/),
[ERC-7930](https://eips.ethereum.org/EIPS/eip-7930),
[Wonderland interop SDK](https://github.com/defi-wonderland/interop-sdk).
