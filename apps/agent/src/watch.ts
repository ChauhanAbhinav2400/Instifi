import { existsSync } from "node:fs";
import { join } from "node:path";
import { keccak256, stringToHex } from "viem";
import type { AgentConfig } from "./config.ts";
import { evaluate, type EvaluationFacts } from "./engine.ts";
import { decideWithStrategy } from "./strategist.ts";
import { buildEngineDecision, DecisionPublisher } from "./decisions.ts";
import { actionFromDecision, type ChainReader, type OfferAction } from "./execute.ts";
import { policyHash } from "./policy.ts";
import {
  actionsThisHour, appendDecisionId, canAct, emptyRequestState, hashIntent, hasLiveIntent,
  markBroadcast, markConfirmed, markFailed, markPending, markReconcile, pruneActionTimes,
  recordAction, updateRequestState, type AgentState,
} from "./state.ts";
import type { Signer } from "./signer.ts";
import type { MarketClient } from "./market.ts";
import type { HcsFollower } from "./hcs-follow.ts";
import type { Address, EngineDecision, Hex, OfferView, OracleView, Policy, RequestTerms } from "./types.ts";
import type { Logger } from "./log.ts";

export type OfferSubmitter = { send(action: OfferAction): Promise<Hex> };

export type ProcessRequestOptions = {
  policy: Policy; requestId: string; facts: EvaluationFacts; state: AgentState; now: number; maxActionsPerHour: number;
  decisionContext: { chainId: number; registry: Address; agentId: string; runtime: Address; policyHash: Hex };
  /** Optional smart layer; defaults to the deterministic engine. */
  decide?: (facts: EvaluationFacts) => Promise<EngineDecision>;
  execute: (decision: EngineDecision) => Promise<{ txHash: Hex; offerId?: string; confirmed?: boolean }>;
  publish?: (decision: EngineDecision, txHash: Hex | null, error?: string) => Promise<string | void>;
  save?: (state: AgentState) => void; throttleSeconds?: number;
};

export type ProcessResult =
  | { kind: "abstain"; decision: EngineDecision; published: boolean }
  | { kind: "duplicate"; decision: EngineDecision; intentHash: Hex }
  | { kind: "reconcile"; decision: EngineDecision; intentHash: Hex }
  | { kind: "rate_limited"; decision: EngineDecision }
  | { kind: "acted"; decision: EngineDecision; intentHash: Hex; txHash: Hex }
  | { kind: "failed"; decision: EngineDecision; intentHash: Hex; error: string };
/**
 * Evaluates one request and performs at most one action. The journal is saved
 * before the transaction is broadcast, which makes the intent hash a
 * crash-safe duplicate barrier.
 */
