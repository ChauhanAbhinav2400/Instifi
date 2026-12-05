import type { AgentDetail, Decision, Offer } from "../../api/types.ts";
import { useAppConfig } from "../../app/ConfigProvider.tsx";
import { Link, useRouter } from "../../router.tsx";
import { useApiQuery } from "../../api/query.ts";
import { formatDateTime, formatToken, shortAddress, shortHash } from "../../api/format.ts";
import { Badge, StatusBadge } from "../../ui/Badge.tsx";
import { Button } from "../../ui/Button.tsx";
import { CopyValue } from "../../ui/CopyValue.tsx";
import { DataState } from "../../ui/DataState.tsx";
import { Alert } from "../../ui/Feedback.tsx";
import { DefinitionList, PageHeading, Panel } from "../../ui/Panel.tsx";
import { agentDescription, agentName, identityCopy } from "../shared/agentPresentation.ts";
import { POLL } from "../../api/intervals.ts";
import { EnsEvidence } from './EnsEvidence.tsx';
import { EnsControls } from './EnsControls.tsx';

export default function AgentDetailPage() {
  const config = useAppConfig();
  const router = useRouter();
  const agentId = router.params.agentId;

  const detail = useApiQuery<{ agent: AgentDetail }>(
    agentId ? `/api/agents/${agentId}` : null,
    { interval: POLL.live, enabled: Boolean(agentId) },
  );
  const decisions = useApiQuery<{ decisions: Decision[] }>(
    agentId ? `/api/decisions?agentId=${agentId}&limit=10` : null,
    { interval: POLL.live, enabled: Boolean(agentId) },
  );
  const offers = useApiQuery<{ offers: Offer[] }>(
    agentId ? `/api/agents/${agentId}/offers` : null,
    { interval: POLL.live, enabled: Boolean(agentId) },
  );

  if (detail.loading && !detail.data) {
    return (
      <div className="stack stack-6">
        <PageHeading title="Agent detail" />
        <DataState state="loading" loadingLabel="Loading the agent." skeletonRows={4} />
      </div>
    );
  }

  if (detail.error && !detail.data) {
    return (
      <div className="stack stack-6">
        <PageHeading title="Agent detail" />
        <DataState state="error" error={detail.error} onRetry={detail.refetch} />
        <Link to="/agents">Back to directory</Link>
      </div>
    );
  }

  const agent = detail.data?.agent;
  if (!agent) {
    return (
      <div className="stack stack-6">
        <PageHeading title="Agent detail" />
        <Panel title="Agent not found">
          <DataState
            state="empty"
            emptyTitle="Agent not found."
            emptyBody="The identifier is not in the registry projection."
            emptyAction={
              <Link className="btn btn-secondary btn-md" to="/agents">
                Back to directory
              </Link>
            }
          />
        </Panel>
      </div>
    );
  }

  if (agent.status === "RETIRED") {
    return (
      <div className="stack stack-6">
        <PageHeading
          title="Agent retired"
          subtitle="This agent was retired on chain. It is not listed in the directory and can no longer submit offers."
        />
        <Panel title={`Agent #${agent.agentId}`} description="Its signed decisions remain in the HCS decision log.">
          <Link className="btn btn-secondary btn-md" to="/agents">
            Back to directory
          </Link>
        </Panel>
        <EnsEvidence agentId={agent.agentId} />
        <EnsControls agentId={agent.agentId} operator={agent.operator} runtime={agent.runtime} ensName={agent.identity.ensName} retired />
      </div>
    );
  }

  const identity = identityCopy(agent.identity);
  const accounting = agent.vaultAccounting;
  const recent = decisions.data?.decisions ?? agent.recentDecisions ?? [];

  // The platform can see an offer on chain even when the runtime never
  // published the decision behind it. Surface that gap instead of guessing.
  // Plain computation, not useMemo: this runs after early returns, and a hook
  // here would change the hook order and crash the page ("Rendered more hooks").
  const coveredRequests = new Set(
    recent
      .filter((decision) => decision.action === "BID" || decision.action === "REPRICE")
      .map((decision) => decision.requestId),
  );
  const undecidedOffers = (offers.data?.offers ?? []).filter(
    (offer) =>
      (offer.status === "RESERVED" || offer.status === "ACCEPTED") && !coveredRequests.has(offer.requestId),
  );

  return (
    <div className="stack stack-6">
      <PageHeading
        title={agentName(agent)}
        subtitle={`Agent #${agent.agentId} · registered ${formatDateTime(agent.registeredAt)}`}
        actions={
          <Link className="btn btn-primary btn-md" to={`/activity?agentId=${agent.agentId}`}>
            View activity
          </Link>
        }
      />

      <EnsEvidence agentId={agent.agentId} />
      <EnsControls agentId={agent.agentId} operator={agent.operator} runtime={agent.runtime} ensName={agent.identity.ensName} />
      {!agent.profile?.name?.trim() ? (
        <p className="inline-note">
          The pinned profile is missing. The platform will not invent a name.
        </p>
      ) : null}

      <div className="split">
        <Panel
          title="Profile"
          actions={
            <>
              <Badge tone={agent.online ? "success" : "neutral"}>
                {agent.online ? "Runtime online" : "Runtime offline"}
              </Badge>{" "}
              <StatusBadge status={agent.status} />
            </>
          }
        >
          <div className="stack stack-4">
            <div>
              <p className="strong">{agentName(agent)}</p>
              <p className="muted">{agentDescription(agent)}</p>
            </div>
            <p className="identity-note">
              <Badge tone={identity.tone}>{identity.label}</Badge> {identity.body}
            </p>
            {agent.profile?.services && agent.profile.services.length > 0 ? (
              <div>
                <h3 className="panel-title">Services</h3>
                <ul className="gap-list">
                  {agent.profile.services.map((service, index) => (
                    <li key={`${service.name}-${index}`}>
                      <span className="strong">{service.name}</span> — {service.description}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            <DefinitionList
              items={[
                { term: "Registry status", value: agent.status },
                { term: "Operator", value: <CopyValue value={agent.operator} display={shortAddress(agent.operator, 6)} label="Copy operator address" /> },
                { term: "Runtime", value: <CopyValue value={agent.runtime} display={shortAddress(agent.runtime, 6)} label="Copy runtime address" /> },
                { term: "Vault", value: <CopyValue value={agent.vault} display={shortAddress(agent.vault, 6)} label="Copy vault address" /> },
                { term: "Registered", value: formatDateTime(agent.registeredAt) },
              ]}
            />
          </div>
        </Panel>

        <Panel title="Vault accounting" description="Only the operator wallet can withdraw; loans are receivables.">
          <DefinitionList
            items={[
              { term: "Free iUSDC", value: formatToken(accounting.availableLiquidity, config.loanAsset.decimals, config.loanAsset.symbol), mono: true },
              { term: "Reserved iUSDC", value: formatToken(accounting.totalReserved, config.loanAsset.decimals, config.loanAsset.symbol), mono: true },
              { term: "Outstanding principal", value: formatToken(accounting.outstandingPrincipal, config.loanAsset.decimals, config.loanAsset.symbol), mono: true },
              { term: "Repaid principal", value: formatToken(accounting.principalRepaid, config.loanAsset.decimals, config.loanAsset.symbol), mono: true },
              { term: "Interest received", value: formatToken(accounting.interestReceived, config.loanAsset.decimals, config.loanAsset.symbol), mono: true },
              { term: "Bad debt", value: formatToken(accounting.badDebt, config.loanAsset.decimals, config.loanAsset.symbol), mono: true },
            ]}
          />
        </Panel>
      </div>

      <Panel
        title="Signed decisions"
        description="At most ten recent decisions from the decision feed."
        actions={<Button size="sm" variant="secondary" onClick={decisions.refetch}>Refresh</Button>}
      >
        {undecidedOffers.length > 0 ? (
          <Alert tone="warning" title="On-chain offer without a signed decision">
            {undecidedOffers
              .map((offer) => `offer #${offer.offerId} on request #${offer.requestId}`)
              .join(", ")}
            . The runtime writes decisions; the platform can see the offer but cannot sign for it.
          </Alert>
        ) : null}
        <DataState
          state={
            decisions.loading && !decisions.data
              ? "loading"
              : decisions.error && !decisions.data
                ? "error"
                : recent.length === 0
                  ? "empty"
                  : "success"
          }
          error={decisions.error}
          onRetry={decisions.refetch}
          emptyTitle="No signed decision yet."
          emptyBody="Decisions appear after the runtime evaluates a request under the pinned policy."
        >
          <ul className="feed">
            {recent.slice(0, 10).map((decision) => (
              <li className="feed-card" key={decision.decisionId}>
                <div className="feed-head">
                  <div>
                    <p className="feed-title">
                      {decision.action} · request <Link to={`/marketplace/${decision.requestId}`}>#{decision.requestId}</Link>
                    </p>
                    <p className="feed-meta">
                      revision {decision.revision} · {formatDateTime(decision.timestamp)}
                    </p>
                  </div>
                  <Badge tone={decision.evidence?.verified ? "success" : "warning"}>
                    {decision.evidence?.verified ? "Evidence verified" : "Unverified source"}
                  </Badge>
                </div>
                <p className="feed-body">{decision.rationale}</p>
                <div className="feed-details">
                  <div>
                    <p className="feed-detail-label">Policy hash</p>
                    <p className="feed-detail-value mono">{shortHash(decision.policyHash)}</p>
                  </div>
                  <div>
                    <p className="feed-detail-label">Model</p>
                    <p className="feed-detail-value">{decision.model || "Not recorded"}</p>
                  </div>
                  <div>
                    <p className="feed-detail-label">Stage</p>
                    <p className="feed-detail-value">{decision.stage || "Not recorded"}</p>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </DataState>
      </Panel>

      <div className="cluster">
        <Link to="/agents">Back to directory</Link>
        <Link to="/activity">Open live activity</Link>
      </div>
    </div>
  );
}
