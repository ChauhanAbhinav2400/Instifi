import { useMemo, useState } from "react";
import type { Decision, HcsActivity, HcsMessage } from "../../api/types.ts";
import { useAppConfig } from "../../app/ConfigProvider.tsx";
import { Link, useRouter } from "../../router.tsx";
import { useApiQuery } from "../../api/query.ts";
import { explorerTxUrl, formatDateTime, parseTime, shortHash } from "../../api/format.ts";
import { Badge } from "../../ui/Badge.tsx";
import { Button } from "../../ui/Button.tsx";
import { DataState } from "../../ui/DataState.tsx";
import { PageHeading, Panel } from "../../ui/Panel.tsx";
import { SelectField } from "../../ui/Field.tsx";
import { SpotlightCard } from "../../ui/reactbits/SpotlightCard.tsx";
import { AnimatedList } from "../../ui/reactbits/AnimatedList.tsx";
import { DecisionCard } from "./DecisionCard.tsx";

type Filter = "all" | "market" | "BID" | "ABSTAIN" | "REPRICE" | "CANCEL" | "BUY_REPORT";

const FILTERS: Array<{ value: Filter; label: string }> = [
  { value: "all", label: "All records" },
  { value: "market", label: "Market publications" },
  { value: "BID", label: "BID" },
  { value: "ABSTAIN", label: "ABSTAIN" },
  { value: "REPRICE", label: "REPRICE" },
  { value: "CANCEL", label: "CANCEL" },
  { value: "BUY_REPORT", label: "BUY_REPORT" },
];

type FeedItem =
  | { kind: "hcs"; at: number; message: HcsMessage }
  | { kind: "decision"; at: number; decision: Decision };

export default function ActivityPage() {
  const config = useAppConfig();
  const router = useRouter();
  const agentId = router.query.get("agentId");
  const [filter, setFilter] = useState<Filter>("all");
  const [paused, setPaused] = useState(false);

  const interval = paused ? undefined : 5_000;

  const hcs = useApiQuery<HcsActivity>("/api/hcs/activity?limit=50", { interval });
  const decisions = useApiQuery<{ decisions: Decision[] }>(
    `/api/decisions?${agentId ? `agentId=${encodeURIComponent(agentId)}&` : ""}limit=50`,
    { interval },
  );

  const items = useMemo<FeedItem[]>(() => {
    const merged: FeedItem[] = [];
    for (const message of hcs.data?.messages ?? []) {
      merged.push({ kind: "hcs", at: parseTime(message.consensusTimestamp) ?? 0, message });
    }
    for (const decision of decisions.data?.decisions ?? []) {
      merged.push({ kind: "decision", at: parseTime(decision.timestamp) ?? 0, decision });
    }
    return merged.sort((a, b) => b.at - a.at);
  }, [hcs.data, decisions.data]);

  const filtered = useMemo(() => {
    if (filter === "all") return items;
    if (filter === "market") {
      return items.filter((item) => item.kind === "hcs" && item.message.topic === "market");
    }
    return items.filter((item) => item.kind === "decision" && item.decision.action === filter);
  }, [filter, items]);

  const loading = (hcs.loading && !hcs.data) || (decisions.loading && !decisions.data);
  const error = hcs.error && !hcs.data ? hcs.error : decisions.error && !decisions.data ? decisions.error : null;

  const refresh = () => {
    hcs.refetch();
    decisions.refetch();
  };

  return (
    <div className="stack stack-6">
      <PageHeading
        title="Live agent activity"
        subtitle="HCS publication records and signed decisions. Publication order is not financial order."
        actions={
          <Button variant="primary" onClick={refresh}>
            Refresh feed
          </Button>
        }
      />

      <HcsStatusPanel activity={hcs.data} error={hcs.error} />

      {agentId ? (
        <div className="cluster-between status-note">
          <span>
            Filtered to agent <span className="mono">{agentId}</span>.
          </span>
          <Button size="sm" variant="secondary" onClick={() => router.navigate("/activity")}>
            Clear agent filter
          </Button>
        </div>
      ) : null}

      <Panel title="Feed">
        <div className="toolbar">
          <SelectField label="Filter records" value={filter} onChange={(value) => setFilter(value as Filter)} options={FILTERS} />
          <label className="checkbox-field" htmlFor="pause-feed">
            <input
              id="pause-feed"
              type="checkbox"
              checked={paused}
              onChange={(event) => setPaused(event.target.checked)}
            />
            <span>Pause live feed</span>
          </label>
          <span className="muted" aria-live="polite">
            {filtered.length} {filtered.length === 1 ? "record" : "records"}
          </span>
        </div>

        {paused ? (
          <p className="inline-note">
            Live feed paused. Use Refresh feed for the latest records.
          </p>
        ) : null}

        <DataState
          state={loading ? "loading" : error ? "error" : filtered.length === 0 ? "empty" : "success"}
          error={error}
          onRetry={refresh}
          emptyTitle={filter === "all" ? "No signed decisions yet." : "No records match this filter."}
          emptyBody={
            filter === "all"
              ? "Decisions appear after a runtime evaluates a request."
              : "Change the filter or clear it to see every record."
          }
          emptyAction={
            filter === "all" ? null : (
              <Button size="sm" variant="secondary" onClick={() => setFilter("all")}>
                Clear filter
              </Button>
            )
          }
        >
          <AnimatedList
            as="ol"
            className="feed"
            items={filtered}
            getKey={(item) =>
              item.kind === "hcs" ? `hcs-${item.message.id}` : `decision-${item.decision.decisionId}`
            }
            renderItem={(item) =>
              item.kind === "hcs" ? (
                <HcsCard message={item.message} explorerUrl={config.explorerUrl} />
              ) : (
                <DecisionCard decision={item.decision} />
              )
            }
          />
        </DataState>
      </Panel>

      <p className="hint">
        HCS establishes publication order; contracts determine financial state. A missing HCS topic
        is a deployment state, not an agent failure.
      </p>
    </div>
  );
}

