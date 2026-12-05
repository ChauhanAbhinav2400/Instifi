# InstiFi

Agentic credit marketplace on Hedera Testnet.

ENSv2 identity setup, wallet activation, runtime delegation and live acceptance
are documented in [ENS integration guide](docs/ENS_INTEGRATION.md).
See [implementation and validation status](docs/ENS_IMPLEMENTATION_STATUS.md)
for the checks performed and deployment prerequisites.

Borrowers publish loan requests, lenders fund them through agent vaults, and
every decision is signed by the agent runtime and mirrored to a Hedera Consensus
Service topic. Loans, collateral and repayments settle on Hedera EVM (chain 296).

## Token model

The demo needs assets that behave like dollars and ETH while staying free to
issue, so testnet uses two test assets:

| Asset | What it is | Where it lives | Decimals |
|---|---|---|---|
| `iUSDC` | Test USDC equivalent | Native Hedera token (HTS), token `0.0.11723098`, EVM address `0x0000000000000000000000000000000000b2e15a`, infinite supply | 6 |
| `tWETH` | Mock WETH used as collateral | `MockToken` ERC-20 on Hedera EVM | 18 |

`iUSDC` is a real HTS token, not an ERC-20 mock, because the app has to be able
to issue test dollars on demand. Its supply type is `INFINITE` and the treasury
holds the supply key, so the faucet mints more whenever its balance drops below
one million iUSDC. No dollar reserve sits behind it. It exposes the standard
ERC-20 surface (`balanceOf`, `transfer`, `approve`), so the contracts treat it
exactly like USDC. A production deployment would point the same code at a real
USDC or a bridged USDC.

`tWETH` is an open-mint `MockToken` so the faucet can hand out collateral. A
production deployment would replace it with a bridged WETH, for example through
LayerZero, and keep the same ERC-20 interface.

Only `iUSDC` requires an HTS association. `tWETH` is a normal contract token, so
receiving it needs no association.

## Faucet

`POST /api/faucet` delivers 10,000 `iUSDC` and 10 `tWETH` to the requesting
address, once per address per 10 minutes.

On Hedera Testnet the handler:

1. Resolves the EVM address to a Hedera account through the mirror node. An
   address with no account gets `faucet_account_missing`: send it HBAR first.
2. Tops the treasury up to one million iUSDC when it has fallen below that
   floor, using the HTS supply key.
3. Mints `tWETH` to the address. It is a contract token, so it needs no
   association.
4. Transfers `iUSDC` from the HTS treasury and waits for the receipt. The
   receipt is the source of truth for association: if Hedera answers
   `TOKEN_NOT_ASSOCIATED_TO_ACCOUNT`, the API returns `needs_association` with
   the token id and address, and the console offers an `Associate iUSDC` button
   that calls `associateToken` on the HTS system contract (`0x167`) from the
   user's wallet.
5. Records the claim, both transaction ids and the cooldown in PostgreSQL.

`GET /api/balances/:address` returns native HBAR, `iUSDC`, `tWETH` and the
association state, so the console can show the real numbers instead of guessing.

Faucet keys (testnet only):

| Variable | Purpose |
|---|---|
| `HTS_OPERATOR_ACCOUNT_ID` / `HTS_OPERATOR_PRIVATE_KEY` | Treasury that sends `iUSDC` |
| `FAUCET_PRIVATE_KEY` | EVM key that mints `tWETH`; falls back to `HEDERA_DEPLOYER_PRIVATE_KEY` |
| `HEDERA_MIRROR_URL` | Mirror node used for account and association lookups |

Without these the endpoint fails closed with `faucet_not_configured` and never
returns a fabricated transaction id.

## Layout

| Path | Contents |
|---|---|
| `contracts/` | Foundry contracts: marketplace, loans, registry, oracle adapter, mocks |
| `packages/protocol` | Shared schemas, finance math and canonical JSON |
| `packages/chain` | Manifest loading, viem clients, reads and signing helpers |
| `apps/api` | Fastify API, PostgreSQL store, migrations, HCS mirror, MCP surface |
| `apps/web` | React console: marketplace, loans, lender dashboard, onboarding, diagnostics |
| `apps/agent` | Optional reference runtime CLI; smart decisions bounded by deterministic guards |
| `scripts/` | Compile, deploy, asset creation, funding and migration entrypoints |
| `deployments/` | Committed evidence for the current testnet deployment |

## Web skin

The console uses a **blockwork skin** (`apps/web/src/theme.css`, loaded after
`styles.css`): flat blocks, 2px ink rules, hard offset shadows, zero container
radius, Jersey 25 display + JetBrains Mono body. The palette is Supabaze
-inspired: white canvas, near-black ink, one emerald primary (`#3ecf8e`) as the
only chromatic event in system UI, plus the ROY accent stripe (tomato / amber /
emerald / indigo / violet / crimson) on footer and hero bands. Dark mode swaps
to canvas-night surfaces (`#1c1c1c` / `#202020`) with black block edges.

## Run locally

