# ENS implementation and validation status

Updated December 5, 2026. Work is in the inner repository
`C:\Users\chauh\Desktop\Web3_Blockchain\InstiFi\Instifi`, on
`abhinav_develop` for the user-requested ten-commit delivery (initially developed
on `codex/ensv2-integration`). Main was not modified,
merged or pushed. At the user's later request, `.env` was inspected locally and
missing ENS settings appended without displaying secrets or overwriting existing values.
The user has now requested publication as ten commits on `abhinav_develop`.

The requested ENS engineering is implemented. **End-to-end live deployment is
not complete or claimed:** `instifi.eth` is registered, but namespace setup and
agent wallet transactions have not been sent. Use the
[integration and deployment guide](ENS_INTEGRATION.md) for the exact remaining
configuration, wallet actions, commands, official resource links and credential table.

## Implementation coverage

| Area | Implemented behavior | Main files |
|---|---|---|
| Official infrastructure | Pinned official ENSv2 Sepolia ABIs, bytecode diagnostic with compiler immutable masks, separate clients, actual registry traversal and Universal Resolver reads | `deployments/ens-sepolia.json`, `packages/ens/src/abis.ts`, `client.ts`, `scripts/ens/vendor.ts` |
| Namespace | Parent ownership/permission checks, deterministic UserRegistry deployment, parent linking, registrar-only issuer, recovery, collision protection | `packages/ens/src/namespace.ts`, `scripts/ens/namespace.ts`, `EnsNamespace.tsx` |
| Activation / attach | Operator-signed intent, immutable versioned metadata, real dedicated resolver, child issuance to operator, Hedera URI/hash updates preserving policy, resumable operation and exact receipt verification | `apps/api/src/ens/service.ts`, `repository.ts`, `packages/ens/src/plans.ts`, `EnsControls.tsx` |
| ENSIP-25 | Stable `(chain, registry, agentId)` association and matching committed ENS name; current operator/runtime and ownership checks | `standards.ts`, `verifier.ts` |
| ENSIP-26 / MCP | Agent context, web/shared MCP endpoints, `resolve_agent_ens`, profile and offer discovery | `routes/mcp.ts`, `scripts/ens/runtime.ts`, `content/agent-skill.ts` |
| ENSIP-28 | Separate operator/runtime EIP-712 consent, canonical DATA records, expiry and EOA/ERC-1271 verification | `standards.ts`, `scripts/ens/consent.ts`, wallet controls |
| ENSIP-31 | Binary interoperable Hedera HTS loan-token preference and independent verification | `standards.ts`, `plans.ts`, `verifier.ts` |
| Enhanced Access Control | Real per-key grants/revokes for context and endpoints only; dedicated single-name resolver; protected DATA/identity/admin rights stay with operator | `plans.ts`, `service.ts`, `EnsControls.tsx` |
| Rotation / retirement | Stale state on rotation, known-old-runtime permission checks and cleanup, refreshed proofs/profile, explicit cross-network retirement cleanup, retained history | `verifier.ts`, `service.ts`, agent detail controls |
| Product integration | ENS directory search and display, Fleet links/setup, agent evidence and controls, lender evidence at offer acceptance, confirmed activity with timestamps/explorer links | `apps/web/src/features/agents/Ens*.tsx`, `activity/EnsActivity.tsx`, existing pages |
| Durability / failure handling | PostgreSQL operation locks, signed issuance saved before broadcast, receipt merge, immutable documents, evidence history, bounded caches, RPC error states, no arbitrary metadata/endpoint fetches | `repository.ts`, `verifier.ts`, migration 0007 |
| HCS binding | Chain, registry, agent, current runtime and policy validation in API hydration and runtime follower; self-signature alone cannot establish identity | `packages/chain/src/decision-binding.ts`, HCS API/runtime files |
| Deployment | Dependency patch in both Docker builds, ENS environment in Compose/VPS examples, runtime and acceptance commands | Dockerfiles, `compose.yaml`, `deploy/env.vps.example`, `.env.example`, `package.json` |

No financial Solidity contracts, HTS settlement, vault withdrawal rules, policy
schema or model strategy were replaced. Existing Hedera functionality remains the
execution layer. The custom registry is not claimed to implement ERC-8004.

## Checks actually performed

