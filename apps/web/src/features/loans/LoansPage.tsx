import { useEffect, useMemo, useState } from "react";
import { useRouter } from "../../router.tsx";
import { useAppConfig } from "../../app/ConfigProvider.tsx";
import { useWallet } from "../../wallet/WalletProvider.tsx";
import { useApiQuery, invalidate } from "../../api/query.ts";
import { isApiError } from "../../api/client.ts";
import type { Loan, LiquidationSummary, OracleSnapshot } from "../../api/types.ts";
import {
  formatBps,
  formatDate,
  formatDateTime,
  formatRelative,
  formatToken,
  parseTime,
  shortAddress,
  shortHash,
} from "../../api/format.ts";
import { publicClientFromConfig } from "../../wallet/chain.ts";
import { useTx } from "../../tx/useTx.ts";
import { erc20Abi, loanAbi } from "../../tx/abis.ts";
import { Button } from "../../ui/Button.tsx";
import { DataState } from "../../ui/DataState.tsx";
import { PageHeading, Panel, DefinitionList } from "../../ui/Panel.tsx";
import { StatusBadge } from "../../ui/Badge.tsx";
import { SpotlightCard } from "../../ui/reactbits/SpotlightCard.tsx";
import { ProgressMeter } from "../../ui/ProgressMeter.tsx";
import { loanToValuePercent } from "./ltv.ts";
import { TxProgress } from "../../ui/TxProgress.tsx";
import { Dialog } from "../../ui/Dialog.tsx";
import { Alert } from "../../ui/Feedback.tsx";
import { POLL } from "../../api/intervals.ts";

