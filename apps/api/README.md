# @instifi/api

Fastify 5 + Zod. Money is a base-unit integer string; the API never signs and
never accepts key material (`INV-A05`).

```sh
pnpm api                       # boot on API_HOST:API_PORT (default 127.0.0.1:4000)
pnpm exec tsx --test tests/api-*.test.ts
```

## Routes

Every route is mounted under both `/api` and `/api/v1`. Onboarding is also
mounted under `/onboarding/invites` inside `/api/v1` for the plan's older path.

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/config` | capabilities, contracts, oracle, schedule; 503 `manifest_invalid` when the manifest is missing |
| GET | `/api/health` | every dependency; 503 only when `status=unavailable` |
| GET | `/api/stream` | SSE, `Last-Event-ID` replay, 15s heartbeat, 5 connections/IP |
| GET | `/api/agents` | public directory, `identityConfigured=false` when ENS is off |
| GET | `/api/agents/:id` | detail + pinned onboarding fields |
| GET | `/api/agents/:id/offers` | agent offers |
| POST | `/api/agents/onboard/invite/prepare` | canonical hashes + operator message |
| POST | `/api/agents/onboard/invite` | operator EIP-191 signature, hosted metadata URI |
| GET | `/api/agents/onboard` | operator queue |
| GET | `/api/agents/onboard/:id` | runtime poll endpoint; lazy expiry |
| GET | `/api/agents/onboard/:id/registration.json` | canonical EIP-8004-style document |
| POST | `/api/agents/onboard/:id/join` | single-use, returns the registry `runtimeDigest` |
| POST | `/api/agents/onboard/:id/consent` | EIP-191 over `{ raw: digest }` |
| POST | `/api/agents/onboard/:id/confirm` | verifies receipt, agent, vault, pinned hashes |
| POST | `/api/agents/onboard/:id/cancel` | operator-signed; refuses registered records |
| GET | `/api/market/requests` `/api/market/requests/:id` `/api/market/requests/:id/offers` | projections + offer views |
| POST | `/api/market/prepare/{create-request,offer,replace,cancel,accept,reject,expire,cleanup}` | body carries the resource id |
| POST | `/api/market/requests/prepare-create`, `/api/market/requests/:id/prepare-{offer,replace,cancel,expire}`, `/api/market/offers/:id/prepare-{accept,reject,cancel,cleanup}` | path carries the id |
| GET | `/api/loans` `/api/loans/:id` `/api/loans/:id/schedule` `/api/loans/:id/payments` `/api/loans/:id/recovery` | immutable schedule |
| POST | `/api/loans/prepare/{repay,default,liquidate}` | body carries `loanId` |
| POST | `/api/loans/:id/prepare-{repayment,default,liquidation}` | path carries the id |
| POST/GET | `/api/decisions` | signed runtime envelope; duplicate/replay handling |
| POST | `/api/faucet` | testnet and anvil, 10 minute address cooldown |
| POST/GET/DELETE | `/mcp` | stateless JSON-RPC; GET/DELETE return 405 |

## Prepared actions

`POST` prepare routes return an unsigned payload and never sign:

```json
{
  "action": "market.submitOffer",
  "chainId": 296,
  "tx": {
    "to": "0x…",
    "abi": "contracts/out/CreditMarketplace.sol/CreditMarketplace.json",
    "functionName": "submitOffer",
    "args": ["42", 950, "2200000000000000000", 1767229200],
    "chainId": 296,
    "value": "0"
  },
  "approvals": [],
  "validUntil": 1767222600
}
```

Guards run before the payload is built: bounds, expiry, borrower limits, the
80% LTV rule, oracle freshness, agent eligibility, vault liquidity, duplicate
active offers. Failures are typed (`invalid_bounds`, `oracle_stale`,
`duplicate_active_offer`, `vault_liquidity_insufficient`, …).

## Storage

`DATABASE_URL` absent → in-memory store (used by tests and local demo seeds).
`DATABASE_URL` present → `PostgresStore`, a fail-closed adapter placeholder;
every operation returns `503 unavailable` until a driver is wired behind the
same `ApiStore` port (`src/store.ts`).

Product reads (`agents`, `market`, `loans`, `decisions`) fail closed with
`503 not_configured` when only the in-memory store is available and
`NODE_ENV !== "test"`. `/api/config` and `/api/health` always answer.

## Environment

| Variable | Purpose |
| --- | --- |
| `DEPLOYMENT_MANIFEST` | manifest path (`deployments/local.json`) |
| `API_HOST` / `API_PORT` | listen address |
| `PUBLIC_API_BASE_URL` / `PUBLIC_WEB_URL` | `apiBase`, `metadataURI`, `skillUrl` |
| `CORS_ORIGINS` | comma-separated allowlist |
| `DATABASE_URL` | enables the Postgres port |
| `ENS_ENABLED` / `X402_ENABLED` / `MODEL_ENABLED` | optional capabilities |
| `ORACLE_MAX_AGE_SECONDS`, `LOAN_INTERVAL_SECONDS`, `LOAN_GRACE_SECONDS`, `LIQUIDATION_THRESHOLD_BPS` | schedule defaults |

## MCP catalog

`get_open_requests`, `get_request`, `get_offers`, `list_agents`,
`get_agent_profile`, `get_available_liquidity`, `get_oracle`. All read-only.
Tool failures return `result.isError=true` with a text block shaped
`{"error":"agent_not_found","agentId":"7"}`. `get_available_liquidity` reads the
vault on chain and returns `blockNumber` plus `asOf`.