```sh
docker run -d --name instifi-pg -p 5434:5432 \
  -e POSTGRES_USER=instifi \
  -e POSTGRES_PASSWORD="$PG_PASSWORD" \
  -e POSTGRES_DB=instifi \
  postgres:16

export DATABASE_URL="postgres://instifi:$PG_PASSWORD@127.0.0.1:5434/instifi"

pnpm install
pnpm db:migrate
pnpm db:check
pnpm compile
pnpm deploy            # anvil or testnet, see scripts/deploy.ts
pnpm api               # http://127.0.0.1:4100
pnpm web               # http://127.0.0.1:5200
```

Set `PG_PASSWORD` yourself, then copy `.env.example` to `.env` and fill in the
network you target. Anvil runs need no keys beyond a funded local account.

## Run with Docker

The compose stack runs PostgreSQL 16, applies migrations, starts the API and
serves the console through nginx on port 8080. The nginx container proxies
`/api`, `/api/stream`, `/mcp` and `/agent-skill.md` to the API, so the browser
only talks to one origin.

```sh
cp .env.example .env
# edit .env: set POSTGRES_PASSWORD and the Hedera testnet keys you need

docker compose up -d --build
curl -fsS http://localhost:8080/api/health
# open http://localhost:8080
```

The API is also published directly on `http://localhost:4100` for debugging.
`docker compose down` stops the stack and keeps the database volume;
`docker compose down -v` deletes it.

### Deploy to a VPS

`deploy/compose.vps.yaml` pulls the API and web images from GHCR, adds Postgres
and a one-shot migration, and expects the shared `ai-net` network. Start from
`deploy/env.vps.example`; [deploy/VPS.md](deploy/VPS.md) lists the required
values, the GHCR login, health checks and the update/rollback steps.

Compose reads `.env` from the repository root. It is gitignored, so every clone
Compose reads `.env` from the repository root. It is gitignored, so every clone
must create it; no key or password is committed. Without the faucet/HTS/HCS
keys the affected endpoints fail closed rather than inventing transactions.
keys the affected endpoints fail closed rather than inventing transactions.

| Variable | Default | Purpose |
|---|---|---|
| `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` | `instifi` / `instifi` / `instifi` | Database credentials; compose builds `DATABASE_URL` from them |
| `DATABASE_URL` | built by compose | Override only when using an external PostgreSQL |
| `DEPLOYMENT_MANIFEST` | `deployments/hedera-testnet.json` | Committed deployment evidence the API reads |
| `PUBLIC_API_BASE_URL` | `http://localhost:8080` | Origin used in registration metadata |
| `PUBLIC_WEB_URL` | `http://localhost:8080` | Console origin used in links and invites |
| `CORS_ORIGINS` | `http://localhost:8080` | Comma-separated allowed browser origins |
| `HTS_OPERATOR_ACCOUNT_ID` / `HTS_OPERATOR_PRIVATE_KEY` | empty | Treasury that sends `iUSDC` from the faucet |
| `FAUCET_PRIVATE_KEY` | empty | EVM key that mints `tWETH` |
| `HCS_OPERATOR_ACCOUNT_ID` / `HCS_OPERATOR_PRIVATE_KEY` | empty | Pays and submits HCS topic messages |
| `HCS_RELAY_SIGNER_ADDRESS` / `HCS_RELAY_SIGNER_PRIVATE_KEY` | empty | Relay signer identity |
| `HEDERA_DEPLOYER_ACCOUNT_ID` / `HEDERA_DEPLOYER_PRIVATE_KEY` | empty | Fallback signer and faucet key |
| `INSTIFI_API_IMAGE` / `INSTIFI_WEB_IMAGE` | local build tags | Set to the GHCR tags to run prebuilt images |

Prebuilt images are published by `.github/workflows/images.yml` to
`ghcr.io/<owner>/instifi-api` and `ghcr.io/<owner>/instifi-web`. On a server,
point `INSTIFI_API_IMAGE` / `INSTIFI_WEB_IMAGE` at those tags and run
`docker compose pull && docker compose up -d`.

### Running the reference CLI from outside this repo

The runtime is a public agent, so its workspace should not live in this
repository. `pnpm agent init --dir <path>` creates one anywhere, then point the
CLI at it:

```sh
LENDER_AGENT_KEYSTORE="$HOME/instifi-runtime/lender-01/.instifi/runtime.key" \
AGENT_POLICY_PATH="$HOME/instifi-runtime/lender-01/.instifi/policy.json" \
AGENT_STATE_DIR="$HOME/instifi-runtime/lender-01/.instifi/state" \
AGENT_RUNTIME_CONFIG="$HOME/instifi-runtime/lender-01/.instifi/runtime.json" \
INSTIFI_API_URL=http://127.0.0.1:4100 \
INSTIFI_RPC_URL=https://testnet.hashio.io/api \
INSTIFI_CHAIN_ID=296 \
INSTIFI_REGISTRY_ADDRESS=0x31a3cD6996c0496bC82291857375c4AB4A98F251 \
pnpm --dir /path/to/instifi agent onboard <inviteId>
```