export default function LoansPage() {
  const config = useAppConfig();
  const wallet = useWallet();
  const router = useRouter();
  const selectedLoanId = router.query.get("loan");
  const [payTarget, setPayTarget] = useState<Loan | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const loans = useApiQuery<{ loans: Loan[] }>(
    wallet.account ? `/api/loans?borrower=${wallet.account}` : null,
    { interval: POLL.live, enabled: Boolean(wallet.account) },
  );
  const oracle = useApiQuery<OracleSnapshot>("/api/oracle", { interval: POLL.slow });
  const backstop = useApiQuery<LiquidationSummary>("/api/liquidation/summary", { interval: POLL.slow });

  const payTx = useTx({ config });
  const defaultTx = useTx({ config });
  const liquidateTx = useTx({ config });

  useEffect(() => {
    setActionError(null);
    setPayTarget(null);
  }, [wallet.account]);

  const loanList = loans.data?.loans ?? [];
  const selectedLoan = selectedLoanId ? loanList.find((loan) => loan.loanId === selectedLoanId) ?? null : null;
  // The list is the borrower's whole history, not only what is still payable.
  const openLoans = loanList.filter((loan) => loan.status === "ACTIVE" || loan.status === "DEFAULTED");
  const closedLoans = loanList.filter((loan) => loan.status === "REPAID" || loan.status === "LIQUIDATED");

  const pay = async (loan: Loan) => {
    if (!wallet.account) {
      setActionError("Connect the borrower wallet to pay an installment.");
      return;
    }
    setActionError(null);
    try {
      const publicClient = publicClientFromConfig(config);
      const allowance = (await publicClient.readContract({
        address: config.contracts.LoanToken,
        abi: erc20Abi,
        functionName: "allowance",
        args: [wallet.account, config.contracts.InstallmentLoan],
      })) as bigint;
      const amountDue = BigInt(loan.amountDue);
      const steps = [];
      const totalSteps = allowance < amountDue ? 2 : 1;
      if (allowance < amountDue) {
        steps.push({
          kind: "contract" as const,
          label: `Step 1 of ${totalSteps}: Approve ${config.loanAsset.symbol}`,
          address: config.contracts.LoanToken,
          abi: erc20Abi,
          functionName: "approve",
          args: [config.contracts.InstallmentLoan, amountDue],
        });
      }
      steps.push({
        kind: "contract" as const,
        label:
          totalSteps === 2
            ? "Step 2 of 2: Pay installment"
            : "Pay installment",
        address: config.contracts.InstallmentLoan,
        abi: loanAbi,
        functionName: "payInstallment",
        args: [BigInt(loan.loanId)],
      });
      const finalPayment = loan.paidCount + 1 >= loan.installmentCount;
      const outcome = await payTx.run({
        steps,
        refresh: ["/api/loans", "/api/agents", "/api/liquidation", "/api/balances"],
        successMessage: finalPayment ? "Installment paid. Collateral released." : "Installment paid.",
        onConfirmed: () => {
          invalidate(["/api/loans", "/api/agents", "/api/liquidation"]);
          loans.refetch();
        },
      });
      if (outcome) setPayTarget(null);
    } catch {
      setActionError("The payment could not be prepared. Refresh the loan and review the amount due.");
    }
  };

  const markDefault = async (loan: Loan) => {
    setActionError(null);
    const outcome = await defaultTx.run({
      steps: [
        {
          kind: "contract",
          label: `Mark loan ${loan.loanId} default`,
          address: config.contracts.InstallmentLoan,
          abi: loanAbi,
          functionName: "markDefault",
          args: [BigInt(loan.loanId)],
        },
      ],
      refresh: ["/api/loans", "/api/liquidation"],
      successMessage: "Loan marked default.",
      onConfirmed: () => loans.refetch(),
    });
    if (outcome) loans.refetch();
  };

  const liquidate = async (loan: Loan) => {
    setActionError(null);
    const outcome = await liquidateTx.run({
      steps: [
        {
          kind: "contract",
          label: `Liquidate loan ${loan.loanId}`,
          address: config.contracts.InstallmentLoan,
          abi: loanAbi,
          functionName: "liquidate",
          args: [BigInt(loan.loanId)],
        },
      ],
      refresh: ["/api/loans", "/api/agents", "/api/liquidation"],
      successMessage: "Loan liquidated. Recovery and bad debt are recorded.",
      onConfirmed: () => loans.refetch(),
    });
    if (outcome) loans.refetch();
  };

  const poolConfigured = Boolean(config.contracts.LiquidationPool);
  const oracleStale = oracle.data?.stale === true;

  return (
    <div className="stack stack-6">
      <PageHeading
        title="My loans"
        subtitle="Track installments and collateral. A closed payment window hides the pay action."
      />

      {!wallet.account ? (
        <Alert tone="info" title="Connect a wallet">
          Loans are scoped to the borrower address. Connect the wallet that signed the request.
        </Alert>
      ) : null}

      {actionError ? <Alert tone="danger" title="Action not started">{actionError}</Alert> : null}

      <Panel
        title="Borrower loans"
        description={
          wallet.account
            ? `All loans for ${shortAddress(wallet.account, 6)} — open and closed, newest first.`
            : "No wallet connected."
        }
      >
        <DataState
          state={
            !wallet.account
              ? "empty"
              : loans.loading && !loans.data
                ? "loading"
                : loans.error && !loans.data
                  ? "error"
                  : loanList.length === 0
                    ? "empty"
                    : "success"
          }
          error={loans.error}
          onRetry={loans.refetch}
          emptyTitle={wallet.account ? "You have no loans yet." : "Connect a wallet to see loans."}
          emptyBody={
            wallet.account
              ? "Accept an offer in the marketplace to create your first loan."
              : "Reads are available without a wallet; this list is scoped to the connected borrower."
          }
          emptyAction={
            wallet.account ? (
              <Button variant="primary" size="sm" onClick={() => router.navigate("/marketplace")}>
                Browse marketplace
              </Button>
            ) : null
          }
        >
          {openLoans.length > 0 ? (
            <>
              <p className="muted">Open · {openLoans.length}</p>
              <div className="loan-grid">
                {openLoans.map((loan) => (
                  <LoanCard
                    key={loan.loanId}
                    loan={loan}
                    oracle={oracle.data ?? null}
                    poolConfigured={poolConfigured}
                    oracleStale={oracleStale}
                    busy={payTx.busy || defaultTx.busy || liquidateTx.busy}
                    onPay={() => {
                      setPayTarget(loan);
                      void pay(loan);
                    }}
                    onMarkDefault={() => void markDefault(loan)}
                    onLiquidate={() => void liquidate(loan)}
                    connected={Boolean(wallet.account)}
                  />
                ))}
              </div>
            </>
          ) : null}

          {closedLoans.length > 0 ? (
            <>
              <p className="muted">History · {closedLoans.length}</p>
              <div className="loan-grid">
                {closedLoans.map((loan) => (
                  <LoanCard
                    key={loan.loanId}
                    loan={loan}
                    oracle={oracle.data ?? null}
                    poolConfigured={poolConfigured}
                    oracleStale={oracleStale}
                    busy={payTx.busy || defaultTx.busy || liquidateTx.busy}
                    onPay={() => {
                      setPayTarget(loan);
                      void pay(loan);
                    }}
                    onMarkDefault={() => void markDefault(loan)}
                    onLiquidate={() => void liquidate(loan)}
                    connected={Boolean(wallet.account)}
                  />
                ))}
              </div>
            </>
          ) : null}
        </DataState>
      </Panel>

      <div className="split">
        <Panel title="Liquidation backstop" description="Recovery and bad debt are recorded at liquidation.">
          <DataState
            state={
              backstop.loading && !backstop.data
                ? "loading"
                : backstop.error && !backstop.data && !isApiError(backstop.error, "not_found")
                  ? "error"
                  : !backstop.data
                    ? "empty"
                    : backstop.data.liquidatedLoanCount === 0 && !backstop.data.pool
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
                      value: backstop.data.pool ? shortAddress(backstop.data.pool, 6) : "Not configured",
                      mono: Boolean(backstop.data.pool),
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
                  <p className="inline-note">The liquidation backstop is not configured on this deployment.</p>
                ) : null}
                {backstop.data.oracle?.stale ? (
                  <p className="inline-warning">
                    The oracle is stale. New liquidations are blocked until a fresh price is available.
                  </p>
                ) : null}
              </div>
            ) : null}
          </DataState>
        </Panel>

        <Panel title="Oracle" description="LTV context only; liquidation is decided on-chain.">
          <DataState
            state={
              oracle.loading && !oracle.data
                ? "loading"
                : oracle.error && !oracle.data && !isApiError(oracle.error, "not_found")
                  ? "error"
                  : "success"
            }
            error={oracle.error}
            onRetry={oracle.refetch}
          >
            {oracle.data ? (
              <DefinitionList
                items={[
                  { term: "Source", value: oracle.data.source },
                  { term: "Price", value: `${oracle.data.price} (${oracle.data.decimals} decimals)`, mono: true },
                  { term: "Updated", value: `${formatDateTime(oracle.data.updatedAt)} (${formatRelative(oracle.data.updatedAt)})` },
                  { term: "Age", value: `${oracle.data.ageSeconds} seconds` },
                  {
                    term: "Freshness",
                    value: oracle.data.stale ? "Stale — liquidation is blocked" : "Fresh",
                  },
                ]}
              />
            ) : isApiError(oracle.error, "not_found") ? (
              <DefinitionList
                items={[
                  { term: "Kind", value: config.oracle?.kind ?? "Not reported" },
                  { term: "Source", value: config.oracle?.source ?? "Not reported" },
                  { term: "Max age", value: config.oracle ? `${config.oracle.maxAgeSeconds} seconds` : "Not reported" },
                  { term: "Live price", value: "The oracle snapshot projection is not exposed by this deployment." },
                  { term: "LTV", value: "Omitted while freshness cannot be proven." },
                ]}
              />
            ) : null}
          </DataState>
        </Panel>
      </div>

      {payTarget ? (
        <div className="status-note">
          <strong>Payment in progress for loan {payTarget.loanId}.</strong>{" "}
          {payTx.state.error ?? payTx.state.message ?? "The wallet prompt controls the next step."}
        </div>
      ) : null}

      <Dialog
        open={Boolean(selectedLoan)}
        onClose={() => router.navigate("/loans")}
        title={selectedLoan ? `Loan ${selectedLoan.loanId}` : "Loan"}
        description="Immutable installment schedule. Only paidAt and cumulative counters change."
        size="lg"
      >
        {selectedLoan ? <ScheduleTable loan={selectedLoan} /> : <p className="muted">This loan is no longer in the projected list.</p>}
        <TxProgress state={payTx.state.phase !== "idle" ? payTx.state : defaultTx.state.phase !== "idle" ? defaultTx.state : liquidateTx.state} explorerUrl={config.explorerUrl} />
      </Dialog>
    </div>
  );
}

