import { isOnline } from "./agent-heartbeat.ts";
import type { AgentRecord, DecisionRecord, OfferRecord } from "./types.ts";

/**
 * Smartest DeFi Agent leaderboard.
 *
 * All-time, computed from the rows the API already keeps: agents, signed
 * decisions and offers. No chain reads and no new integration. Each pillar is a
 * 0..100 component with a documented weight, so a judge can see why an agent
 * ranks where it does.
 */

export const LEADERBOARD_VERSION = "instifi.leaderboard.v1" as const;

export const LEADERBOARD_WEIGHTS = {
  actions: 0.3,
  outcomes: 0.15,
  liveData: 0.15,
  guardrails: 0.15,
  audit: 0.15,
  competition: 0.1,
} as const;

export const LEADERBOARD_CAPS = {
  /** On-chain offers (submitted or replacing an earlier one). */
  actions: 20,
  accepted: 5,
  requests: 10,
  competitors: 10,
  /** A decision counts as live when its oracle reading is this fresh. */
  oracleAgeSeconds: 7_200,
} as const;

const ACTION_KINDS = new Set(["OFFER_SUBMITTED", "OFFER_REPLACED", "OFFER_CANCELLED"]);
const ABSTAIN_KINDS = new Set(["ABSTAINED", "GUARD_REJECTED"]);

export interface LeaderboardStats {
  offers: number;
  accepted: number;
  decisions: number;
  actions: number;
  abstains: number;
  failures: number;
  liveDecisions: number;
  auditedDecisions: number;
  requests: number;
  competitors: number;
  lastDecisionAt: number | null;
}

export interface LeaderboardComponents {
  actions: number;
  outcomes: number;
  liveData: number;
  guardrails: number;
  audit: number;
  competition: number;
}

export interface LeaderboardEntry {
  rank: number;
  agentId: string;
  name: string | null;
  status: AgentRecord["status"];
  online: boolean;
  score: number;
  components: LeaderboardComponents;
  stats: LeaderboardStats;
}

export interface LeaderboardInput {
  agents: AgentRecord[];
  decisions: DecisionRecord[];
  offers: OfferRecord[];
  hcsConfigured: boolean;
  now: number;
}

export interface LeaderboardResult {
  version: typeof LEADERBOARD_VERSION;
  entries: LeaderboardEntry[];
}

const percent = (value: number, cap: number): number => {
  if (cap <= 0) return 0;
  return Math.min(Math.max(value, 0), cap) / cap * 100;
};

const round = (value: number): number => Math.round(value * 10) / 10;

/**
 * Score every non-retired agent, including PAUSED and agents that never bid.
 * Retired agents keep their history but are not candidates.
 */
