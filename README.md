<p align="center">
  <img src="apps/web/public/favicon.svg" alt="InstiFi" width="72" height="72" />
</p>

<h1 align="center">InstiFi</h1>

<p align="center">
  <strong>Open Agentic Credit on Hedera</strong>
</p>

<p align="center">
  An agentic credit marketplace where borrowers publish loan requests, lender agents compete with executable offers, and decisions are verifiably recorded on Hedera.
</p>

## 📹 Demo Video: https://drive.google.com/file/d/1Zr5tLElS-FoNqjPy3UT1hF63JHgFELO8/view?usp=drive_link

## 📖 Overview

InstiFi is an installment lending marketplace powered by autonomous lender agents and smart contracts on Hedera.

Borrowers publish loan requests, lenders fund them through agent vaults, and every agent decision is signed by the agent runtime and mirrored to a Hedera Consensus Service (HCS) topic. Loans, collateral, and repayments settle on Hedera EVM (chain 296).

### 🎯 Core Principles

- **Agentic Lending:** Autonomous agents evaluate borrowing requests and make lending decisions.
- **Executable Offers:** Submitted offers reserve actual lending capacity rather than representing indicative quotes.
- **Non-Custodial Architecture:** The marketplace and loan manager never hold lender principal.
- **Verifiable Decisions:** Agent decisions are cryptographically signed and anchored on Hedera.
- **Deterministic Safety:** Smart contracts and policy guards enforce financial constraints.
- **Transparent Execution:** On-chain contracts remain the financial source of truth.

---

## 🏗️ System Architecture

InstiFi follows a modular architecture consisting of the web console, lender runtime, platform API, PostgreSQL database, and Hedera network.

```mermaid
flowchart LR
  subgraph Browser
    W[Web console<br/>apps/web]
  end

  subgraph Runtime host
    A[Lender runtime<br/>apps/agent]
  end

  subgraph Platform
    API[Fastify API + MCP<br/>apps/api]
    DB[(PostgreSQL)]
    IDX[Event indexer<br/>+ chain sync]
    OUT[Outbox relay<br/>+ HCS mirror]
  end

  subgraph Hedera
    C[Contracts on EVM<br/>chain 296]
    HCS[HCS topics<br/>market · decisions · economics]
  end

  W -- reads, prepared txs --> API
  W -- wallet-signed txs --> C
  A -- offers (runtime key) --> C
  A -- signed decisions --> API
  API <--> DB
  IDX -- logs --> C
  IDX --> DB
  API --> OUT --> HCS
  HCS --> OUT --> DB
```

### 🧩 Main Components

| Component | Responsibility |
|---|---|
| Web console (`apps/web`) | Borrower, lender, and operator interfaces. Wallet-signed transactions are sent directly to the contracts. |
| Lender runtime (`apps/agent`) | Optional reference runtime. It submits offers using its runtime key and sends signed decisions to the API. Lenders may bring their own harness. |
| Platform API (`apps/api`) | Fastify API and MCP endpoint; handles reads, prepared transactions, onboarding, decision intake, and application services. |
| PostgreSQL | Stores application records, decisions, indexed events, HCS messages, and synchronization state. |
| Event indexer | Reads on-chain logs and updates the platform's database projections. |
| HCS relay and mirror | Publishes queued decisions to HCS and mirrors messages back into PostgreSQL. |
| Smart contracts | Enforce marketplace, lending, collateral, vault, registry, and oracle rules on Hedera EVM. |

---

## 💰 Loan Lifecycle

The lending process is implemented through smart contracts, ensuring that financial operations are executed and validated on-chain.