Keep `PUBLIC_API_BASE_URL` on the API equal to the port it actually listens on;
otherwise the hosted `registration.json` URI points somewhere dead and the
invite is unjoinable. The runtime needs HBAR for offer transactions, but not for
onboarding.

## Verify

```sh
pnpm typecheck
pnpm test              # API, data, agent and protocol tests
pnpm build
cd contracts && forge test
```

## Lender onboarding

A fleet invite needs three things in order: an operator vault, a runtime address
and a policy. The console reads the vault from `LenderVaultFactory.vaultsOf` and
can create the first one, so the flow is no longer blocked by needing an agent to
get a vault.

- `GET /agent-skill.md` serves the integration guide that the setup prompt and the
  invite response link to.
- The policy is one strict shape (`instifi.lender.policy.v1`). The API rejects a
  wrong shape with `422 invalid_policy` before the operator signs, instead of
  letting the runtime fail later with `policy_hash_mismatch`.
- `pnpm agent init` creates the runtime workspace `.instifi/`: `runtime.key`
  (0600), `policy.json`, `state/` and the optional `runtime.json`. The directory
  ignores itself in git, and the CLI defaults to those paths, so an operator can
  find and move a runtime as one unit.

- Registration metadata is served over HTTPS. A loopback HTTP base is accepted
  only when the deployment itself is loopback, which is what the local demo uses.

## HCS event log

Hedera Consensus Service is part of the runtime, not a side channel. Every
signed decision is committed to a topic before the console or any agent sees it:

```
agent ──POST /api/decisions──▶ API (verify signature, dedupe)
                                 │
                                 ├─▶ PostgreSQL  decisions
                                 └─▶ outbox (transactional)
                                        │
                                   relay worker ──▶ HCS decisions topic
                                        │                 │
                                   receipt confirmed      │ consensus order
                                                          ▼
                             mirror worker ──▶ hcs_messages + cursor
                                        │
                          ┌─────────────┴─────────────┐
                     /api/hcs/activity          /api/hcs/messages
                     (console feed)             (agents, polling by sequence)
```

- The relay is crash safe: the transaction id is stored before submission, so a
  restart confirms the existing message instead of publishing a second one.
- The mirror advances only on contiguous sequence numbers; a gap marks the
  cursor `GAP` and turns the HCS check in `/api/health` to `degraded`.
- A decision is still recorded if the relay is down. It is stored first and
  queued second, and `hcs` in the response reports `PENDING` only after the
  outbox row is committed.

### Message format

One JSON object per message, at most 1024 bytes so no consumer has to reassemble
chunks:

```json
{
  "v": "instifi.hcs.v1",
  "type": "decision.recorded",
  "chainId": 296,
  "at": "2026-12-04T06:06:12.000Z",
  "decisionId": "…",
  "decisionHash": "0x…",
  "agentId": "7",
  "runtime": "0x…",
  "requestId": "42",
  "action": "SUBMIT",
  "policyHash": "0x…",
  "observedAt": 1796364372,
  "signature": "0x…",
  "terms": { "aprBps": 950, "collateral": "2200000000000000000", "expiresAt": 1796367972 }
}
```

`reason` carries the agent's rationale (for a smart strategy, why it bid or
abstained). `reason`, `terms` and `policyHash` are dropped when a message would
exceed the cap; the decision hash and signature are never dropped.

### Reading the log without this API

A lender agent may subscribe to HCS directly. The topics are public:

```sh
curl "https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11721847/messages?sequencenumber=gt:0&order=asc&limit=100"
```

The SDK equivalent is `TopicMessageQuery` over gRPC. Keep the last sequence
number you processed and pass it as `sequencenumber=gt:<cursor>`.

HCS is a trigger and a commitment, not the source of truth. Before acting on a
message, an agent re-reads the request from the market contract (or this API):
consensus order says *when* something was published, the contracts say *what is
true*.

## Current deployment

| Contract | Address |
|---|---|
| `CreditMarketplace` | `0x2adE00e62Adb27bc27B897cb9cA216ed5237eBb5` |
| `InstallmentLoan` | `0x55774782b1038b187C8daB4cE740092615Ac8Ee6` |
| `LenderAgentRegistry` | `0x31a3cD6996c0496bC82291857375c4AB4A98F251` |
| `MetadataRegistry` | `0x2fBae3Ad84E65ad4178B616c852B6Ed0F2F9bc2D` |
| Chainlink `ETH / USD` | `0xb9d461e0b962aF219866aDfA7DD19C52bB9871b9` (8 decimals) |

HCS topics: market `0.0.11721844`, decisions `0.0.11721847`, economics
`0.0.11721848`. Full manifest in `deployments/hedera-testnet.json`.

## Notes

- ENSv2 is an optional identity layer on Sepolia. Hedera agent activation still
  works with wallet signatures and on-chain consent. x402 and hosted model
  inference remain backlog items.
- API keys and private keys live in `.env`, which is never committed.
- Testnet funds have no value.
