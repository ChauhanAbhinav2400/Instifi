import { useAppConfig } from "../../app/ConfigProvider.tsx";
import { Link } from "../../router.tsx";
import { useWallet } from "../../wallet/WalletProvider.tsx";
import { useApiQuery } from "../../api/query.ts";
import { isApiError } from "../../api/client.ts";
import { useBalances } from "../../api/balances.ts";
import type { AgentSummary, LiquidationSummary, OracleSnapshot } from "../../api/types.ts";
import { formatDateTime, formatToken, shortAddress } from "../../api/format.ts";
import { Badge } from "../../ui/Badge.tsx";
import { Button } from "../../ui/Button.tsx";
import { DataState } from "../../ui/DataState.tsx";
import { DefinitionList, PageHeading, Panel } from "../../ui/Panel.tsx";
import { Alert } from "../../ui/Feedback.tsx";
import { CopyValue } from "../../ui/CopyValue.tsx";
import { AgentPanel } from "./AgentPanel.tsx";
import { POLL } from "../../api/intervals.ts";

export default function LenderPage() {
  const config = useAppConfig();
  const wallet = useWallet();

  const agents = useApiQuery<{ agents: AgentSummary[] }>(
    wallet.account ? `/api/agents?operator=${wallet.account}&limit=100` : null,
    { interval: POLL.live, enabled: Boolean(wallet.account) },
  );
  const balances = useBalances(wallet.account, { poll: false });
  const backstop = useApiQuery<LiquidationSummary>("/api/liquidation/summary", { interval: POLL.slow });
  const oracle = useApiQuery<OracleSnapshot>("/api/oracle", { interval: POLL.slow });

  const agentList = (agents.data?.agents ?? []).filter((agent) => agent.status !== "RETIRED");

  const primary = (() => {
    if (!wallet.account) {
      return (
        <Button variant="primary" onClick={() => void wallet.connect().catch(() => undefined)} loading={wallet.status === "connecting"}>
          Connect wallet
        </Button>
      );
    }
    if (agents.loading && !agents.data) {
      return (
        <Button variant="primary" disabled loading>
          Loading vaults
        </Button>
      );
    }
    if (agentList.length === 0) {
      return (
        <Link className="btn btn-primary btn-md" to="/fleet">
          Onboard a lender
        </Link>
      );
    }
    return (
      <Button
        variant="primary"
        onClick={() => {
          const input = document.querySelector<HTMLInputElement>(".capital-form input");
          input?.scrollIntoView({ block: "center", behavior: "smooth" });
          input?.focus();
        }}
      >
        Deposit iUSDC
      </Button>
    );
  })();

  return (
    <div className="stack stack-6">
      <PageHeading
        title="Lender dashboard"
        subtitle="Owned agents, vault accounting, capital actions, and runtime gas."
        actions={primary}
      />

      <Panel title="Operator" description="Vault functions are restricted to this wallet.">
        {wallet.account ? (
          <div className="cluster-between">
            <div className="cluster">
              <Badge tone="accent">Operator</Badge>
              <CopyValue value={wallet.account} display={shortAddress(wallet.account, 6)} label="Copy operator address" />
            </div>
            <div className="cluster">
              <span className="muted">
                {config.loanAsset.symbol}{" "}
                {balances.data ? formatToken(balances.data.loan, config.loanAsset.decimals, config.loanAsset.symbol) : "—"}
              </span>
              <span className="muted">
                {config.nativeCurrency.symbol}{" "}
                {balances.data ? formatToken(balances.data.native, 18, config.nativeCurrency.symbol) : "—"}
              </span>
            </div>
          </div>
        ) : (
          <div className="cluster-between">
            <p className="muted">Connect your operator wallet to see vault balances.</p>
            <Button variant="secondary" onClick={() => void wallet.connect().catch(() => undefined)} loading={wallet.status === "connecting"}>
              Connect wallet
            </Button>
          </div>
        )}
      </Panel>

      {wallet.status === "wrong-network" ? (
        <Alert tone="warning" title="Wrong network">
          Switch to {config.networkLabel} ({config.chainId}) in the top banner before depositing or
          withdrawing. The page never switches the chain inside a transaction.
        </Alert>
      ) : null}

      {!wallet.account ? (
        <Panel title="Lender vaults">
          <DataState
            state="empty"
            emptyTitle="No wallet connected."
            emptyBody="Vault-scoped data is not requested without an operator address."
          />
        </Panel>
      ) : agents.error && !agents.data ? (
        <DataState state="error" error={agents.error} onRetry={agents.refetch} />
      ) : agents.loading && !agents.data ? (
        <DataState state="loading" loadingLabel="Loading your lender vaults." skeletonRows={4} />
      ) : agentList.length === 0 ? (
        <Panel title="No lender vault">
          <DataState
            state="empty"
            emptyTitle="The connected address has no lender vault."
            emptyBody="Onboard a lender to create the runtime relationship. The vault itself is deployed outside this screen; the console never asks for a runtime key."
            emptyAction={
              <Link className="btn btn-primary btn-md" to="/fleet">
                Onboard a lender
              </Link>
            }
          />
        </Panel>
      ) : (
        <div className="stack stack-6">
          {agentList.map((agent, index) => (
            <AgentPanel
              key={agent.agentId}
              agent={agent}
              onChanged={() => {
                agents.refetch();
                balances.refetch();
              }}
              loanBalance={balances.data?.loan ?? null}
              nativeBalance={balances.data?.native ?? null}
              primaryDeposit={index === 0}
            />
          ))}
        </div>
      )}

      <Panel title="Liquidation backstop" description="Recovery is the pool proceeds credited to vaults. Bad debt is the uncovered obligation.">
        <DataState
          state={
            backstop.loading && !backstop.data
              ? "loading"
              : backstop.error && !backstop.data && !isApiError(backstop.error, "not_found")
                ? "error"
                : !backstop.data
                  ? "empty"
                  : !backstop.data.pool && backstop.data.liquidatedLoanCount === 0
                    ? "empty"
                    : "success"
          }
          error={backstop.error}
          onRetry={backstop.refetch}
          emptyTitle={isApiError(backstop.error, "not_found") ? "Backstop summary not exposed." : "No liquidations recorded."}
          emptyBody={
            isApiError(backstop.error, "not_found")
              ? config.contracts.LiquidationPool
                ? "The pool address is configured in the manifest. The summary projection is not available on this deployment."
                : "The liquidation backstop is not configured on this deployment."
              : "The backstop stays idle while every loan is current."
          }
        >
          {backstop.data ? (
            <div className="stack stack-3">
              <DefinitionList
                items={[
                  {
                    term: "Pool",
                    value: backstop.data.pool ? shortAddress(backstop.data.pool, 6) : "Not configured on this deployment",
                  },
                  {
                    term: "Total recovered",
                    value: formatToken(backstop.data.totalRecovered, config.loanAsset.decimals, config.loanAsset.symbol),
                    mono: true,
                  },
                  {
                    term: "Total bad debt",
                    value: formatToken(backstop.data.totalBadDebt, config.loanAsset.decimals, config.loanAsset.symbol),
                    mono: true,
                  },
                  { term: "Liquidated loans", value: String(backstop.data.liquidatedLoanCount) },
                  {
                    term: "Last liquidation",
                    value: backstop.data.lastLiquidationAt ? formatDateTime(backstop.data.lastLiquidationAt) : "None",
                  },
                ]}
              />
              {backstop.data.pool === null ? (
                <p className="inline-note">
                  The liquidation backstop is not configured on this deployment. No recovery is
                  estimated off-chain.
                </p>
              ) : null}
              {backstop.data.oracle?.stale || oracle.data?.stale ? (
                <p className="inline-warning">
                  The oracle is stale. New liquidations are blocked until a fresh price is available.
                </p>
              ) : null}
            </div>
          ) : null}
        </DataState>
      </Panel>

      <Panel title="Runtime gas note" tone="muted">
        <p className="muted">
          Native currency sends gas only to the registered runtime. It never grants vault withdrawal
          rights and never changes vault accounting. The runtime key is generated outside this
          browser and is never requested here.
        </p>
      </Panel>
    </div>
  );
}