function LoanCard({
  loan,
  oracle,
  poolConfigured,
  oracleStale,
  busy,
  onPay,
  onMarkDefault,
  onLiquidate,
  connected,
}: {
  loan: Loan;
  oracle: OracleSnapshot | null;
  poolConfigured: boolean;
  oracleStale: boolean;
  busy: boolean;
  onPay: () => void;
  onMarkDefault: () => void;
  onLiquidate: () => void;
  connected: boolean;
}) {
  const config = useAppConfig();
  const closesAt = loan.paymentWindowClosesAt
    ? parseTime(loan.paymentWindowClosesAt)
    : loan.nextDueAt
      ? (parseTime(loan.nextDueAt) ?? 0) + loan.graceSeconds * 1000
      : null;
  const overdue =
    loan.status === "ACTIVE" &&
    (loan.paymentWindowClosed === true || (closesAt !== null && Date.now() >= closesAt));

  const ltv = useMemo(() => {
    if (!oracle || oracle.stale) return null;
    return loanToValuePercent({
      obligation: loan.outstandingObligation,
      loanDecimals: config.loanAsset.decimals,
      collateral: loan.collateral,
      collateralDecimals: config.collateralAsset.decimals,
      price: oracle.price,
      priceDecimals: oracle.decimals,
    });
  }, [loan.collateral, loan.outstandingObligation, oracle, config.loanAsset.decimals, config.collateralAsset.decimals]);

  return (
    <SpotlightCard
      as="article"
      className="loan-card" aria-labelledby={`loan-${loan.loanId}-title`}>
      <div className="loan-head">
        <div>
          <h2 className="loan-principal" id={`loan-${loan.loanId}-title`}>
            {formatToken(loan.principal, config.loanAsset.decimals, config.loanAsset.symbol)}
          </h2>
          <p className="loan-sub">
            Loan #{loan.loanId} · request #{loan.requestId} · {loan.installmentCount} monthly installments
          </p>
        </div>
        <StatusBadge status={loan.status} />
      </div>

      <ProgressMeter
        value={loan.paidCount}
        max={loan.installmentCount}
        label={`${loan.paidCount} of ${loan.installmentCount} installments paid`}
        caption={`${formatBps(loan.aprBps)} APR`}
      />

      <div className="loan-stats">
        <div>
          <p className="loan-stat-label">Paid so far</p>
          <p className="loan-stat-value">{formatToken(loan.paid, config.loanAsset.decimals, config.loanAsset.symbol)}</p>
        </div>
        <div>
          <p className="loan-stat-label">Total scheduled</p>
          <p className="loan-stat-value">{formatToken(loan.total, config.loanAsset.decimals, config.loanAsset.symbol)}</p>
        </div>
        <div>
          <p className="loan-stat-label">Outstanding principal</p>
          <p className="loan-stat-value">{formatToken(loan.outstandingPrincipal, config.loanAsset.decimals, config.loanAsset.symbol)}</p>
        </div>
        <div>
          <p className="loan-stat-label">Outstanding obligation</p>
          <p className="loan-stat-value">{formatToken(loan.outstandingObligation, config.loanAsset.decimals, config.loanAsset.symbol)}</p>
        </div>
        <div>
          <p className="loan-stat-label">Collateral</p>
          <p className="loan-stat-value">{formatToken(loan.collateral, config.collateralAsset.decimals, config.collateralAsset.symbol)}</p>
        </div>
        <div>
          <p className="loan-stat-label">Next due</p>
          <p className="loan-stat-value">{loan.nextDueAt ? formatDateTime(loan.nextDueAt) : "—"}</p>
        </div>
        {ltv !== null ? (
          <div>
            <p className="loan-stat-label">LTV context</p>
            <p className="loan-stat-value">{ltv.toFixed(1)}%</p>
          </div>
        ) : null}
        {loan.status === "LIQUIDATED" ? (
          <>
            <div>
              <p className="loan-stat-label">Recovery</p>
              <p className="loan-stat-value">{formatToken(loan.recovery ?? "0", config.loanAsset.decimals, config.loanAsset.symbol)}</p>
            </div>
            <div>
              <p className="loan-stat-label">Bad debt</p>
              <p className="loan-stat-value">{formatToken(loan.badDebt ?? "0", config.loanAsset.decimals, config.loanAsset.symbol)}</p>
            </div>
          </>
        ) : null}
      </div>

      <p className="loan-sub">
        Vault {shortAddress(loan.vault)}
        {loan.txHash ? <> · transaction {shortHash(loan.txHash)}</> : null}
      </p>

      <details className="loan-schedule">
        <summary>View schedule</summary>
        <ScheduleTable loan={loan} />
      </details>

      {loan.status === "ACTIVE" && !overdue ? (
        <div className="loan-actions">
          <Button variant="primary" size="sm" onClick={onPay} disabled={!connected || busy}>
            Pay installment
          </Button>
          <span className="hint">
            Paying {formatToken(loan.amountDue, config.loanAsset.decimals, config.loanAsset.symbol)} for installment{" "}
            {loan.nextInstallmentIndex ?? loan.paidCount + 1} of {loan.installmentCount}.
          </span>
        </div>
      ) : null}

      {overdue ? (
        <div className="overdue-panel">
          <h3>Payment window closed</h3>
          <p>
            The payment window closed at {closesAt ? formatDateTime(closesAt) : "the recorded deadline"}. The
            contract no longer accepts an installment. Anyone can mark this loan default and then
            liquidate the collateral.
          </p>
          <div className="cluster">
            <Button variant="secondary" size="sm" onClick={onMarkDefault} disabled={!connected || busy}>
              Mark loan default
            </Button>
            <span className="hint">This action is permissionless and only records the default.</span>
          </div>
        </div>
      ) : null}

      {loan.status === "DEFAULTED" ? (
        <div className="status-note">
          <p className="strong">Loan defaulted.</p>
          {poolConfigured ? (
            oracleStale ? (
              <p className="inline-warning">Liquidation is blocked until a fresh price is available.</p>
            ) : (
              <div className="cluster">
                <Button variant="secondary" size="sm" onClick={onLiquidate} disabled={!connected || busy}>
                  Liquidate collateral
                </Button>
                <span className="hint">Liquidation records recovery and bad debt on-chain.</span>
              </div>
            )
          ) : (
            <p className="muted">The liquidation backstop is not configured on this deployment.</p>
          )}
        </div>
      ) : null}

      {loan.status === "REPAID" ? (
        <p className="status-note">Fully repaid. Collateral was released on the final installment.</p>
      ) : null}
      {loan.status === "LIQUIDATED" ? (
        <p className="status-note">Liquidated. Recovery and bad debt are recorded; no further payment is accepted.</p>
      ) : null}
    </SpotlightCard>
  );
}

