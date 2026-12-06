import { useMemo, useState } from "react";
import type { AgentSummary } from "../../api/types.ts";
import { useAppConfig } from "../../app/ConfigProvider.tsx";
import { Link } from "../../router.tsx";
import { useApiQuery } from "../../api/query.ts";
import { formatToken, shortAddress } from "../../api/format.ts";
import { Badge, OnlineBadge, StatusBadge } from "../../ui/Badge.tsx";
import { Button } from "../../ui/Button.tsx";
import { DataState } from "../../ui/DataState.tsx";
import { PageHeading, Panel } from "../../ui/Panel.tsx";
import { TextField, SelectField } from "../../ui/Field.tsx";
import { SpotlightCard } from "../../ui/reactbits/SpotlightCard.tsx";
import { agentDescription, agentName, identityCopy, lastDecisionCopy } from "../shared/agentPresentation.ts";
import { POLL } from "../../api/intervals.ts";

const STATUS_OPTIONS = [
  { value: "ALL", label: "All statuses" },
  { value: "ACTIVE", label: "Active" },
  { value: "PAUSED", label: "Paused" },
];

export default function AgentDirectoryPage() {
  const config = useAppConfig();
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("ALL");

  const agents = useApiQuery<{ agents: AgentSummary[] }>("/api/agents?limit=100", {
    interval: POLL.live,
  });
  // Retired agents keep their history but are not part of the directory.
  const visible = (agents.data?.agents ?? []).filter((agent) => agent.status !== "RETIRED");

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    const addressQuery = query.startsWith("0x");
    return visible.filter((agent) => {
      if (status !== "ALL" && agent.status !== status) return false;
      if (!query) return true;
      if (addressQuery) {
        return (
          agent.operator.toLowerCase().includes(query) ||
          agent.runtime.toLowerCase().includes(query) ||
          agent.vault.toLowerCase().includes(query) ||
          agent.agentId.toLowerCase() === query
        );
      }
      const name = agent.profile?.name?.toLowerCase() ?? "";
      const description = agent.profile?.description?.toLowerCase() ?? "";
      return name.includes(query) || description.includes(query);
    });
  }, [visible, search, status]);

  return (
    <div className="stack stack-6">
      <PageHeading
        title="Agent directory"
        subtitle="Pinned profiles, runtime liveness, and signed decisions. Registry status stays the on-chain source of truth."
        actions={
          <Link className="btn btn-primary btn-md" to="/fleet">
            Register an agent
          </Link>
        }
      />

      <Panel title="Find an agent">
        <div className="toolbar">
          <TextField label="Search agents" value={search} onChange={setSearch} placeholder="Pinned name or description" />
          <SelectField label="Status" value={status} onChange={setStatus} options={STATUS_OPTIONS} />
          <span className="muted" aria-live="polite">
            {filtered.length} {filtered.length === 1 ? "agent" : "agents"}
          </span>
        </div>
      </Panel>

      <DataState
        state={
          agents.loading && !agents.data
            ? "loading"
            : agents.error && !agents.data
              ? "error"
              : visible.length === 0
                ? "empty"
                : filtered.length === 0
                  ? "empty"
                  : "success"
        }
        error={agents.error}
        onRetry={agents.refetch}
        emptyTitle={
          visible.length === 0
            ? "No agents are registered."
            : "No agents match this search."
        }
        emptyBody={
          visible.length === 0
            ? "An operator must complete the invite and registration flow before an agent appears."
            : "Try a pinned name or clear the search."
        }
        emptyAction={
          visible.length === 0 ? (
            <Link className="btn btn-primary btn-sm" to="/fleet">
              Register an agent
            </Link>
          ) : (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setSearch("");
                setStatus("ALL");
              }}
            >
              Clear search
            </Button>
          )
        }
      >
        <ul className="grid">
          {filtered.map((agent) => {
            const identity = identityCopy(agent.identity);
            return (
              <li key={agent.agentId}>
                <SpotlightCard
                  as="article"
                  className="agent-card" aria-labelledby={`agent-card-${agent.agentId}`}>
                  <div className="cluster-between">
                    <div className="lender-identity">
                      <span className="avatar" aria-hidden="true">
                        {agentName(agent).slice(0, 1).toUpperCase()}
                      </span>
                      <div>
                        <h2 id={`agent-card-${agent.agentId}`}>{agentName(agent)}</h2>
                        <p className="offer-meta">Agent #{agent.agentId}</p>
                      </div>
                    </div>
                    <div className="cluster cluster-tight">
                      <StatusBadge status={agent.status} />
                      <OnlineBadge online={agent.online} />
                    </div>
                  </div>

                  <p className="agent-card-description">{agentDescription(agent)}</p>

                  {identity ? (
                    <p className="identity-note">
                      <Badge tone={identity.tone}>{identity.label}</Badge> {identity.body}
                    </p>
                  ) : null}

                  <dl className="definition-list">
                    <div className="definition-row">
                      <dt>Vault free</dt>
                      <dd className="mono">
                        {formatToken(agent.vaultAccounting?.availableLiquidity ?? "0", config.loanAsset.decimals, config.loanAsset.symbol)}
                      </dd>
                    </div>
                    <div className="definition-row">
                      <dt>Last decision</dt>
                      <dd>{lastDecisionCopy(agent)}</dd>
                    </div>
                    <div className="definition-row">
                      <dt>Operator</dt>
                      <dd className="mono">{shortAddress(agent.operator, 6)}</dd>
                    </div>
                  </dl>

                  <div className="cluster">
                    <Link
                      className="btn btn-secondary btn-sm"
                      to={`/agents/${agent.agentId}`}
                      aria-label={`Inspect ${agentName(agent)}`}
                    >
                      Inspect
                    </Link>
                  </div>
                </SpotlightCard>
              </li>
            );
          })}
        </ul>
      </DataState>

      <p className="hint">
        A card shows the pinned profile, registry status, runtime liveness, identity state, vault
        liquidity, and the last signed decision. Online means a signed heartbeat arrived inside the
        liveness window; registry status remains the on-chain truth.
      </p>
    </div>
  );
}