export async function processRequest(options: ProcessRequestOptions): Promise<ProcessResult> {
  const { state, policy, requestId, facts } = options;
  const decision = options.decide ? await options.decide(facts) : evaluate(policy, facts);
  const requestState = state.requests[requestId] ?? emptyRequestState();
  const save = options.save ?? (() => undefined);
  if (decision.kind === "ABSTAIN") {
    const reasonHash = reasonDigest(decision.reason, decision.detail);
    const throttle = options.throttleSeconds ?? 300;
    const throttled =
      requestState.lastReasonHash?.toLowerCase() === reasonHash.toLowerCase() &&
      options.now - requestState.lastDecisionAt < throttle;
    if (!throttled && options.publish) {
      try {
        const decisionId = await options.publish(decision, null);
        if (decisionId) appendDecisionId(state, requestId, decisionId);
      } catch {
        // A failed abstain notification never blocks the next evaluation.
      }
    }
    updateRequestState(state, requestId, {
      lastReasonHash: reasonHash,
      lastDecisionAt: throttled ? requestState.lastDecisionAt : options.now,
    });
    save(state);
    return { kind: "abstain", decision, published: !throttled };
  }
  const intentHash = hashIntent(requestId, decision, requestState.revision);
  const live = hasLiveIntent(state, requestId, intentHash);
  if (live === "duplicate") return { kind: "duplicate", decision, intentHash };
  if (live === "reconcile") return { kind: "reconcile", decision, intentHash };
  if (!canAct(state, options.now, options.maxActionsPerHour)) return { kind: "rate_limited", decision };
  markPending(state, requestId, intentHash, decision, options.now);
  recordAction(state, options.now);
  save(state);
  try {
    const result = await options.execute(decision);
    markBroadcast(state, requestId, result.txHash);
    if (result.confirmed !== false) {
      const priorRevision = state.requests[requestId]?.revision ?? requestState.revision;
      const revision = decision.kind === "REPRICE" ? priorRevision + 1 : priorRevision;
      const offerId =
        result.offerId !== undefined ? result.offerId : decision.kind === "REPRICE" ? requestState.offerId : null;
      markConfirmed(state, requestId, options.now, offerId, revision);
    }
    save(state);
    // Decision publication is an audit projection; it must never turn a
    // successfully broadcast transaction into a failed intent.
    if (options.publish) {
      try {
        const decisionId = await options.publish(decision, result.txHash);
        if (decisionId) appendDecisionId(state, requestId, decisionId);
        save(state);
      } catch {
        // The outbox in the watch layer retries the exact signed bytes.
      }
    }
    return { kind: "acted", decision, intentHash, txHash: result.txHash };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    markFailed(state, requestId, message);
    save(state);
    if (options.publish) {
      try {
        await options.publish(decision, null, message);
      } catch {
        // Failure notification is best effort.
      }
    }
    return { kind: "failed", decision, intentHash, error: message };
  }
}

export type RunOnceOptions = {
  config: AgentConfig; policy: Policy; state: AgentState; signer: Signer; market: MarketClient;
  chain: ChainReader; offers: OfferSubmitter; publisher: DecisionPublisher; agentId: string;
  runtime: Address; logger: Logger; now?: () => number; maxActionsPerHour?: number;
  save?: (state: AgentState) => void;
  /** When set (`--follow hcs`), topics are polled before the REST tick. */
  hcs?: HcsFollower | null;
};

export type TickResult = {
  kind: "tick" | "idle" | "stopped" | "degraded"; stopReason?: string;
  evaluated: number; acted: number; abstained: number; duplicates: number; failures: number;
};