function ScheduleTable({ loan }: { loan: Loan }) {
  const config = useAppConfig();
  if (!loan.schedule || loan.schedule.length === 0) {
    return <p className="hint">Schedule not projected yet.</p>;
  }
  return (
    <div className="table-wrap">
      <table className="table">
        <caption className="sr-only">Installment schedule for loan {loan.loanId}</caption>
        <thead>
          <tr>
            <th scope="col">#</th>
            <th scope="col" className="num">Principal</th>
            <th scope="col" className="num">Interest</th>
            <th scope="col" className="num">Total</th>
            <th scope="col">Due</th>
            <th scope="col">Status</th>
          </tr>
        </thead>
        <tbody>
          {loan.schedule.map((installment) => {
            const paid = Boolean(installment.paidAt);
            return (
              <tr key={installment.index}>
                <th scope="row">{installment.index}</th>
                <td className="num">{formatToken(installment.principal, config.loanAsset.decimals, config.loanAsset.symbol)}</td>
                <td className="num">{formatToken(installment.interest, config.loanAsset.decimals, config.loanAsset.symbol)}</td>
                <td className="num">{formatToken(
                  (BigInt(installment.principal || "0") + BigInt(installment.interest || "0")).toString(),
                  config.loanAsset.decimals,
                  config.loanAsset.symbol,
                )}</td>
                <td className="nowrap" title={formatDateTime(installment.dueAt)}>{formatDate(installment.dueAt)}</td>
                <td className="nowrap">
                  {paid ? (
                    <span className="badge badge-success" title={formatDateTime(installment.paidAt)}>
                      Paid · {formatDate(installment.paidAt)}
                    </span>
                  ) : installment.index === loan.nextInstallmentIndex ? (
                    <span className="badge badge-accent">Next due</span>
                  ) : (
                    <span className="muted">Scheduled</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}