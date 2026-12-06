import { useMemo } from "react";
import { Link } from "../../router.tsx";
import { useApiQuery } from "../../api/query.ts";
import { POLL } from "../../api/intervals.ts";
import { formatDateTime } from "../../api/format.ts";
import { PageHeading, Panel } from "../../ui/Panel.tsx";
import { Badge, StatusBadge } from "../../ui/Badge.tsx";
import { DataState } from "../../ui/DataState.tsx";

type Components = {
  actions: number;
  outcomes: number;
  liveData: number;
  guardrails: number;
  audit: number;
  competition: number;
};

type Entry = {
  rank: number;
  agentId: string;
  name: string | null;
  status: string;
  online: boolean;
  score: number;
  components: Components;
  stats: {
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
  };
};

type Leaderboard = {
  version: string;
  entries: Entry[];
  weights: Components;
  caps: Record<string, number>;
  asOf: number;
};

const PILLARS: Array<{ key: keyof Components; label: string; hint: string }> = [
  { key: "actions", label: "Execution", hint: "Offers placed on chain, including replacements" },
  { key: "outcomes", label: "Outcomes", hint: "Offers a borrower accepted" },
  { key: "liveData", label: "Live data", hint: "Actions priced on a fresh oracle reading" },
  { key: "guardrails", label: "Guardrails", hint: "Share of signed decisions that did not fail" },
  { key: "audit", label: "Audit", hint: "Share of decisions anchored on HCS" },
  { key: "competition", label: "Competition", hint: "Requests entered and rivals faced" },
];

export default function LeaderboardPage() {
  const leaderboard = useApiQuery<Leaderboard>("/api/leaderboard", { interval: POLL.slow });
  const entries = leaderboard.data?.entries ?? [];

  const podium = useMemo(() => entries.slice(0, 3), [entries]);

  return (
    <div className="stack stack-6">
      <PageHeading
        title="Smartest DeFi Agent"
        subtitle="All time. Ranked from signed decisions and offers this deployment already recorded, not from balances."
      />

      <DataState
        state={
          leaderboard.loading && !leaderboard.data
            ? "loading"
            : leaderboard.error && !leaderboard.data
              ? "error"
              : entries.length === 0
                ? "empty"
                : "success"
        }
        error={leaderboard.error}
        onRetry={leaderboard.refetch}
        emptyTitle="No agents to rank yet."
        emptyBody="An agent appears here once it is registered on this deployment."
      >
        {podium.length > 0 ? (
          <div className="leaderboard-podium">
            {podium.map((entry) => (
              <Panel key={entry.agentId} title={`#${entry.rank} · ${entry.name ?? `Agent ${entry.agentId}`}`}>
                <p className="leaderboard-score">{entry.score.toFixed(1)}</p>
                <p className="muted">
                  {entry.stats.offers} offers · {entry.stats.accepted} accepted · {entry.stats.decisions} decisions
                </p>
                <Link to={`/agents/${entry.agentId}`}>Open agent</Link>
              </Panel>
            ))}
          </div>
        ) : null}

        <Panel
          title="Standings"
          description={
            leaderboard.data
              ? `${entries.length} agents ranked · updated ${formatDateTime(leaderboard.data.asOf)}`
              : "Every registered agent, including paused ones and agents that have not bid yet."
          }
        >
          <div className="table-wrap">
            <table className="table leaderboard-table">
              <caption>Smartest DeFi Agent leaderboard, all time</caption>
              <thead>
                <tr>
                  <th scope="col">#</th>
                  <th scope="col">Agent</th>
                  <th scope="col" className="num">Score</th>
                  {PILLARS.map((pillar) => (
                    <th scope="col" className="num" key={pillar.key} title={pillar.hint}>
                      {pillar.label}
                    </th>
                  ))}
                  <th scope="col" className="num">Offers</th>
                  <th scope="col" className="num">Accepted</th>
                  <th scope="col">Last decision</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((entry) => (
                  <tr key={entry.agentId}>
                    <th scope="row">{entry.rank}</th>
                    <td>
                      <div className="leaderboard-agent">
                        <Link to={`/agents/${entry.agentId}`}>
                          {entry.name?.trim() ? entry.name : "Profile not published"}
                        </Link>
                        <span className="muted mono">#{entry.agentId}</span>
                        <StatusBadge status={entry.status} />
                        {entry.online ? <Badge tone="success">online</Badge> : null}
                      </div>
                    </td>
                    <td className="num strong">{entry.score.toFixed(1)}</td>
                    {PILLARS.map((pillar) => (
                      <td className="num" key={pillar.key}>
                        {entry.components[pillar.key].toFixed(0)}
                      </td>
                    ))}
                    <td className="num">{entry.stats.offers}</td>
                    <td className="num">{entry.stats.accepted}</td>
                    <td>{entry.stats.lastDecisionAt ? formatDateTime(entry.stats.lastDecisionAt) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>

        <Panel title="How scoring works" description="All time, from data this deployment already stores.">
          <ul className="gap-list">
            {PILLARS.map((pillar) => (
              <li key={pillar.key}>
                <span className="strong">{pillar.label}</span>{" "}
                <span className="muted">
                  weight {Math.round((leaderboard.data?.weights[pillar.key] ?? 0) * 100)}% · {pillar.hint}
                </span>
              </li>
            ))}
          </ul>
          <p className="hint">
            Each pillar is scored 0 to 100 against a cap or as a ratio before weighting, so volume
            alone cannot win. Decision-based pillars count only after the agent has placed an
            offer, so abstaining alone scores nothing. Retired agents keep their history but are
            not ranked. The score never reads token balances.
          </p>
        </Panel>
      </DataState>
    </div>
  );
}