function HcsStatusPanel({ activity, error }: { activity: HcsActivity | undefined; error: unknown }) {
  if (!activity) {
    if (error) {
      return (
        <div className="hcs-status hcs-warning" role="status">
          HCS status could not be read. The decision feed below still renders chain-derived records.
        </div>
      );
    }
    return (
      <div className="hcs-status" aria-busy="true">
        Reading the HCS relay…
      </div>
    );
  }
  if (activity.status === "not_configured") {
    return (
      <div className="hcs-status">
        <strong>HCS is not configured on this deployment.</strong> Market state remains readable from
        the chain.
      </div>
    );
  }
  if (activity.status === "degraded") {
    return (
      <div className="hcs-status hcs-warning" role="status">
        <strong>HCS is degraded.</strong> The cursor has not advanced. Chain state remains
        authoritative.
        {activity.error ? <p className="inline-warning">{activity.error.message}</p> : null}
      </div>
    );
  }
  return (
    <div className="hcs-status hcs-ok">
      <strong>HCS relay is publishing.</strong>{" "}
      {activity.topics
        ? `Market topic ${activity.topics.market}; decisions topic ${activity.topics.decisions}.`
        : "Topics are not reported."}
      {activity.relay ? (
        <p className="hint">
          Last sequence {activity.relay.lastSequence} · checked {formatDateTime(activity.relay.checkedAt)}
        </p>
      ) : null}
    </div>
  );
}

function HcsCard({ message, explorerUrl }: { message: HcsMessage; explorerUrl?: string }) {
  const txUrl = message.txHash ? explorerTxUrl(explorerUrl, message.txHash) : null;
  return (
    <SpotlightCard as="article" className="feed-card">
      <div className="feed-head">
        <div>
          <p className="feed-title">
            {message.kind} · {message.topic} topic
          </p>
          <p className="feed-meta">
            {message.requestId ? (
              <>
                request{" "}
                {message.verified ? (
                  <Link to={`/marketplace/${message.requestId}`}>#{message.requestId}</Link>
                ) : (
                  <span title="This message is not matched to a request in this database">
                    #{message.requestId} (not in this deployment)
                  </span>
                )}{" "}
                ·{" "}
              </>
            ) : null}
            {message.agentId ? `agent ${message.agentId} · ` : ""}
            {formatDateTime(message.consensusTimestamp)}
          </p>
        </div>
        <Badge
          tone={
            message.kind === "decision.recorded"
              ? message.verified
                ? "success"
                : "warning"
              : "neutral"
          }
        >
          {message.kind === "decision.recorded"
            ? message.verified
              ? "HCS verified reference"
              : "Not matched to a stored decision"
            : "HCS consensus record"}
        </Badge>
      </div>

      <div className="feed-details">
        {message.verified ? (
          <div>
            <p className="feed-detail-label">Sequence</p>
            <p className="feed-detail-value mono">{message.sequence}</p>
          </div>
        ) : null}
        <div>
          <p className="feed-detail-label">Record id</p>
          <p className="feed-detail-value mono">{message.id}</p>
        </div>
        <div>
          <p className="feed-detail-label">Transaction</p>
          <p className="feed-detail-value">
            {message.txHash ? (
              txUrl ? (
                <a href={txUrl} target="_blank" rel="noreferrer">
                  <span className="mono">{shortHash(message.txHash)}</span>
                </a>
              ) : (
                <span className="mono">{shortHash(message.txHash)}</span>
              )
            ) : (
              "Not recorded"
            )}
          </p>
        </div>
      </div>

      <p className="hint">HCS establishes publication order; contracts determine financial state.</p>
    </SpotlightCard>
  );
}