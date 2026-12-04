import type { Economics, EconomicsEntry } from "../../api/types.ts";
import { useAppConfig } from "../../app/ConfigProvider.tsx";
import { useApiQuery } from "../../api/query.ts";
import { formatDateTime, formatToken, shortHash } from "../../api/format.ts";
import { Badge } from "../../ui/Badge.tsx";
import { Button } from "../../ui/Button.tsx";
import { DataState } from "../../ui/DataState.tsx";
import { DefinitionList, PageHeading, Panel } from "../../ui/Panel.tsx";
import { Alert } from "../../ui/Feedback.tsx";
import { POLL } from "../../api/intervals.ts";

export default function EconomicsPage() {
  const config = useAppConfig();
  const economics = useApiQuery<Economics>("/api/economics", { interval: POLL.slow });

  const data = economics.data;
  const download = () => {
    if (!data) return;
    const date = new Date().toISOString().slice(0, 10);
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `instifi-economics-${date}.json`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="stack stack-6">
      <PageHeading
        title="Economics"
        subtitle="Classified receipts, external revenue, seed capital, and disclosed gaps. No estimated totals."
        actions={
          <Button variant="primary" onClick={download} disabled={!data}>
            Download report
          </Button>
        }
      />

      {!data ? <p className="hint">Load the report before downloading.</p> : null}

      <DataState
        state={economics.loading && !data ? "loading" : economics.error && !data ? "error" : "success"}
        error={economics.error}
        onRetry={economics.refetch}
        loadingLabel="Loading the economics report."
      >
        {data ? (
          <div className="stack stack-6">
            {data.status === "incomplete" ? (
              <Alert tone="warning" title="Economic evidence is incomplete">
                Economic evidence is incomplete. The gaps below are disclosed, not estimated.
                {data.reason ? <p>{data.reason}</p> : null}
              </Alert>
            ) : (
              <Alert tone="success" title="Economics report loaded">
                Generated {formatDateTime(data.generatedAt)}.
              </Alert>
            )}

            <Panel title="Assets" description="Grouped by asset symbol. Amounts are base units formatted at token precision.">
              {Object.keys(data.assets).length === 0 ? (
                <DataState
                  state="empty"
                  emptyTitle="No verified economic receipts."
                  emptyBody="External customer revenue and paid input evidence remain incomplete."
                />
              ) : (
                <div className="table-wrap">
                  <table className="table">
                    <caption>Receipts and capital by asset</caption>
                    <thead>
                      <tr>
                        <th scope="col">Asset</th>
                        <th scope="col" className="num">Receipts</th>
                        <th scope="col" className="num">External revenue</th>
                        <th scope="col" className="num">Internal transfers</th>
                        <th scope="col" className="num">Seed capital</th>
                        <th scope="col" className="num">Refunds</th>
                      </tr>
                    </thead>
                    <tbody>
                      {Object.entries(data.assets).map(([symbol, asset]) => (
                        <tr key={symbol}>
                          <th scope="row">{symbol}</th>
                          <td className="num">{formatToken(asset.receipts, decimalsFor(symbol), symbol)}</td>
                          <td className="num">{formatToken(asset.externalRevenue, decimalsFor(symbol), symbol)}</td>
                          <td className="num">{formatToken(asset.internalTransfers, decimalsFor(symbol), symbol)}</td>
                          <td className="num">{formatToken(asset.seedCapital, decimalsFor(symbol), symbol)}</td>
                          <td className="num">{formatToken(asset.refunds, decimalsFor(symbol), symbol)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Panel>

            <Panel
              title="Receipts"
              description="Internal transfers and seed capital are not revenue."
              actions={<Badge tone="neutral">{data.entries.length} entries</Badge>}
            >
              <DataState
                state={data.entries.length === 0 ? "empty" : "success"}
                emptyTitle="No verified economic receipts."
                emptyBody="External customer revenue and paid input evidence remain incomplete."
              >
                <div className="table-wrap">
                  <table className="table">
                    <caption>Classified economic entries</caption>
                    <thead>
                      <tr>
                        <th scope="col">Category</th>
                        <th scope="col">Class</th>
                        <th scope="col" className="num">Amount</th>
                        <th scope="col">Status</th>
                        <th scope="col">Transaction</th>
                        <th scope="col">Evidence</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.entries.map((entry) => (
                        <tr key={entry.id}>
                          <th scope="row">{entry.category}</th>
                          <td>
                            <ClassificationBadge entry={entry} />
                          </td>
                          <td className="num">{formatToken(entry.amount, decimalsFor(entry.asset), entry.asset)}</td>
                          <td>{entry.status}</td>
                          <td className="mono">{shortHash(entry.transactionId)}</td>
                          <td className="mono">{shortHash(entry.evidence)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </DataState>
            </Panel>

            <Panel title="Disclosed gaps" tone={data.gaps.length > 0 ? "warning" : "default"}>
              {data.gaps.length === 0 ? (
                <p className="muted">No gaps were disclosed in this report.</p>
              ) : (
                <ul className="gap-list">
                  {data.gaps.map((gap, index) => (
                    <li key={`${gap}-${index}`}>{gap}</li>
                  ))}
                </ul>
              )}
            </Panel>

            <Panel title="Report metadata" tone="muted">
              <DefinitionList
                items={[
                  { term: "Status", value: data.status },
                  { term: "Generated", value: formatDateTime(data.generatedAt) },
                  { term: "Reason", value: data.reason ?? "None recorded" },
                  { term: "Loan asset", value: `${config.loanAsset.symbol} (${config.loanAsset.decimals} decimals)` },
                ]}
              />
            </Panel>
          </div>
        ) : null}
      </DataState>
    </div>
  );
}

function ClassificationBadge({ entry }: { entry: EconomicsEntry }) {
  if (entry.classification === "external") return <Badge tone="success">External revenue</Badge>;
  if (entry.classification === "refund") return <Badge tone="warning">Refund</Badge>;
  return (
    <span className="cluster">
      <Badge tone="neutral">{entry.classification === "seed" ? "Seed capital" : "Internal transfer"}</Badge>
      <span className="hint">Not revenue</span>
    </span>
  );
}

function decimalsFor(symbol: string): number {
  const upper = symbol.toUpperCase();
  if (upper.includes("USDC") || upper === "BUSDC") return 6;
  return 18;
}