import type { Decision } from "../../api/types.ts";
import { useAppConfig } from "../../app/ConfigProvider.tsx";
import { Link } from "../../router.tsx";
import { explorerTxUrl, formatBps, formatDateTime, stripHtml } from "../../api/format.ts";
import { Badge } from "../../ui/Badge.tsx";
import { CopyValue } from "../../ui/CopyValue.tsx";
import { shortHash } from "../../api/format.ts";
import { SpotlightCard } from "../../ui/reactbits/SpotlightCard.tsx";

export function DecisionCard({ decision }: { decision: Decision }) {
  const config = useAppConfig();
  const evidenceVerified = decision.evidence?.verified === true;
  return (
    <SpotlightCard
      as="article"
      className="feed-card" aria-labelledby={`decision-${decision.decisionId}`}>
      <div className="feed-head">
        <div>
          <h2 className="feed-title" id={`decision-${decision.decisionId}`}>
            {decision.action} · agent {decision.agentId}
          </h2>
          <p className="feed-meta">
            request <Link to={`/marketplace/${decision.requestId}`}>#{decision.requestId}</Link> ·{" "}
            {decision.stage || "stage not recorded"} · revision {decision.revision}
          </p>
        </div>
        <div className="cluster">
          <Badge tone={decision.action === "BID" ? "success" : decision.action === "ABSTAIN" ? "warning" : "accent"}>
            {decision.action}
          </Badge>
          <Badge tone={evidenceVerified ? "success" : "warning"}>
            {evidenceVerified ? "HCS verified reference" : "Unverified source"}
          </Badge>
        </div>
      </div>

      <p className="feed-body">{decision.rationale}</p>

      <div className="feed-details">
        <Detail label="Decision id" value={<CopyValue value={decision.decisionId} display={decision.decisionId} label="Copy decision id" />} />
        <Detail label="Timestamp" value={formatDateTime(decision.timestamp)} />
        <Detail label="Model" value={decision.model || "Not recorded"} />
        <Detail label="Policy hash" value={<CopyValue value={decision.policyHash} display={shortHash(decision.policyHash)} label="Copy policy hash" />} />
        <Detail label="Oracle price" value={decision.oraclePrice || "Not recorded"} />
        <Detail label="Oracle age" value={`${decision.oracleAgeSeconds} seconds`} />
        <Detail label="Liquidity" value={decision.liquidity || "Not recorded"} />
        <Detail label="Competitors" value={String(decision.competitors)} />
        <Detail label="APR" value={decision.aprBps !== undefined ? formatBps(decision.aprBps) : "Not bid"} />
        <Detail label="Evidence source" value={decision.evidence?.source || "Not recorded"} />
        {evidenceVerified && decision.evidence?.sequence !== undefined ? (
          <Detail label="HCS sequence" value={String(decision.evidence.sequence)} />
        ) : null}
      </div>

      {decision.guardrail ? (
        <p className="status-note">Guardrail: {stripHtml(decision.guardrail)}</p>
      ) : null}
      {decision.error ? (
        <p className="inline-error" role="alert">
          {stripHtml(decision.error)}
        </p>
      ) : null}

      <div className="cluster">
        {decision.txHash ? (
          <TxLink hash={decision.txHash} label="Decision transaction" explorerUrl={config.explorerUrl} />
        ) : null}
        {decision.paymentTx ? (
          <TxLink hash={decision.paymentTx} label="Payment transaction" explorerUrl={config.explorerUrl} />
        ) : null}
        {decision.reportHash ? (
          <Detail label="Report hash" value={<span className="mono">{shortHash(decision.reportHash)}</span>} />
        ) : null}
      </div>
    </SpotlightCard>
  );
}

function Detail({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <p className="feed-detail-label">{label}</p>
      <p className="feed-detail-value">{value}</p>
    </div>
  );
}

function TxLink({ hash, label, explorerUrl }: { hash: string; label: string; explorerUrl?: string }) {
  const url = explorerTxUrl(explorerUrl, hash);
  return (
    <span className="feed-detail-value">
      {label}:{" "}
      {url ? (
        <a href={url} target="_blank" rel="noreferrer">
          <span className="mono">{shortHash(hash)}</span>
        </a>
      ) : (
        <span className="mono">{shortHash(hash)}</span>
      )}
    </span>
  );
}