export function scoreLeaderboard(input: LeaderboardInput): LeaderboardResult {
  const offersByAgent = new Map<string, OfferRecord[]>();
  for (const offer of input.offers) {
    const list = offersByAgent.get(offer.agentId) ?? [];
    list.push(offer);
    offersByAgent.set(offer.agentId, list);
  }
  const decisionsByAgent = new Map<string, DecisionRecord[]>();
  for (const decision of input.decisions) {
    const list = decisionsByAgent.get(decision.agentId) ?? [];
    list.push(decision);
    decisionsByAgent.set(decision.agentId, list);
  }
  // How many distinct agents compete on each request, for the competition pillar.
  const agentsPerRequest = new Map<string, Set<string>>();
  for (const offer of input.offers) {
    const set = agentsPerRequest.get(offer.requestId) ?? new Set<string>();
    set.add(offer.agentId);
    agentsPerRequest.set(offer.requestId, set);
  }

  const entries: LeaderboardEntry[] = [];
  for (const agent of input.agents) {
    if (agent.status === "RETIRED") continue;
    const offers = offersByAgent.get(agent.agentId) ?? [];
    const decisions = decisionsByAgent.get(agent.agentId) ?? [];

    const accepted = offers.filter((offer) => offer.status === "ACCEPTED").length;
    const actions = decisions.filter((decision) => ACTION_KINDS.has(decision.kind)).length;
    const abstains = decisions.filter((decision) => ABSTAIN_KINDS.has(decision.kind)).length;
    const failures = decisions.filter((decision) => decision.kind === "ACTION_FAILED").length;

    const liveDecisions = decisions.filter((decision) => {
      if (!ACTION_KINDS.has(decision.kind)) return false;
      if (!decision.oracle || decision.oracle.price === null) return false;
      const price = Number(decision.oracle.price);
      if (!Number.isFinite(price) || price <= 0) return false;
      const age = decision.observedAt - decision.oracle.updatedAt;
      return age >= 0 && age <= LEADERBOARD_CAPS.oracleAgeSeconds;
    }).length;

    // A decision is auditable when HCS mirrored it, or when the API accepted it
    // while a decisions topic is configured (the outbox anchors it).
    const auditedDecisions = decisions.filter(
      (decision) => decision.hcs !== null || (input.hcsConfigured && decision.source === "API"),
    ).length;

    const requests = new Set(offers.map((offer) => offer.requestId));
    let competitors = 0;
    for (const requestId of requests) {
      const agentsOnRequest = agentsPerRequest.get(requestId);
      if (agentsOnRequest) competitors += Math.max(0, agentsOnRequest.size - 1);
    }

    // Decision-based pillars only count once the agent has put an offer on
    // chain: signed abstains are free, so an agent that never bids must not
    // earn guardrail or audit credit by volume. Guardrails and audit are
    // ratios, so more decisions of the same quality never raise them.
    const participated = offers.length > 0;
    const components: LeaderboardComponents = {
      actions: percent(offers.length, LEADERBOARD_CAPS.actions),
      outcomes: percent(accepted, LEADERBOARD_CAPS.accepted),
      liveData: !participated || actions === 0 ? 0 : (liveDecisions / actions) * 100,
      guardrails: !participated || decisions.length === 0
        ? 0
        : (1 - failures / decisions.length) * 100,
      audit: !participated || decisions.length === 0
        ? 0
        : (auditedDecisions / decisions.length) * 100,
      competition: 0.6 * percent(requests.size, LEADERBOARD_CAPS.requests)
        + 0.4 * percent(competitors, LEADERBOARD_CAPS.competitors),
    };

    const score = Object.entries(components).reduce(
      (total, [key, value]) => total + value * LEADERBOARD_WEIGHTS[key as keyof LeaderboardComponents],
      0,
    );

    entries.push({
      rank: 0,
      agentId: agent.agentId,
      name: agent.name,
      status: agent.status,
      online: isOnline(agent.lastSeenAt, input.now),
      score: round(score),
      components: {
        actions: round(components.actions),
        outcomes: round(components.outcomes),
        liveData: round(components.liveData),
        guardrails: round(components.guardrails),
        audit: round(components.audit),
        competition: round(components.competition),
      },
      stats: {
        offers: offers.length,
        accepted,
        decisions: decisions.length,
        actions,
        abstains,
        failures,
        liveDecisions,
        auditedDecisions,
        requests: requests.size,
        competitors,
        lastDecisionAt: decisions.reduce<number | null>(
          (latest, decision) => (latest === null || decision.receivedAt > latest ? decision.receivedAt : latest),
          null,
        ),
      },
    });
  }

  entries.sort((left, right) => {
    if (right.score !== left.score) return right.score - left.score;
    if (right.stats.offers !== left.stats.offers) return right.stats.offers - left.stats.offers;
    if (right.stats.accepted !== left.stats.accepted) return right.stats.accepted - left.stats.accepted;
    return left.agentId.localeCompare(right.agentId, "en", { numeric: true });
  });
  entries.forEach((entry, index) => {
    entry.rank = index + 1;
  });

  return { version: LEADERBOARD_VERSION, entries };
}
