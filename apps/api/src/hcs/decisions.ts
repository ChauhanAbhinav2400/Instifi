import { verifyMessage } from "viem";
import { canonicalJson } from "../../../../packages/protocol/src/index.ts";
import { hashBytes, hashCanonicalJson } from "../hashing.ts";
import { agentStatus } from "../service.ts";
import type { ChainReads } from "../chain.ts";
import type { HcsMessageRow } from "../db/store.ts";
import type { ApiStore } from "../store.ts";
import type { Address, AgentRecord, DecisionRecord } from "../types.ts";

/**
 * Turn signed `decision.recorded` HCS messages into local decision rows.
 *
 * The decisions topic is unauthenticated: anyone can write a message that looks
 * like a decision. A message only becomes a stored row when its body recomputes
 * to the advertised hash and its EIP-191 signature recovers to `body.runtime`.
 * Compact messages carry only a commitment and no body, so they are skipped on
 * purpose: there is nothing to verify locally, and faking a row from them would
 * make `verified` a lie. The API that published them keeps the full record.
 */
export async function hydrateDecisionMessages(input: {
  apiStore: ApiStore;
  chain: ChainReads;
  messages: HcsMessageRow[];
  chainId: number;
  /** The deployment's LenderAgentRegistry; a body naming another is skipped. */
  registry?: Address | null;
  now: () => number;
}): Promise<{ inserted: number; skipped: number }> {
  let inserted = 0;
  let skipped = 0;

  for (const message of input.messages) {
    try {
      const record = await hydrateOne(input, message);
      if (record) inserted += 1;
      else skipped += 1;
    } catch {
      // One malformed or duplicate message must not stop the rest of the page.
      skipped += 1;
    }
  }

  return { inserted, skipped };
}

async function hydrateOne(
  input: {
    apiStore: ApiStore;
    chain: ChainReads;
    chainId: number;
    registry?: Address | null;
    now: () => number;
  },
  message: HcsMessageRow,
): Promise<DecisionRecord | null> {
  const payload = message.payload;
  if (message.topicKind !== "decisions") return null;
  if (payload.type !== "decision.recorded") return null;

  const signature = typeof payload.signature === "string" ? payload.signature : null;
  const body = decisionBody(payload.body);
  // No signature or no body means a compact commitment. Skip it deliberately.
  if (!signature || !body) return null;
  // The body names its chain and registry; a decision signed for another
  // deployment must not be replayed onto this topic. Mirrors POST /decisions.
  if (body.chainId !== input.chainId) return null;
  if (input.registry && body.registry.toLowerCase() !== input.registry.toLowerCase()) return null;

  const decisionHash = hashCanonicalJson(body);
  if (typeof payload.decisionHash === "string") {
    if (payload.decisionHash.toLowerCase() !== decisionHash.toLowerCase()) return null;
  } else if (payload.decisionHash !== undefined) {
    return null;
  }

  const valid = await verifyMessage({
    address: body.runtime as Address,
    message: canonicalJson(body),
    signature: signature as `0x${string}`,
  }).catch(() => false);
  if (!valid) return null;

  if (await input.apiStore.getDecision(body.decisionId)) return null;

  let agent = await input.apiStore.getAgent(body.agentId);
  if (!agent) {
    const raw = await input.chain.getAgent(body.agentId).catch(() => null);
    if (!raw) return null;
    agent = agentFromChain(input.chainId, body.agentId, raw);
    await input.apiStore.upsertAgent(agent);
  }
  // The signature only proves `body.runtime` signed it; that key must be the
  // runtime registered for the agent, and the policy must be the pinned one,
  // exactly as POST /decisions enforces.
  if (agent.runtime.toLowerCase() !== body.runtime.toLowerCase()) return null;
  if (agent.policyHash && agent.policyHash.toLowerCase() !== body.policyHash.toLowerCase()) {
    return null;
  }

  const record: DecisionRecord = {
    decisionId: body.decisionId,
    decisionHash,
    chainId: input.chainId,
    registry: body.registry as Address,
    agentId: body.agentId,
    runtime: body.runtime as Address,
    requestId: optionalString(body.requestId),
    kind: body.kind,
    action: body.action,
    terms: termsOf(body.terms),
    policyHash: body.policyHash as `0x${string}`,
    oracle: oracleOf(body.oracle),
    observedAt: body.observedAt,
    txHash: optionalString(body.txHash) as `0x${string}` | null,
    reason: body.reason,
    signature: signature as `0x${string}`,
    signatureHash: hashBytes(signature as `0x${string}`),
    receivedAt: input.now(),
    source: "HCS",
    hcs: {
      topicId: message.topicId,
      sequence: message.sequenceNumber,
      consensusTimestamp: message.consensusTimestamp,
    },
  };

  await input.apiStore.insertDecision(record);
  await input.apiStore.upsertAgent({
    ...agent,
    lastDecision: {
      decisionId: record.decisionHash,
      action: record.action,
      requestId: record.requestId,
      timestamp: record.observedAt,
    },
  });
  return record;
}