| Check | Result |
|---|---|
| Frozen-lockfile offline reinstall after moving cache into the inner project | PASS: 323 packages reused, no downloads required |
| TypeScript | PASS |
| Focused ENS suite | PASS: 16 tests, zero failures/skips |
| Full regression suite | 225 tests: 212 passed, 3 failed, 10 skipped |
| Comparison with pre-change baseline | Baseline had the same 3 Windows permission failures; no additional regression failures |
| Production Vite build | PASS: 1,628 modules; existing large-chunk warning remains |
| Migration / persistence | PASS in embedded PostgreSQL-compatible PGlite: all migrations, 0007 persistence, immutable documents, evidence, preservation of earlier snapshots, down/up migration |
| Live Sepolia infrastructure reads | PASS: six pinned implementation bytecodes match after compiler immutable masking; root `.eth` link and Universal Resolver presence checked |
| Git whitespace check | PASS; Git reports ordinary LF/CRLF normalization notices |
| Browser visual/wallet acceptance | NOT COMPLETED: browser host unavailable; native Windows browser automation stopped because it could not reliably determine current URL |
| Docker image execution / Foundry tests | NOT RUN: Docker and Forge are unavailable in this environment |
| Production PostgreSQL service / multi-replica stress | NOT RUN: embedded persistence tests are not a live external database deployment test |
| Real namespace, child registration, EAC transactions, rotation/retirement and live demo | BLOCKED pending owner configuration, funded wallets and explicit wallet actions |

The three baseline failures are:

- `agent-config.test.ts`: `keystore_requires_0600_and_regular_file`.
- `agent-scaffold.test.ts`: `init creates a private workspace with a 0600 runtime key`.
- `agent-scaffold.test.ts`: `the agent defaults to the workspace paths and the scaffold key`.

They assert Unix permission semantics on Windows. Key permission checks were not
weakened to make them pass. Ten pre-existing skipped tests remain skipped; they
are not counted as successful coverage.

The ENS tests cover interoperable encoding, malformed data, typed consent binding,
permission restrictions, real service/API logic using injected chain fixtures,
ownership mismatch, expired proof separation, RPC failure, stale runtime state,
signed metadata and preserved policy, invalid mutation inputs, metadata SSRF
rejection, namespace scope/collisions, receipt network/sender/calldata/confirmation
checks, post-transaction readback and optional configuration isolation.
Fixtures are explicitly test data; none are represented as real registered names.

## Evidence and remaining prerequisites

- [Actual read-only Sepolia diagnostic](ens/sepolia-diagnostic.json).
- [Actual acceptance result](ens/live-acceptance.json): infrastructure PASS,
  live agent acceptance BLOCKED because `ENS_ACCEPTANCE_TEST_NAME` is absent.
- Application ENS transaction references: **none generated**. The UI, CLI and
  acceptance script record actual transaction hashes once owners run them.

The latest read-only preflight confirms `instifi.eth` is registered to
`0x8Ad8c6B4f615D8CCacf42BD33Ac116F547d08FCC`, expiring December 5, 2027.
Its namespace setup currently requires three transactions. The predicted registry
is `0xf53B3f1758fB6a5EFA4F91c47fe7742492bc1eBb`; this is **not a deployed address**.
`ENS_NAMESPACE_REGISTRY` is empty, `ENS_ENABLED=0`, and the local database preflight
failed with `ECONNREFUSED` (the configured database endpoint is not accepting
connections). Run `corepack pnpm exec tsx scripts/ens/preflight.ts` to repeat these
checks without writing to a chain or database or printing credentials.

Connect the parent owner wallet, run namespace
setup and copy its generated registry address. Configure PostgreSQL and the final
public API/web origins, migrate, enable ENS and fund the signing wallets with
testnet gas. Use existing lender operator/runtime wallets for agent activation.
An API namespace private key is optional; wallet issuance works without one.
Public RPC URLs and official ENS contract addresses are already supplied.

Run the live acceptance workflow and deploy an accessible demo before claiming
prize readiness. Namespace registration, signatures and transactions cannot be
fabricated by implementation code. ENS records also do not replace Hedera loan
authorization or make parent-owned subnames independent of their parent hierarchy.

## Workspace cleanup

The former outer `.pnpm-store/projects/...` path was a Windows junction to this
same repository, not a second source copy. It was removed safely before relocating
the cache. `.npmrc` now uses the inner `.pnpm-store`; `.gitignore` and
`.dockerignore` exclude it. Dependency reinstallation and checks passed after
relocation. Temporary helper scripts and intermediate logs were removed after
recording these results. The outer `.git` metadata was preserved, not treated as junk.
