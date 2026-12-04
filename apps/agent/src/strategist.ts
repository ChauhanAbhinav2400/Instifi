import { z } from "zod";
import { abstainDecision, evaluate, type EvaluationFacts } from "./engine.ts";
import type { EngineDecision, Policy } from "./types.ts";

/**
 * Smart decision layer.
 *
 * The model proposes *what* to do (bid, reprice, abstain) and *at what price*.
 * It never decides whether the proposal is allowed: `evaluate` re-runs every
 * policy, solvency, oracle and revision guard against the proposal, exactly as
 * it does for the rule engine. A malformed, over-bounded or failed model call
 * falls back to the deterministic decision, so the agent can never bid outside
 * the operator's policy.
 */

export interface ModelConfig {
  baseUrl: string;
  apiKey: string;
  name: string;
  timeoutMs: number;
}

export type StrategySource = "rules" | "smart" | "fallback";

export interface StrategyResult {
  decision: EngineDecision;
  source: StrategySource;
  rationale?: string;
}

const ProposalSchema = z
  .object({
    action: z.enum(["SUBMIT", "REPLACE", "ABSTAIN"]),
    aprBps: z.number().int().min(0).max(10_000).optional(),
    collateral: z.string().regex(/^\d+$/).optional(),
    rationale: z.string().min(1).max(280),
  })
  .strict();

const SYSTEM_PROMPT = `You are a lending strategist for an InstiFi lender agent on Hedera.
You choose whether to bid on one financing request and at what fixed APR.
Reply with one JSON object and nothing else:
{"action":"SUBMIT"|"REPLACE"|"ABSTAIN","aprBps":<integer>,"collateral":"<atomic units>","rationale":"<one sentence>"}
Rules:
- The operator policy is a hard cap. Stay inside minAprBps..maxAprBps and respect maxLtvBps, maxPrincipal and the request maximum APR.
- Compete on price only when the request is attractive; abstain when the risk, the collateral cost or the oracle age is not worth it.
- collateral is optional; omit it to let the platform compute the minimum required at maxLtvBps.
- rationale is one sentence a human can audit.`;

function contextOf(policy: Policy, facts: EvaluationFacts, baseline: EngineDecision): string {
  const own = facts.offers.filter((offer) => offer.status === "RESERVED");
  const competitors = own
    .filter((offer) => !facts.agent?.agentId || offer.agentId !== facts.agent.agentId)
    .map((offer) => ({ aprBps: offer.aprBps, collateral: offer.collateral }));
  return JSON.stringify({
    objective: policy.objective,
    policy: policy.rules,
    request: {
      principal: facts.request.principal,
      durationMonths: facts.request.durationMonths,
      maxAprBps: facts.request.maxAprBps,
      maxInstallment: facts.request.maxInstallment,
      maxCollateral: facts.request.maxCollateral,
      expiresAt: facts.request.expiresAt,
    },
    market: {
      competitorOffers: competitors,
      oraclePrice: facts.oracle?.price ?? null,
      oracleAgeSeconds:
        facts.oracle?.updatedAt != null ? Math.max(0, facts.chainTime - facts.oracle.updatedAt) : null,
      vaultAvailable: facts.vault?.availableLiquidity ?? null,
      vaultReserved: facts.vault?.totalReserved ?? null,
      revisionsUsed: facts.state?.revision ?? 0,
    },
    ruleEngineSuggestion:
      baseline.kind === "ABSTAIN"
        ? { action: "ABSTAIN", reason: baseline.reason }
        : baseline.kind === "CANCEL"
          ? { action: "CANCEL", offerId: baseline.offerId }
          : {
              action: baseline.action,
              aprBps: baseline.aprBps,
              collateral: baseline.collateral.toString(),
            },
  });
}

export async function decideWithStrategy(input: {
  policy: Policy;
  facts: EvaluationFacts;
  model: ModelConfig | null;
  fetchImpl?: typeof fetch;
}): Promise<StrategyResult> {
  const baseline = evaluate(input.policy, input.facts);
  // No model configured: the guards alone decide. This is a safety fallback for
  // a harness that has no model yet, never a selectable "rules mode".
  if (!input.model) {
    return { decision: baseline, source: "rules" };
  }
  if (baseline.kind === "ABSTAIN") {
    // A hard guard already blocked the request; a model cannot override it.
    return { decision: baseline, source: "rules" };
  }

  try {
    const fetchImpl = input.fetchImpl ?? (globalThis.fetch as typeof fetch);
    const response = await fetchImpl(`${input.model.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${input.model.apiKey}`,
      },
      body: JSON.stringify({
        model: input.model.name,
        temperature: 0.2,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: contextOf(input.policy, input.facts, baseline) },
        ],
      }),
      signal: AbortSignal.timeout(input.model.timeoutMs),
    });
    if (!response.ok) return { decision: baseline, source: "fallback" };
    const body = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = body.choices?.[0]?.message?.content;
    if (!content) return { decision: baseline, source: "fallback" };

    const parsed = ProposalSchema.safeParse(JSON.parse(content) as unknown);
    if (!parsed.success) return { decision: baseline, source: "fallback" };
    const proposal = parsed.data;

    if (proposal.action === "ABSTAIN") {
      return {
        decision: abstainDecision("smart_abstain", proposal.rationale),
        source: "smart",
        rationale: proposal.rationale,
      };
    }
    if (proposal.aprBps === undefined) {
      return { decision: baseline, source: "fallback", rationale: proposal.rationale };
    }

    const guarded = evaluate(input.policy, input.facts, {
      aprBps: proposal.aprBps,
      ...(proposal.collateral ? { collateral: BigInt(proposal.collateral) } : {}),
    });
    if (guarded.kind !== "BID" && guarded.kind !== "REPRICE") {
      // The model asked for something the policy or the market rejects.
      return { decision: baseline, source: "fallback", rationale: proposal.rationale };
    }
    return {
      decision: {
        ...guarded,
        reason: `smart_${input.policy.objective}: ${proposal.rationale}`.slice(0, 240),
      },
      source: "smart",
      rationale: proposal.rationale,
    };
  } catch {
    return { decision: baseline, source: "fallback" };
  }
}