interface SignedBody {
  decisionId: string;
  chainId?: unknown;
  registry: string;
  agentId: string;
  runtime: string;
  requestId?: unknown;
  kind: string;
  action: string;
  terms?: unknown;
  policyHash: string;
  oracle?: unknown;
  observedAt: number;
  txHash?: unknown;
  reason: string;
}

/** Validate only the fields hydration maps; unknown extras still sign/hash. */
function decisionBody(value: unknown): (SignedBody & Record<string, unknown>) | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const body = value as Record<string, unknown>;
  if (typeof body.decisionId !== "string" || body.decisionId.length === 0) return null;
  if (typeof body.registry !== "string") return null;
  if (typeof body.agentId !== "string") return null;
  if (typeof body.runtime !== "string") return null;
  if (typeof body.kind !== "string") return null;
  if (typeof body.action !== "string") return null;
  if (typeof body.policyHash !== "string") return null;
  if (typeof body.observedAt !== "number" || !Number.isFinite(body.observedAt)) return null;
  if (typeof body.reason !== "string") return null;
  return body as SignedBody & Record<string, unknown>;
}

const optionalString = (value: unknown): string | null =>
  typeof value === "string" ? value : null;

function termsOf(value: unknown): DecisionRecord["terms"] {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const terms = value as Record<string, unknown>;
  if (
    typeof terms.aprBps !== "number" ||
    typeof terms.collateral !== "string" ||
    typeof terms.expiresAt !== "number"
  ) {
    return null;
  }
  return { aprBps: terms.aprBps, collateral: terms.collateral, expiresAt: terms.expiresAt };
}

function oracleOf(value: unknown): DecisionRecord["oracle"] {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const oracle = value as Record<string, unknown>;
  if (typeof oracle.price !== "string" || typeof oracle.updatedAt !== "number") return null;
  return { price: oracle.price, updatedAt: oracle.updatedAt };
}

/**
 * Same shape `sync.ts` writes for an agent the chain knows. Kept in step with
 * the state sync: the registry returns the status enum as a numeric index.
 */
function agentFromChain(
  chainId: number,
  agentId: string,
  raw: Record<string, unknown>,
): AgentRecord {
  const index = Number(raw.status);
  const mapped = agentStatus(Number.isFinite(index) ? index : 0);
  return {
    agentId,
    chainId,
    operator: String(raw.operator) as Address,
    runtime: String(raw.runtime) as Address,
    vault: String(raw.vault) as Address,
    status: (mapped === "NONE" ? "PENDING" : mapped) as AgentRecord["status"],
    name: null,
    description: null,
    metadataURI: typeof raw.metadataURI === "string" ? raw.metadataURI : null,
    metadataHash: null,
    policyHash: null,
    registeredAt: Number(raw.registeredAt) || null,
    onboardingId: null,
    consentDeadline: null,
    registrationTxHash: null,
    lastDecision: null,
    accounting: null,
  };
}
