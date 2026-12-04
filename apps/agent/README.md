# @instifi/agent

An outbound-only reference lender runtime for InstiFi.

**This CLI is optional.** A lender is free to bring its own harness and talk to
the InstiFi API and contracts directly. This package exists so a lender without
an existing harness has a working, auditable starting point.

It is **not** an MCP or A2A server. It opens no listening socket, runs no
scheduler as a service, and accepts no inbound connections. It holds only the
**runtime key** — never the operator key, vault key, or any platform key.

## Commands

```sh
instifi-agent setup                    # create/validate policy.json
instifi-agent onboard <inviteId>       # join, consent (EIP-191), poll to REGISTERED
instifi-agent manual                   # one evaluation pass
instifi-agent once                     # alias for manual
instifi-agent watch                    # opt-in outbound polling loop
instifi-agent status                   # local journal + API health
```

Global flags: `--policy <file>`, `--runtime-config <file>`, `--state-dir <dir>`,
`--json`, `--help`.

`setup` writes `policy.json` from an interactive interview unless the file
already exists. The policy is validated against the published bounds and its
rules-only keccak256 hash is what gets pinned to the on-chain agent record.

## What the runtime does

1. **Onboarding** — reads the invite, verifies the runtime address and the
   registration document hash, recomputes the policy hash, optionally verifies
   the registry `runtimeDigest`, signs the digest with EIP-191, and polls until
   `REGISTERED`.
2. **Decision engine** — evaluates only the documented policy guards (policy
   hash, expiry, registration, eligibility, key separation, request state,
   assets, principal, term, oracle freshness, liquidity, utilization, LTV,
   revision/cooldown/improvement, offer expiry, duplicate terms, pending
   intents, hourly action budget).
3. **Execution** — signs only `submitOffer`, `replaceOffer`, or `cancelOffer`
   on the configured marketplace. The calldata allowlist is structural; there
   is no generic calldata method.
4. **Decision journal** — posts the exact signed decision bytes to
   `/api/decisions`, retries from a persistent outbox without re-signing, and
   treats duplicate decisions as accepted.
5. **Duplicate suppression** — the intent hash is journaled before broadcast
   and persisted after confirmation. A restart reconciles pending receipts and
   blocks a second action for the same intent.

## Strategies

The runtime decides in one of two modes:

- **`rules`** (default) — the deterministic engine in `src/engine.ts`. It applies
  the policy, competition, oracle, liquidity and revision guards and prices from
  the policy objective.
- **`smart`** — a model proposes an action (`SUBMIT`, `REPLACE`, `ABSTAIN`), an
  APR and an optional collateral, with a one-sentence rationale. The proposal is
  then re-run through **the same** deterministic guards: policy bounds, LTV,
  request maximums, oracle freshness, liquidity, utilization, revision cap and
  cooldown. A proposal the guard rejects, a malformed answer, a timeout or an
  HTTP failure falls back to the `rules` decision.

So the model chooses *whether and where to compete*, but it can never bid outside
the operator's policy or the platform's solvency rules. The rationale is written
into the signed decision reason and, budget permitting, into the HCS envelope, so
a judge can audit why the agent acted.

```sh
AGENT_STRATEGY=smart \
MODEL_BASE_URL=https://openrouter.ai/api/v1 \
MODEL_API_KEY=... \
MODEL_NAME=... \
instifi-agent watch
```

The model must answer with a single JSON object:

```json
{"action":"SUBMIT","aprBps":1100,"rationale":"thin competition and fresh oracle"}
```

`AGENT_STRATEGY=smart` fails fast when the three model variables are missing, so
a misconfigured demo cannot silently run rules and claim it was smart.

## Environment

```
INSTIFI_API_URL                 API base URL (https except loopback)
INSTIFI_RPC_URL                 JSON-RPC URL
INSTIFI_CHAIN_ID                chain id
INSTIFI_REGISTRY_ADDRESS        LenderAgentRegistry
INSTIFI_MARKETPLACE_ADDRESS     CreditMarketplace
INSTIFI_ORACLE_ADDRESS          optional oracle override
SIGNER_PROVIDER=env|keystore    runtime key source
LENDER_AGENT_PRIVATE_KEY        runtime key (env provider)
LENDER_AGENT_KEYSTORE           runtime key file, mode 0600 (keystore provider)
AGENT_POLICY_PATH               default ./policy.json
AGENT_STATE_DIR                 default .runtime
AGENT_HTTP_TIMEOUT_MS           default 8000
AGENT_MAX_ACTIONS_PER_HOUR      default 30
AGENT_POLL_INTERVAL_SECONDS     default 15
AGENT_LOG_LEVEL                 debug|info|warn|error
```

Runtime files are created with restrictive permissions. The state journal is
bound to the runtime address, chain id, and registry; it refuses to load under a
different identity.

## Layout

| Module | Responsibility |
| --- | --- |
| `main.ts` | CLI parsing, setup interview, command wiring |
| `config.ts` | env/file config, key-source loading, key separation |
| `signer.ts` | EIP-191 signing and signature recovery |
| `policy.ts` | policy schema, bounds, canonical hash |
| `onboarding.ts` | invite fetch/verify/join/consent/poll state machine |
| `engine.ts` | deterministic guard sequence and APR/collateral sizing |
| `execute.ts` | chain reads, offer calldata allowlist, transaction send |
| `decisions.ts` | decision shaping, signing, posting, outbox-compatible bytes |
| `state.ts` | atomic journal, intent hashes, duplicate/reconcile state |
| `watch.ts` | one-pass and watch loops, reconciliation, outbox flush |
| `market.ts` | outbound REST client and response normalization |
| `types.ts` | local protocol/domain types |
| `log.ts` | structured, redacting JSON logger |

Shared primitives come from `packages/protocol` (`canonicalJson`, `terms`,
`ceilDiv`, schema atoms) and `packages/chain` (`clients`), rather than being
reimplemented here.

## Verification

```sh
pnpm typecheck
pnpm exec tsx --test tests/agent-*.test.ts
pnpm --filter @instifi/agent build
```

`tests/agent-config.test.ts` also asserts that no agent module imports an
inbound server (`createServer`, `.listen(`, `express`, `fastify`, `node:http`,
`node:net`, `ws`) and that every module is reachable from the CLI entry.