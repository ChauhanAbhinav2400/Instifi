import { useState } from "react";
import { Link } from "../../router.tsx";
import { useAppConfig } from "../../app/ConfigProvider.tsx";
import { useWallet } from "../../wallet/WalletProvider.tsx";
import { useApiQuery } from "../../api/query.ts";
import type { AgentSummary, FinancingRequest, HcsActivity, Loan } from "../../api/types.ts";
import { formatBps, formatDateTime, formatToken } from "../../api/format.ts";
import { Button } from "../../ui/Button.tsx";
import { PageHeading, Panel, StatTile } from "../../ui/Panel.tsx";
import { DataState } from "../../ui/DataState.tsx";
import { Badge, StatusBadge } from "../../ui/Badge.tsx";
import { agentDescription, agentName, lastDecisionCopy, sumAtomic } from "../shared/agentPresentation.ts";
import { CreateRequestDialog } from "../requests/CreateRequestDialog.tsx";
import { BlurText } from "../../ui/reactbits/BlurText.tsx";
import { POLL } from "../../api/intervals.ts";

type RequestList = { requests: FinancingRequest[]; nextCursor: string | null };

export default function OverviewPage() {
  const config = useAppConfig();
  const wallet = useWallet();
  const [createOpen, setCreateOpen] = useState(false);

  const agents = useApiQuery<{ agents: AgentSummary[] }>("/api/agents", { interval: POLL.live });
  const requests = useApiQuery<RequestList>("/api/market/requests?status=OPEN&limit=50", {
    interval: POLL.live,
  });
  const loans = useApiQuery<{ loans: Loan[] }>(
    wallet.account ? `/api/loans?borrower=${wallet.account}` : null,
    { interval: POLL.live, enabled: Boolean(wallet.account) },
  );
  const activity = useApiQuery<HcsActivity>("/api/hcs/activity?limit=4", { interval: POLL.live });

  // Retired agents keep their history but are not lenders any more.
  const agentList = (agents.data?.agents ?? []).filter((agent) => agent.status !== "RETIRED");
  const liquidity = sumAtomic(agentList.map((agent) => agent.vaultAccounting?.availableLiquidity));
  const activeAgents = agentList.filter((agent) => agent.status === "ACTIVE").length;
  const openRequests = requests.data?.requests?.length ?? 0;
  const myActiveLoans = (loans.data?.loans ?? []).filter((loan) => loan.status === "ACTIVE").length;
  const topLenders = [...agentList]
    .sort((a, b) => {
      const left = BigInt(a.vaultAccounting?.availableLiquidity ?? "0");
      const right = BigInt(b.vaultAccounting?.availableLiquidity ?? "0");
      return left === right ? 0 : left > right ? -1 : 1;
    })
    .slice(0, 3);

  return (
    <div className="stack stack-6">
      <PageHeading
        title="Overview"
        subtitle="Financing against tokenized collateral, priced by independent lender agents."
        actions={
          <Button variant="primary" onClick={() => setCreateOpen(true)}>
            New financing request
          </Button>
        }
      />

      <section className="overview-hero">
        <div>
          <h2 className="overview-hero-title">
            <BlurText text="Borrow against tWETH with terms you publish." />
          </h2>
          <p>
            You set the principal, term, maximum APR, maximum installment, and collateral cap.
            Lenders reserve iUSDC and compete; you accept exactly one offer, and the schedule is
            written once on-chain.
          </p>
          <div className="cluster">
            <Link to="/marketplace" className="btn btn-secondary btn-md">
              Browse marketplace
            </Link>
            <Link to="/agents" className="btn btn-link btn-md">
              View directory
            </Link>
          </div>
        </div>
        <Panel
          title="Available lending capital"
          description="Free iUSDC across registered lender vaults."
          tone="muted"
        >
          <p className="stat-value">
            <span className="stat-number">
              {agents.loading && !agents.data ? "—" : formatToken(liquidity, config.loanAsset.decimals, config.loanAsset.symbol)}
            </span>
          </p>
          <p className="stat-hint">
            {agents.error && !agents.data
              ? "Liquidity unavailable. Retry from the lenders panel."
              : `${activeAgents} active ${activeAgents === 1 ? "agent" : "agents"} publishing capacity.`}
          </p>
        </Panel>
      </section>

      <section className="grid">
        <StatTile
          label="Available lending capital"
          value={formatToken(liquidity, config.loanAsset.decimals)}
          unit={config.loanAsset.symbol}
          hint="Free liquidity, excluding reserved and disbursed capital."
          loading={agents.loading && !agents.data}
        />
        <StatTile
          label="Active lenders"
          value={activeAgents}
          hint="Registry status ACTIVE."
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
              agents.loading && !agents.data
                ? "loading"
                : agents.error && !agents.data
                  ? "error"
                  : topLenders.length === 0
                    ? "empty"
                    : "success"
            }
            error={agents.error}
            onRetry={agents.refetch}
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

        <Panel title="From request to possibility">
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
          <div className="stack stack-3">
            <p className="muted">
              A request can accept one offer. The market never holds principal; iUSDC moves from
              the lender vault directly to your wallet.
            </p>
            <div className="cluster">
              <Badge tone="accent">iUSDC</Badge>
              <Badge tone="neutral">{config.collateralAsset.symbol}</Badge>
              <Badge tone="success">{config.networkLabel}</Badge>
            </div>
          </div>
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
            <p className="mono">{config.schedule.graceSeconds} seconds</p>
          </div>
        </div>
      </Panel>

      <p className="muted">
        Read only until you sign. {wallet.account ? "Your wallet is connected." : "Connect a wallet to create, accept, or repay."}
      </p>

      <CreateRequestDialog open={createOpen} onClose={() => setCreateOpen(false)} />
    </div>
  );
}