export async function runOnce(options: RunOnceOptions): Promise<TickResult> {
  const now = options.now ?? (() => Math.floor(Date.now() / 1000));
  const save = options.save ?? (() => undefined);
  const empty = { evaluated: 0, acted: 0, abstained: 0, duplicates: 0, failures: 0 };
  if (options.state.stopped) return { kind: "stopped", stopReason: "stopped", ...empty };
  const stopped = stopCondition(options);
  if (stopped) {
    if (stopped === "pause_file") await flushOutbox(options);
    options.logger.warn("watch.stop", { reason: stopped });
    return { kind: "stopped", stopReason: stopped, ...empty };
  }
  // `--follow hcs`: consensus messages are the trigger. With nothing new, the
  // loop skips the market REST tick but still recovers pending receipts and
  // drains the decision outbox, so a crash is not stranded until the next event.
  let idle = false;
  if (options.hcs) {
    const followed = await options.hcs.poll();
    options.logger.info("watch.hcs", {
      activity: followed.activity,
      marketEvents: followed.marketEvents,
      decisionsVerified: followed.decisionsVerified,
      decisionsRejected: followed.decisionsRejected,
      decisionsIgnored: followed.decisionsIgnored,
    });
    idle = !followed.activity;
  }
  await reconcilePending(options);
  await flushOutbox(options);
  if (idle) return { kind: "idle", ...empty };
  const page = await options.market.listOpenRequests(options.state.cursor);
  let evaluated = 0;
  let acted = 0;
  let abstained = 0;
  let duplicates = 0;
  let failures = 0;
  for (const summary of page.items) {
    if (!canAct(options.state, now(), options.maxActionsPerHour ?? options.config.maxActionsPerHour)) break;
    evaluated++;
    const detail = await options.market.getRequest(summary.requestId);
    const facts = await readFacts(options, detail.request, detail.offers);
    const result = await processRequest({
      policy: options.policy,
      requestId: summary.requestId,
      facts,
      state: options.state,
      decisionContext: {
        chainId: options.config.chainId ?? facts.request.chainId ?? 0,
        registry: options.config.registry as Address,
        agentId: options.agentId,
        runtime: options.runtime,
        policyHash: policyHash(options.policy),
      },
      execute: async (decision) => {
        const action = actionFromDecision(decision, summary.requestId);
        if (!action) throw new Error("decision has no offer action");
        return { txHash: await options.offers.send(action), confirmed: false };
      },
      publish: async (decision, txHash) => {
        const unsigned = buildEngineDecision({
          chainId: options.config.chainId ?? facts.request.chainId ?? 0,
          registry: options.config.registry as Address,
          agentId: options.agentId,
          runtime: options.runtime,
          requestId: summary.requestId,
          policyHash: policyHash(options.policy),
          oracle: facts.oracle ? { price: facts.oracle.price ?? "0", updatedAt: facts.oracle.updatedAt ?? 0 } : null,
          decision,
          txHash,
          now: now() * 1000,
        });
        const body = await options.publisher.prepare(unsigned).catch(() => null);
        if (!body) return unsigned.decisionId;
        try {
          await options.publisher.publishSigned(body);
        } catch {
          if (!options.state.outbox.some((entry) => entry.decisionId === unsigned.decisionId)) {
            options.state.outbox.push({ decisionId: unsigned.decisionId, body, attempts: 0, nextAt: 0 });
            save(options.state);
          }
        }
        return unsigned.decisionId;
      },
      now: now(),
      maxActionsPerHour: options.maxActionsPerHour ?? options.config.maxActionsPerHour,
      save,
      decide: async (requestFacts) => {
        const result = await decideWithStrategy({
          policy: options.policy,
          facts: requestFacts,
          model: options.config.model,
        });
        if (result.source !== "rules") {
          options.logger.info("strategy.decision", {
            source: result.source,
            requestId: summary.requestId,
            rationale: result.rationale?.slice(0, 120) ?? null,
          });
        }
        return result.decision;
      },
    });
    if (result.kind === "acted") acted++;
    else if (result.kind === "abstain") abstained++;
    else if (result.kind === "duplicate" || result.kind === "reconcile") duplicates++;
    else if (result.kind === "failed") failures++;
  }
  options.state.cursor = page.nextCursor;
  options.state.lastTickAt = now();
  pruneActionTimes(options.state, now());
  save(options.state);
  options.logger.info("watch.tick", { evaluated, acted, abstained, duplicates, failures });
  return { kind: "tick", evaluated, acted, abstained, duplicates, failures };
}

async function readFacts(options: RunOnceOptions, request: RequestTerms, offers: OfferView[]): Promise<EvaluationFacts> {
  const chainTime = await options.chain.chainTime();
  const agent = await options.chain.getAgent(options.agentId);
  const vault = agent?.vault ? await options.chain.vaultAccounting(agent.vault) : null;
  const value = await options.chain.oraclePrice();
  const oracle: OracleView = {
    price: value.price.toString(),
    updatedAt: value.updatedAt,
    maxAgeSeconds: value.maxAgeSeconds,
    fresh: true,
    source: "chain",
  };
  const liveOfferId = await options.chain.activeOffer(request.requestId, options.agentId);
  const liveOffer = liveOfferId ? await options.chain.getOffer(liveOfferId) : null;
  const requestState = options.state.requests[request.requestId] ?? emptyRequestState();
  return {
    request, offers, oracle, chainTime, agent, eligible: agent?.eligible, vault, runtime: options.runtime,
    expectedAssets: { loanToken: undefined, collateralToken: undefined },
    state: {
      revision: requestState.revision, lastActionAt: requestState.lastActionAt, offerId: requestState.offerId,
      pending: requestState.intent?.status === "PENDING", reconciled: requestState.intent?.status === "RECONCILE",
    },
    liveOffer, policyHashPinned: options.state.policyHash,
    actionsThisHour: actionsThisHour(options.state, options.now ? options.now() : Math.floor(Date.now() / 1000)),
    maxActionsPerHour: options.maxActionsPerHour ?? options.config.maxActionsPerHour,
  };
}

