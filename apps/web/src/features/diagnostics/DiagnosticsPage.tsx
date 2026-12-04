import { useState } from "react";
import type { Diagnostics, Health } from "../../api/types.ts";
import { useAppConfig } from "../../app/ConfigProvider.tsx";
import { useApiQuery, invalidate } from "../../api/query.ts";
import { isApiError } from "../../api/client.ts";
import { copyText, formatDateTime, formatRelative } from "../../api/format.ts";
import { Badge } from "../../ui/Badge.tsx";
import { Button } from "../../ui/Button.tsx";
import { CopyValue } from "../../ui/CopyValue.tsx";
import { DataState } from "../../ui/DataState.tsx";
import { DefinitionList, PageHeading, Panel } from "../../ui/Panel.tsx";

export default function DiagnosticsPage() {
  const config = useAppConfig();
  const diagnostics = useApiQuery<Diagnostics>("/api/diagnostics", { interval: 15_000 });
  const health = useApiQuery<Health>("/api/health", { interval: 15_000 });
  const [copied, setCopied] = useState(false);
  const [checkedAt, setCheckedAt] = useState<number | null>(null);

  const data = diagnostics.data;

  const rerun = () => {
    invalidate(["/api/diagnostics", "/api/health", "/api/oracle"]);
    diagnostics.refetch();
    setCheckedAt(Date.now());
  };

  const copy = () => {
    if (!data) return;
    void copyText(JSON.stringify(data, null, 2)).then((ok) => {
      setCopied(ok);
      if (ok) window.setTimeout(() => setCopied(false), 4_000);
    });
  };

  return (
    <div className="stack stack-6">
      <PageHeading
        title="Diagnostics"
        subtitle="Deployment, capability, oracle, indexer, database, MCP, and HCS state. No secrets."
        actions={
          <div className="cluster">
            <Button variant="secondary" onClick={copy} disabled={!data}>
              Copy diagnostics
            </Button>
            <Button variant="primary" onClick={rerun}>
              Re-run checks
            </Button>
          </div>
        }
      />

      <p className="hint" role="status" aria-live="polite">
        {copied ? "Diagnostics copied." : ""}
        {checkedAt ? ` Checks refreshed at ${formatDateTime(checkedAt)}.` : ""}
      </p>

      {isApiError(diagnostics.error, "not_found") && !data ? (
        <Panel
          title="Partial deployment summary"
          tone="warning"
          description="The diagnostics projection is not exposed by this deployment. These values come from the deployment manifest and the health check."
          actions={<Button variant="secondary" size="sm" onClick={diagnostics.refetch}>Retry</Button>}
        >
          <div className="diagnostic-grid">
            <DiagnosticCard title="API">
              <DefinitionList
                items={[
                  { term: "Status", value: health.data?.status ?? "Not exposed" },
                  { term: "Version", value: "Not exposed", mono: true },
                  { term: "Uptime", value: "Not exposed" },
                ]}
              />
            </DiagnosticCard>
            <DiagnosticCard title="Network">
              <DefinitionList
                items={[
                  { term: "Name", value: config.networkLabel },
                  { term: "Chain id", value: String(config.chainId), mono: true },
                  { term: "RPC host", value: redactUrl(config.rpcUrl), mono: true },
                  { term: "Explorer", value: config.explorerUrl ?? "Not configured" },
                ]}
              />
            </DiagnosticCard>
            <DiagnosticCard title="Capabilities">
              <ul className="capability-list">
                {Object.entries(config.capabilities).map(([name, configured]) => (
                  <li key={name}>
                    <span>{name.toUpperCase()}</span>
                    <span>{configured ? "Configured" : "Not configured"}</span>
                  </li>
                ))}
              </ul>
            </DiagnosticCard>
            <DiagnosticCard title="Contracts">
              <div className="stack stack-3">
                {Object.entries(config.contracts).map(([name, address]) =>
                  address ? (
                    <div key={name} className="cluster-between">
                      <span className="strong">{name}</span>
                      <CopyValue value={address} label={`Copy ${name} address`} />
                    </div>
                  ) : null,
                )}
              </div>
            </DiagnosticCard>
            <DiagnosticCard title="Oracle">
              <DefinitionList
                items={[
                  { term: "Kind", value: config.oracle?.kind ?? "Not reported" },
                  { term: "Source", value: config.oracle?.source ?? "Not reported" },
                  { term: "Max age", value: config.oracle ? `${config.oracle.maxAgeSeconds} seconds` : "Not reported" },
                  { term: "Live snapshot", value: "Not exposed by this deployment" },
                ]}
              />
            </DiagnosticCard>
            <DiagnosticCard title="Indexer">
              <DefinitionList
                items={[
                  { term: "Cursor", value: config.indexer?.cursor ?? "Not exposed", mono: Boolean(config.indexer) },
                  { term: "Lag", value: config.indexer ? `${config.indexer.lagBlocks} blocks` : "Not exposed" },
                  { term: "Status", value: config.indexer ? (config.indexer.healthy ? "Reported healthy" : "Reported unhealthy") : "Not exposed" },
                ]}
              />
            </DiagnosticCard>
            <DiagnosticCard title="Database and MCP">
              <DefinitionList
                items={[
                  { term: "Database", value: config.capabilities.postgres ? "Configured" : "Not configured" },
                  { term: "MCP", value: "Not exposed by the manifest" },
                  { term: "Manifest version", value: config.protocolVersion ?? "instifi.lender", mono: true },
                ]}
              />
            </DiagnosticCard>
            <DiagnosticCard title="HCS">
              <DefinitionList
                items={[
                  { term: "Configured", value: config.capabilities.hcs ? "Configured" : "Not configured" },
                  { term: "Market topic", value: config.topics?.market ?? "Not reported", mono: Boolean(config.topics?.market) },
                  { term: "Decisions topic", value: config.topics?.decisions ?? "Not reported", mono: Boolean(config.topics?.decisions) },
                ]}
              />
            </DiagnosticCard>
          </div>
        </Panel>
      ) : null}

      <DataState
        state={diagnostics.loading && !data ? "loading" : diagnostics.error && !data && !isApiError(diagnostics.error, "not_found") ? "error" : "success"}
        error={diagnostics.error}
        onRetry={diagnostics.refetch}
        loadingLabel="Reading diagnostics."
      >
        {data ? (
          <div className="diagnostic-grid">
            <DiagnosticCard title="API">
              <DefinitionList
                items={[
                  { term: "Version", value: data.api.version, mono: true },
                  { term: "Uptime", value: uptime(data.api.uptimeSeconds) },
                  { term: "Status", value: data.api.status },
                  { term: "Checked", value: `${formatDateTime(data.checkedAt)} (${formatRelative(data.checkedAt)})` },
                ]}
              />
            </DiagnosticCard>

            <DiagnosticCard title="Network">
              <DefinitionList
                items={[
                  { term: "Name", value: data.network.name },
                  { term: "Chain id", value: String(data.network.chainId), mono: true },
                  { term: "RPC host", value: data.network.rpcHost, mono: true },
                  { term: "Block", value: data.network.blockNumber, mono: true },
                  { term: "Explorer", value: data.network.explorerUrl ?? config.explorerUrl ?? "Not configured" },
                ]}
              />
            </DiagnosticCard>

            <DiagnosticCard title="Capabilities">
              <ul className="capability-list">
                {(
                  [
                    ["HTS", data.capabilities.hts],
                    ["HCS", data.capabilities.hcs],
                    ["ENS", data.capabilities.ens],
                    ["x402", data.capabilities.x402],
                    ["Chainlink", data.capabilities.chainlink],
                    ["Postgres", data.capabilities.postgres],
                    ["Model", data.capabilities.model],
                  ] as Array<[string, boolean]>
                ).map(([label, configured]) => (
                  <li key={label}>
                    <span>{label}</span>
                    <span>{configured ? "Configured" : "Not configured"}</span>
                  </li>
                ))}
              </ul>
            </DiagnosticCard>

            <DiagnosticCard title="Manifest">
              <DefinitionList
                items={[
                  { term: "Schema", value: data.manifest.schemaVersion, mono: true },
                  { term: "Deployment block", value: data.manifest.deploymentBlock, mono: true },
                  { term: "Oracle kind", value: data.manifest.oracle.kind },
                  { term: "Oracle source", value: data.manifest.oracle.source },
                  { term: "Oracle max age", value: `${data.manifest.oracle.maxAge} seconds` },
                ]}
              />
            </DiagnosticCard>

            <DiagnosticCard title="Contracts">
              <div className="stack stack-3">
                {Object.entries(data.contracts).map(([name, contract]) => (
                  <div key={name} className="cluster-between">
                    <div className="stack stack-2">
                      <span className="strong">{name}</span>
                      <CopyValue value={contract.address} label={`Copy ${name} address`} />
                    </div>
                    <Badge tone={contract.codePresent ? "success" : "danger"}>
                      {contract.codePresent ? "Bytecode present" : "Bytecode missing"}
                    </Badge>
                  </div>
                ))}
              </div>
            </DiagnosticCard>

            <DiagnosticCard title="Oracle">
              <DefinitionList
                items={[
                  { term: "Price", value: data.oracle.price, mono: true },
                  { term: "Decimals", value: String(data.oracle.decimals), mono: true },
                  { term: "Updated", value: formatDateTime(data.oracle.updatedAt) },
                  { term: "Age", value: `${data.oracle.ageSeconds} seconds` },
                  { term: "Freshness", value: data.oracle.stale ? "Stale" : "Fresh" },
                  { term: "Source", value: data.oracle.source },
                ]}
              />
            </DiagnosticCard>

            <DiagnosticCard title="Indexer">
              <DefinitionList
                items={[
                  { term: "Last block", value: data.indexer.lastBlock, mono: true },
                  { term: "Lag", value: `${data.indexer.lagBlocks} blocks` },
                  { term: "Status", value: data.indexer.status },
                ]}
              />
            </DiagnosticCard>

            <DiagnosticCard title="Database">
              <DefinitionList
                items={[
                  { term: "Status", value: data.database.status },
                  { term: "Migrations", value: data.database.migrations },
                  { term: "Latency", value: `${data.database.latencyMs} ms` },
                ]}
              />
            </DiagnosticCard>

            <DiagnosticCard title="MCP">
              <DefinitionList
                items={[
                  { term: "Enabled", value: data.mcp.enabled ? "Enabled" : "Not configured" },
                  { term: "URL", value: redactUrl(data.mcp.url), mono: true },
                  { term: "Tools", value: `${data.mcp.tools.length} listed` },
                ]}
              />
              <ul className="capability-list">
                {data.mcp.tools.slice(0, 12).map((tool) => (
                  <li key={tool}>
                    <span className="mono">{tool}</span>
                  </li>
                ))}
              </ul>
            </DiagnosticCard>

            <DiagnosticCard title="HCS">
              <DefinitionList
                items={[
                  { term: "Configured", value: data.hcs.configured ? "Configured" : "Not configured" },
                  { term: "Market topic", value: data.hcs.marketTopic ?? "Not reported", mono: Boolean(data.hcs.marketTopic) },
                  { term: "Decisions topic", value: data.hcs.decisionsTopic ?? "Not reported", mono: Boolean(data.hcs.decisionsTopic) },
                  {
                    term: "Cursor",
                    value: data.hcs.cursor
                      ? `${data.hcs.cursor.sequence} at ${formatDateTime(data.hcs.cursor.consensusTimestamp)}`
                      : "Not reported",
                  },
                ]}
              />
            </DiagnosticCard>
          </div>
        ) : null}
      </DataState>

      <Panel title="Redaction" tone="muted">
        <p className="muted">
          The API redacts the RPC host. This page never reads environment variables, secrets,
          database URLs, or private keys. Copying diagnostics copies only the visible projection.
        </p>
      </Panel>
    </div>
  );
}

function DiagnosticCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="diagnostic-card" aria-labelledby={`diag-${title}`}>
      <h2 id={`diag-${title}`}>{title}</h2>
      {children}
    </section>
  );
}

function uptime(seconds: number): string {
  if (!Number.isFinite(seconds)) return "—";
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours > 0) return `${hours} h ${minutes} min`;
  return `${minutes} min`;
}

function redactUrl(value: string): string {
  try {
    const url = new URL(value, window.location.origin);
    return `${url.origin}${url.pathname}`;
  } catch {
    return value.split("?")[0];
  }
}