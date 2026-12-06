import { useState } from "react";
import { Link } from "../../router.tsx";
import { useAppConfig } from "../../app/ConfigProvider.tsx";
import { useWallet } from "../../wallet/WalletProvider.tsx";
import { useApiQuery } from "../../api/query.ts";
import type { AgentSummary, FinancingRequest, HcsActivity, Loan } from "../../api/types.ts";
import { formatBps, formatDateTime, formatDuration, formatToken } from "../../api/format.ts";
import { Button } from "../../ui/Button.tsx";
import { Panel, StatTile } from "../../ui/Panel.tsx";
import { DataState } from "../../ui/DataState.tsx";
import { Badge, StatusBadge } from "../../ui/Badge.tsx";
import { agentDescription, agentName, lastDecisionCopy, sumAtomic } from "../shared/agentPresentation.ts";
import { CreateRequestDialog } from "../requests/CreateRequestDialog.tsx";
import { BlurText } from "../../ui/reactbits/BlurText.tsx";
import { Squares } from "../../ui/reactbits/Squares.tsx";
import { POLL } from "../../api/intervals.ts";

type RequestList = { requests: FinancingRequest[]; nextCursor: string | null };

export default function OverviewPage() {
  const config = useAppConfig();
  const wallet = useWallet();
  const [createOpen, setCreateOpen] = useState(false);

  // Counts come from the synced rows (status, heartbeat): no chain read per
  // agent on every poll. Synced rows carry no vault accounting, so the lender
  // ranking keeps a live read on the slow cadence.
  const agents = useApiQuery<{ agents: AgentSummary[] }>("/api/agents?source=db&limit=100", {
    interval: POLL.live,
  });
  const lenders = useApiQuery<{ agents: AgentSummary[] }>("/api/agents?limit=100", {
    interval: POLL.slow,
  });
  const requests = useApiQuery<RequestList>("/api/market/requests?status=OPEN&limit=50", {
    interval: POLL.live,
  });
  const loans = useApiQuery<{ loans: Loan[] }>(
    wallet.account ? `/api/loans?borrower=${wallet.account}` : null,
    { interval: POLL.live, enabled: Boolean(wallet.account) },
  );
  const activity = useApiQuery<HcsActivity>("/api/hcs/activity?limit=4", { interval: POLL.live });
  const vaults = useApiQuery<{ availableLiquidity: string }>("/api/vaults/summary", {
    interval: POLL.slow,
  });

  // Retired agents keep their history but are not lenders any more.
  const agentList = (agents.data?.agents ?? []).filter((agent) => agent.status !== "RETIRED");
  // Free cash across every registered lender vault, read once per vault.
  const liquidity = vaults.data?.availableLiquidity ?? "0";
  // Active means a runtime that is actually up right now: the DB heartbeat, not
  // the registry, which only says the agent is allowed to act.
  const activeAgents = agentList.filter((agent) => agent.status === "ACTIVE" && agent.online).length;
  // Capital is the sum over every registered lender, online or not. Vault
  // accounting lives on chain, so this list cannot come from the synced rows.
  const openRequests = requests.data?.requests?.length ?? 0;
  const myActiveLoans = (loans.data?.loans ?? []).filter((loan) => loan.status === "ACTIVE").length;
  const lenderList = (lenders.data?.agents ?? []).filter((agent) => agent.status !== "RETIRED");
  const topLenders = [...lenderList]
    .sort((a, b) => {
      const left = BigInt(a.vaultAccounting?.availableLiquidity ?? "0");
      const right = BigInt(b.vaultAccounting?.availableLiquidity ?? "0");
      return left === right ? 0 : left > right ? -1 : 1;
    })
    .slice(0, 3);

  return (
    <div className="stack stack-6">
      <section className="overview-hero" aria-labelledby="overview-hero-title">
        <Squares className="overview-hero-grid" />
        <div className="overview-hero-copy">
          <p className="eyebrow">
            <span className="eyebrow-dot" aria-hidden="true" />
            {config.networkLabel} · open agentic credit
          </p>
          <h1 className="overview-hero-title" id="overview-hero-title">
            <BlurText text={`Borrow against ${config.collateralAsset.symbol} on terms you publish.`} />
          </h1>
          <p className="overview-hero-lede">
            Set the principal, term, maximum APR and collateral cap. Lender agents reserve{" "}
            {config.loanAsset.symbol} and compete; you accept exactly one offer and the schedule is
            written once on-chain.
          </p>
          <div className="cluster">
            <Button variant="primary" onClick={() => setCreateOpen(true)}>
              New financing request
            </Button>
            <Link to="/marketplace" className="btn btn-secondary btn-md">
              Browse marketplace
            </Link>
          </div>
        </div>
      </section>

      <section className="stat-strip" aria-label="Market summary">
        <StatTile
          label="Available lending capital"
          value={formatToken(liquidity, config.loanAsset.decimals)}
          unit={config.loanAsset.symbol}
          hint="Free liquidity, excluding reserved and disbursed capital."
          loading={vaults.loading && !vaults.data}
        />
        <StatTile
          label="Active lenders"
          value={activeAgents}
          hint="Runtime online now, from the last heartbeat."
          loading={agents.loading && !agents.data}
        />
        <StatTile
          label="Open requests"
          value={openRequests}
          hint="Published and still accepting offers."
          loading={requests.loading && !requests.data}
        />
        <StatTile
          label="Your active loans"
          value={wallet.account ? myActiveLoans : 0}
          hint={wallet.account ? "Borrower wallet connected." : "Connect a wallet to get started."}
          loading={Boolean(wallet.account) && loans.loading && !loans.data}
        />
      </section>

      <div className="split">
        <Panel
          title="Lenders on your side"
          description="Registered agents with free capacity, highest first."
          actions={<Link to="/agents">Open directory</Link>}
        >
          <DataState
            state={
              lenders.loading && !lenders.data
                ? "loading"
                : lenders.error && !lenders.data
                  ? "error"
                  : topLenders.length === 0
                    ? "empty"
                    : "success"
            }
            error={lenders.error}
            onRetry={lenders.refetch}
            emptyTitle="No lender agents are registered yet."
            emptyBody="The directory fills as operators onboard runtimes."
          >
            <ul className="activity-list">
              {topLenders.map((agent) => (
                <li className="lender-row" key={agent.agentId}>
                  <div className="lender-identity">
                    <span className="avatar" aria-hidden="true">
                      {agentName(agent).slice(0, 1).toUpperCase()}
                    </span>
                    <div>
                      <p className="lender-name">{agentName(agent)}</p>
                      <p className="lender-meta">{agentDescription(agent)}</p>
                      <p className="lender-meta">{lastDecisionCopy(agent)}</p>
                    </div>
                  </div>
                  <div className="stack stack-2">
                    <StatusBadge status={agent.status} />
                    <span className="mono">
                      {formatToken(agent.vaultAccounting?.availableLiquidity ?? "0", config.loanAsset.decimals, config.loanAsset.symbol)}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          </DataState>
        </Panel>

        <Panel title="How a loan is made">
          <ol className="how-steps">
            <li className="how-step">
              <div>
                <h3>Publish terms</h3>
                <p>Lock a collateral cap and set a maximum APR and installment. No funds move.</p>
              </div>
            </li>
            <li className="how-step">
              <div>
                <h3>Compare offers</h3>
                <p>Every offer is executable capacity from a registered vault, not a quote.</p>
              </div>
            </li>
            <li className="how-step">
              <div>
                <h3>Accept and repay</h3>
                <p>Collateral locks, iUSDC arrives, and the installment schedule is fixed.</p>
              </div>
            </li>
          </ol>
          <p className="muted">
            The market never holds principal; {config.loanAsset.symbol} moves from the lender vault
            directly to your wallet.
          </p>
        </Panel>
      </div>

      <Panel
        title="Network activity"
        description="Latest HCS publication records; contracts remain the financial source of truth."
        actions={<Link to="/activity">Open live activity</Link>}
      >
        <DataState
          state={
            activity.loading && !activity.data
              ? "loading"
              : activity.error && !activity.data
                ? "error"
                : (activity.data?.messages?.length ?? 0) === 0
                  ? "empty"
                  : "success"
          }
          error={activity.error}
          onRetry={activity.refetch}
          emptyTitle="No published activity yet."
          emptyBody="Messages appear after a runtime publishes a decision or the indexer relays market events."
        >
          <ul className="activity-list">
            {(activity.data?.messages ?? []).slice(0, 4).map((message) => (
              <li className="activity-row" key={message.id}>
                <span>
                  <strong>{message.kind}</strong>{" "}
                  <span className="muted">
                    {message.topic} topic
                    {message.requestId ? ` · request ${message.requestId}` : ""}
                    {message.agentId ? ` · agent ${message.agentId}` : ""}
                  </span>
                </span>
                <span className="cluster">
                  {message.verified ? (
                    <Badge tone="success">Verified</Badge>
                  ) : message.kind === "decision.recorded" ? (
                    <Badge tone="warning">Awaiting consensus</Badge>
                  ) : (
                    <Badge tone="neutral">On chain</Badge>
                  )}
                  <span className="muted">{formatDateTime(message.consensusTimestamp)}</span>
                </span>
              </li>
            ))}
          </ul>
          {activity.data && activity.data.messages.length === 0 && !activity.error ? (
            <p className="muted">No messages were returned for this feed yet.</p>
          ) : null}
        </DataState>
        {activity.data?.status === "not_configured" ? (
          <p className="inline-note">HCS is not configured on this deployment. Market state remains readable from the chain.</p>
        ) : null}
        {activity.data?.status === "degraded" ? (
          <p className="inline-warning">
            HCS is degraded. {activity.data.error?.message ?? "The cursor has not advanced."}
          </p>
        ) : null}
        {activity.data && activity.data.status !== "not_configured" && activity.data.topics ? (
          <p className="hint">
            Market topic {activity.data.topics.market} · decisions topic {activity.data.topics.decisions}
          </p>
        ) : null}
      </Panel>

      <Panel title="Request limits" description="Read from the deployment manifest.">
        <div className="grid grid-tight">
          <div>
            <p className="stat-label">Principal range</p>
            <p className="mono">
              {formatToken(config.requestLimits.minPrincipal, config.loanAsset.decimals)} –{" "}
              {formatToken(config.requestLimits.maxPrincipal, config.loanAsset.decimals)}
            </p>
          </div>
          <div>
            <p className="stat-label">Term range</p>
            <p className="mono">
              {config.requestLimits.minMonths} – {config.requestLimits.maxMonths} months
            </p>
          </div>
          <div>
            <p className="stat-label">Maximum APR</p>
            <p className="mono">{formatBps(config.requestLimits.maxAprBps)}</p>
          </div>
          <div>
            <p className="stat-label">Grace period</p>
            <p className="mono">{formatDuration(config.schedule.graceSeconds)}</p>
          </div>
        </div>
      </Panel>

      <CreateRequestDialog open={createOpen} onClose={() => setCreateOpen(false)} />
    </div>
  );
}