export async function reconcilePending(options: RunOnceOptions): Promise<number> {
  const now = options.now ?? (() => Math.floor(Date.now() / 1000));
  let reconciled = 0;
  for (const [requestId, request] of Object.entries(options.state.requests)) {
    const intent = request.intent;
    if (!intent || intent.status !== "PENDING") continue;
    if (intent.txHash) {
      const receipt = await options.chain.getTransactionReceipt(intent.txHash);
      if (receipt) {
        if (receipt.status === "success") markConfirmed(options.state, requestId, now(), request.offerId, intent.revision);
        else markFailed(options.state, requestId, "receipt_reverted");
        reconciled++;
        continue;
      }
    }
    if (now() - intent.at > 600) {
      markReconcile(options.state, requestId);
      reconciled++;
    }
  }
  if (reconciled > 0) options.save?.(options.state);
  return reconciled;
}

export async function flushOutbox(options: {
  state: AgentState;
  publisher: DecisionPublisher;
  now?: () => number;
}): Promise<number> {
  const now = options.now ?? (() => Math.floor(Date.now() / 1000));
  let sent = 0;
  for (const entry of [...options.state.outbox]) {
    if (entry.attempts >= 10 || entry.nextAt > now()) continue;
    try {
      await options.publisher.publishSigned(entry.body);
      options.state.outbox = options.state.outbox.filter((item) => item.decisionId !== entry.decisionId);
      sent++;
    } catch {
      entry.attempts++;
      entry.nextAt = now() + Math.min(60, 2 ** entry.attempts);
    }
  }
  return sent;
}

export function stopCondition(options: {
  config: AgentConfig;
  policy: Policy;
  state: AgentState;
  signal?: AbortSignal;
}): string | null {
  if (options.state.stopped) return "stopped";
  if (options.signal?.aborted) return "signal";
  if (existsSync(join(options.config.stateDir, "PAUSE"))) return "pause_file";
  const pinned = options.state.policyHash;
  if (pinned && pinned.toLowerCase() !== policyHash(options.policy).toLowerCase()) return "policy_hash_mismatch";
  return options.state.agentId ? null : "not_registered";
}

export async function runWatch(
  options: RunOnceOptions & { signal?: AbortSignal; sleep?: (ms: number) => Promise<void> },
): Promise<string | null> {
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  for (;;) {
    const stopped = stopCondition(options);
    if (stopped) {
      options.logger.warn("watch.stop", { reason: stopped });
      if (stopped === "pause_file") {
        await runOnce(options);
        await sleep(Math.max(1, options.config.pollIntervalSeconds) * 1000);
        continue;
      }
      return stopped;
    }
    const result = await runOnce(options);
    if (result.kind === "stopped" && result.stopReason && result.stopReason !== "pause_file") return result.stopReason;
    const jitter = Math.max(1, options.config.pollIntervalSeconds) * 1000 * (0.8 + Math.random() * 0.4);
    await sleep(Math.round(jitter));
  }
}

export const reasonDigest = (reason: string, detail?: string): Hex => keccak256(stringToHex(`${reason}:${detail ?? ""}`));
