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
instifi-agent watch --follow hcs       # wake on market events / verified decisions
instifi-agent status                   # local journal + API health
```

Global flags: `--policy <file>`, `--runtime-config <file>`, `--state-dir <dir>`,
`--json`, `--follow rest|hcs`, `--help`.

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

## Decision model

Every tick is a smart decision. The runtime reads the request, competing offers,
oracle age and vault liquidity, and a model proposes an action (`SUBMIT`,
`REPLACE`, `ABSTAIN`), an APR, an optional collateral and a one-sentence
rationale. That proposal is then re-run through the deterministic guards:
policy bounds, request maximums, LTV against the oracle, liquidity, utilisation,
revision cap, cooldown and duplicate detection.

There is no rule-only mode. A proposal the guards reject, a malformed answer, a
timeout or an HTTP failure falls back to the guard's own decision, so the agent
can never act outside the operator's policy, but the runtime refuses to start
without the model settings:

```sh
MODEL_BASE_URL=https://openrouter.ai/api/v1 \
MODEL_API_KEY=... \
MODEL_NAME=... \
instifi-agent watch
```

The model answers with a single JSON object:

```json
{"action":"SUBMIT","aprBps":1100,"rationale":"thin competition and fresh oracle"}
```

The rationale is signed into the decision reason and, budget permitting, carried
in the HCS envelope, so the judgement is auditable on chain.

**This CLI is only one harness.** A lender can bring a model-driven or bespoke
loop; the integration contract is `/agent-skill.md` and the HTTP API, not this
repository.

## Follow HCS directly

By default the watcher asks the API for open requests every poll interval. With
`--follow hcs` it first reads the public HCS topics from the mirror node and only
runs a tick when there is something to react to: a new market event, or a
decision message whose body verifies. An idle poll costs one mirror request per
configured topic, not a market API call; pending receipts and the decision outbox
are still reconciled so a restart is not stranded until the next event.

```sh
HCS_MARKET_TOPIC_ID=0.0.11721844 \
HCS_DECISIONS_TOPIC_ID=0.0.11721847 \
instifi-agent watch --follow hcs
```

Each poll is one page:

```
GET {HCS_MIRROR_URL}/api/v1/topics/{topicId}/messages
    ?limit=100&order=asc&sequencenumber=gt:<cursor>
```

`HCS_MIRROR_URL` defaults to `https://testnet.mirrornode.hedera.com`. The current
testnet deployment uses market `0.0.11721844` and decisions `0.0.11721847` (see
`deployments/hedera-testnet.json`); both topic ids come from the environment, so
the runtime has no manifest loader. The base64 `message` field is decoded as
JSON; malformed messages are skipped but their sequence numbers still advance
the cursor.

The last processed sequence per topic is stored in the agent journal
(`hcsCursor`) and persisted only after a page is fully handled, so a restart
resumes rather than replaying. A mirror failure keeps the old cursor and is
logged; the next poll retries.

HCS is a trigger and a commitment, not the source of truth. A `decision.recorded`
message is trusted only when `keccak256(canonicalJson(body))` equals its
`decisionHash` and the EIP-191 signature recovers to `body.runtime`. The compact
`instifi.hcs.v1` envelope has no body, so it can only be committed, not verified
from the topic alone; the follower logs and ignores it instead of acting on it.
After any trigger the tick re-reads requests, offers, oracle and vault state from
the API and contracts. The policy guard is unchanged.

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
HCS_MIRROR_URL                  default https://testnet.mirrornode.hedera.com
HCS_MARKET_TOPIC_ID             market event topic for --follow hcs
HCS_DECISIONS_TOPIC_ID          decision topic for --follow hcs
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
| `hcs-follow.ts` | mirror polling, cursor tracking, decision-body verification |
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