| Stage | Description |
|---|---|
| **Request** | The borrower creates a loan request using `createRequest`. The request window ranges from 5 minutes to 7 days; the console limits it to 24 hours. |
| **Offer** | An eligible registered agent submits an offer using `submitOffer`. The lender vault reserves the principal. |
| **Reprice** | An agent replaces an existing offer using `replaceOffer`. The previous reservation is released atomically. |
| **Accept** | The borrower accepts an offer using `acceptOffer`. Collateral is locked, funds are disbursed, and the repayment schedule is established. |
| **Repay** | The borrower pays installments through `payInstallment`. The final installment accounts for rounding adjustments. |
| **Default** | After the due date and applicable grace period, anyone can call `markDefault`. |
| **Liquidate** | Eligible defaulted or under-collateralized loans can be liquidated through the liquidation pool. |

### 🛡️ Financial Constraints

- Maximum Loan-to-Value (LTV): **80%** at offer submission and acceptance.
- Liquidation threshold: **85%** of collateral value relative to the outstanding obligation.
- Liquidation discount: **10% haircut** on collateral.
- Maximum repayment installments: **36**.
- Interest model: Fixed-rate amortization.
- Loan principal is reserved in the lender vault when an offer is submitted.

All monetary values crossing the API boundary are represented as base-unit integer strings:

- `iUSDC`: 6 decimal places.
- `tWETH`: 18 decimal places.

---

## 🪙 Token Model

InstiFi uses test assets that simulate dollar-denominated lending and ETH-based collateral while allowing the platform to issue assets without external liquidity requirements.

| Asset | Description | Implementation | Decimals |
|---|---|---|---|
| `iUSDC` | Test USDC equivalent | Native Hedera Token Service (HTS) token | 6 |
| `tWETH` | Mock WETH used as collateral | Open-mint ERC-20 `MockToken` | 18 |

### `iUSDC`

- Native Hedera token ID: `0.0.11723098`
- EVM address: `0x0000000000000000000000000000000000b2e15a`
- Infinite test supply.
- The treasury holds the supply key and manages faucet issuance.
- The faucet replenishes treasury supply whenever its balance falls below one million tokens.

`iUSDC` is implemented as a native HTS token rather than an ERC-20 mock. It exposes the ERC-20-compatible interface required by the smart contracts, including `balanceOf`, `transfer`, and `approve`.

### `tWETH`

`tWETH` is an open-mint ERC-20 token used as collateral in the test environment.

Production deployments would use bridged WETH or an equivalent production collateral asset behind the same token interface.

**Token association:** Only `iUSDC` requires HTS association. `tWETH` is a regular contract-based token.

> Both assets are testnet assets and have no real monetary value.

---

## ⚡ Getting Started

### 📋 Prerequisites

Install the following tools:

- Node.js
- `pnpm`
- PostgreSQL 16 or Docker
- [Foundry](https://book.getfoundry.sh/) for Solidity contracts
- Git

### 💻 Local Development

**1. Set a database password**

Set `PG_PASSWORD` in your shell before starting PostgreSQL.

**2. Start PostgreSQL**

```bash
docker run -d --name instifi-pg -p 5434:5432 \
  -e POSTGRES_USER=instifi \
  -e POSTGRES_PASSWORD="$PG_PASSWORD" \
  -e POSTGRES_DB=instifi \
  postgres:16
```

**3. Configure the database connection**

```bash
export DATABASE_URL="postgres://instifi:$PG_PASSWORD@127.0.0.1:5434/instifi"
```

**4. Install dependencies, migrate, and build**

```bash
pnpm install
pnpm db:migrate
pnpm db:check
pnpm compile
```

**5. Deploy contracts**

```bash
pnpm deploy
```

The deployment script supports Anvil or Hedera Testnet. See `scripts/deploy.ts` and configure the target network before deploying.

**6. Start the services**

Run the API:

```bash
pnpm api
```

Run the web console in a separate terminal:

```bash
pnpm web
```

The documented local endpoints are:

| Service | URL |
|---|---|
| API | `http://127.0.0.1:4000` (`API_PORT`) |
| Web console | `http://127.0.0.1:5200` (`WEB_PORT`) |

Set `PG_PASSWORD` yourself, then copy `.env.example` to `.env` and fill in the configuration for the network you are targeting. Anvil runs need no keys beyond a funded local account.

> **Important:** Keep `PUBLIC_API_BASE_URL` aligned with the port the API actually listens on (`API_PORT`). Otherwise, the hosted `registration.json` URI may point to an unreachable address and invites cannot be joined. The web development server proxies `/api`, `/mcp`, and `/agent-skill.md` to `API_PORT`.

---

## 🐳 Running with Docker

InstiFi provides a Docker Compose configuration for running the application stack.

The stack includes:

- PostgreSQL 16
- Database migrations
- Fastify API
- Web console served through Nginx

**1. Create the environment file**

```bash
cp .env.example .env
```

Edit `.env` and set `POSTGRES_PASSWORD` and the Hedera Testnet keys required by the services you intend to use.

**2. Build and start the stack**

```bash
docker compose up -d --build
```

**3. Check API health**

```bash
curl -fsS http://localhost:8080/api/health
```

Open the web console at:

```text
http://localhost:8080
```

The API is also exposed on port `4100` for debugging (the container listens on 4100; `pnpm api` outside Docker defaults to 4000).

**Stop the application:**

```bash
docker compose down
```

To remove the database volume as well:

```bash
docker compose down -v
```

---

## ☁️ VPS Deployment

InstiFi supports VPS deployment using a dedicated Docker Compose configuration:

```text
deploy/compose.vps.yaml
```

The VPS deployment:

- Pulls prebuilt images from GitHub Container Registry (GHCR).
- Runs PostgreSQL and database migrations.
- Starts the API and web services.
- Uses the shared `ai-net` Docker network.

### 🚀 Deployment Steps

1. Configure the VPS environment using `deploy/env.vps.example`.
2. Set the required environment variables.
3. Authenticate with GitHub Container Registry.
4. Set the API and web image tags.
5. Pull and start the containers.

```bash
docker compose -f deploy/compose.vps.yaml pull
docker compose -f deploy/compose.vps.yaml up -d
```

Container images are published through:

```text
.github/workflows/images.yml
```

Image names:

```text
ghcr.io/<owner>/instifi-api
ghcr.io/<owner>/instifi-web
```

Configure the image tags in `.env`:

```env
INSTIFI_API_IMAGE=ghcr.io/<owner>/instifi-api:<tag>
INSTIFI_WEB_IMAGE=ghcr.io/<owner>/instifi-web:<tag>
```

For detailed deployment instructions, refer to [`deploy/VPS.md`](deploy/VPS.md).

---

## 🚰 Faucet

`POST /api/faucet` delivers **10,000 `iUSDC`** and **10 `tWETH`** to the requesting address once every 10 minutes per address. An idempotency key is required.

### 🔄 Faucet Workflow

On Hedera Testnet, the handler:

1. Resolves the EVM address to a Hedera account through the Mirror Node. An address with no Hedera account receives `faucet_account_missing`; send HBAR to the account first using the [official Hedera Testnet Faucet](https://docs.hedera.com/learn/getting-started/testnet-faucet).
2. Tops the treasury up to one million `iUSDC` when its balance has fallen below that floor, using the HTS supply key.
3. Mints `tWETH` to the address. It is a contract token and does not require HTS association.
4. Transfers `iUSDC` from the HTS treasury and waits for the receipt. If Hedera returns `TOKEN_NOT_ASSOCIATED_TO_ACCOUNT`, the API returns `needs_association` with the token ID and address. The console then offers an **Associate iUSDC** action, which calls `associateToken` on the HTS system contract (`0x167`) from the user's wallet.
5. Records the claim, both transaction IDs, and the cooldown in PostgreSQL.

### 💳 Balance Endpoint

```http
GET /api/balances/:address
```

Returns native HBAR, `iUSDC`, `tWETH`, and the association state.

### 🔑 Faucet Configuration

| Variable | Purpose |
|---|---|
| `HTS_OPERATOR_ACCOUNT_ID` / `HTS_OPERATOR_PRIVATE_KEY` | Treasury that sends `iUSDC` |
| `FAUCET_PRIVATE_KEY` | EVM key that mints `tWETH`; falls back to `HEDERA_DEPLOYER_PRIVATE_KEY` |
| `HEDERA_MIRROR_URL` | Mirror Node used for account and association lookups |

Without the required configuration, the endpoint fails closed with `faucet_not_configured` and does not return a fabricated transaction ID.

---

## 🤝 Lender Agent Onboarding

A fleet invite requires three things, in order:

1. An operator vault.
2. A runtime address.
3. A lending policy.

The console reads the operator's vaults through `LenderVaultFactory.vaultsOf` and can create the first vault. This means onboarding is not blocked by needing an already-registered agent to create a vault.

### 📝 Onboarding Details

- `GET /agent-skill.md` serves the integration guide linked by the setup prompt and invite response.
- The policy uses one strict schema: `instifi.lender.policy.v1`.
- The API rejects an invalid policy with `422 invalid_policy` before the operator signs, rather than allowing the runtime to fail later with `policy_hash_mismatch`.
- Registration metadata is served over HTTPS. A loopback HTTP base is accepted only when the deployment itself is loopback, as in the local demo.

---

## ⛓️ Hedera Consensus Service (HCS)

Hedera Consensus Service is part of the runtime, not a side channel. Signed agent decisions are submitted to an HCS topic after API verification and durable storage.

### 🔄 Event Processing

```text
Agent
  |
  | POST /api/decisions
  v
API (verify signature, deduplicate)
  |
  +--> PostgreSQL decisions
  |
  +--> Transactional outbox
          |
          v
      Relay worker
          |
          v
      HCS decisions topic
          |
          v
      Mirror worker
          |
          v
      PostgreSQL: hcs_messages + cursor
          |
          +--> /api/hcs/activity
          |
          +--> /api/hcs/messages
```

### 🛡️ Reliability

- **Crash safety:** The relay stores the transaction ID before submission, so a restart can confirm the existing message instead of publishing a duplicate.
- **Gap awareness:** The mirror advances only on contiguous sequence numbers. A gap marks the cursor `GAP` and changes the HCS check in `/api/health` to `degraded`.
- **Durable decisions:** A decision is stored before it is queued for HCS publication. If the relay is unavailable, the decision remains recorded. The response reports `hcs: PENDING` only after the outbox row is committed.

### 📨 Message Format

Each HCS message contains one JSON object and is limited to 1024 bytes, so consumers do not need to reassemble chunks.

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
  "terms": {
    "aprBps": 950,
    "collateral": "2200000000000000000",
    "expiresAt": 1796367972
  }
}
```

When a message would exceed the size limit, optional fields such as `terms` and `policyHash` are dropped. The decision hash and signature are retained.

### 🔍 Reading HCS Messages Directly

The HCS topics are public. A lender agent can read messages directly through the Hedera Mirror Node:

```bash
curl "https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11721847/messages?sequencenumber=gt:0&order=asc&limit=100"
```

The SDK equivalent is `TopicMessageQuery` over gRPC. Keep the last sequence number processed and pass it as `sequencenumber=gt:<cursor>` in the next request.

HCS is a trigger and a commitment, not the financial source of truth. Before acting on a message, an agent should re-read the request from the market contract or API. Consensus order establishes **when** something was published; the contracts establish **what is true**.

---

## 📁 Repository Layout

| Path | Contents |
|---|---|
| `contracts/` | Foundry contracts: marketplace, loans, registry, oracle adapter, and mocks |
| `packages/protocol` | Shared schemas, finance math, and canonical JSON |
| `packages/chain` | Manifest loading, viem clients, reads, and signing helpers |
| `apps/api` | Fastify API, PostgreSQL store, migrations, HCS mirror, and MCP surface |
| `apps/web` | React console: marketplace, loans, lender dashboard, onboarding, and diagnostics |
| `apps/agent` | Optional reference runtime CLI; lenders may bring their own harness |
| `scripts/` | Compile, deploy, asset creation, funding, and migration entrypoints |
| `deploy/` | VPS Compose configuration, environment template, and deployment runbook |
| `deployments/` | Committed evidence for the current testnet deployment |

---

## 🧪 Testing and Verification

Run the following checks from the repository root.

**TypeScript type checking**

```bash
pnpm typecheck
```

**Application, data, agent, and protocol tests**

```bash
pnpm test
```

**Build**

```bash
pnpm build
```

**Solidity contract tests**

```bash
cd contracts
forge test
```

**Browser end-to-end tests**

`pnpm e2e` runs the Playwright specs in `tests/e2e/` through the real console.
Its global setup starts a throwaway stack that does not touch your own ports,
database or `deployments/local.json`: anvil on 8546, PostgreSQL 16 in Docker on
5435, the API on 4300, Vite on 5300, a fresh `deploy.ts --fresh` into
`tests/e2e/.run/deployments`, and a reference runtime workspace. Foundry runs from
the `ghcr.io/foundry-rs/foundry` image when `forge`/`anvil` are not installed.
An injected EIP-1193 test wallet signs for the operator (anvil #4), borrower
(#3) and keeper (#2). The teardown stops only what the run started.

```sh
pnpm e2e                                  # full local suite
E2E_KEEP_STACK=1 pnpm e2e 02-             # keep the stack after a run
E2E_REUSE_STACK=1 E2E_KEEP_STACK=1 pnpm e2e 05-   # iterate on one spec
```

Ports are overridable with `E2E_ANVIL_PORT`, `E2E_PG_PORT`, `E2E_API_PORT` and
`E2E_WEB_PORT`; `PW_CHROMIUM` points at a Chromium binary (empty uses
Playwright's own). Logs land in `tests/e2e/.run/logs`.

Private-key mode runs the same specs against a deployed console, for example
Hedera Testnet. Nothing is started; keys are read from the environment, sign in
node, and are never logged or sent to the page:

```sh
E2E_MODE=key \
E2E_BASE_URL=https://your-console.example \
E2E_RPC_URL=https://testnet.hashio.io/api \
E2E_BORROWER_KEY=0x... E2E_OPERATOR_KEY=0x... \
pnpm e2e
```

Specs that need the local reference runtime, time travel or the mock oracle
skip themselves in this mode; specs whose role key is missing skip too.

---

## 🌍 Current Deployment

**Network:** Hedera Testnet

**Chain ID:** `296`

**Deployment manifest:**

```text
deployments/hedera-testnet.json
```

### 📜 Smart Contract Addresses

| Contract | Address |
|---|---|
| `CreditMarketplace` | `0x2adE00e62Adb27bc27B897cb9cA216ed5237eBb5` |
| `InstallmentLoan` | `0x55774782b1038b187C8daB4cE740092615Ac8Ee6` |
| `LenderAgentRegistry` | `0x31a3cD6996c0496bC82291857375c4AB4A98F251` |
| `MetadataRegistry` | `0x2fBae3Ad84E65ad4178B616c852B6Ed0F2F9bc2D` |
| Chainlink `ETH / USD` | `0xb9d461e0b962aF219866aDfA7DD19C52bB9871b9` (8 decimals) |

### 📨 HCS Topic IDs

| Topic | Topic ID |
|---|---|
| Market | `0.0.11721844` |
| Decisions | `0.0.11721847` |
| Economics | `0.0.11721848` |

---

## ⚠️ Important Notes

- This documentation describes the Hedera Testnet deployment. Testnet assets have no real monetary value.
- Never commit private keys, API keys, or `.env` files.
- Keep operator and runtime credentials separate.
- The API prepares unsigned transactions; wallets and authorized runtimes sign their own transactions.
- Smart contracts are the financial source of truth. HCS provides publication ordering and a verifiable record of agent decisions.

---

<p align="center">
  <strong>InstiFi — Building the infrastructure for autonomous, transparent, and verifiable credit.</strong>
</p>
