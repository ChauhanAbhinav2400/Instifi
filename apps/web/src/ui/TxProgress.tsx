import type { TxState } from "../tx/useTx.ts";
import { explorerTxUrl, shortHash } from "../api/format.ts";

const PHASE_COPY: Record<TxState["phase"], string> = {
  idle: "No transaction started.",
  preflight: "Checking balances and simulating the transaction.",
  wallet: "Waiting for the wallet approval.",
  pending: "Waiting for confirmation.",
  confirmed: "Confirmed on-chain.",
  failed: "The transaction did not complete.",
};

export function TxProgress({
  state,
  explorerUrl,
}: {
  state: TxState;
  explorerUrl?: string;
}) {
  if (state.phase === "idle") return null;
  const stepCount = state.labels.length;
  const stepNumber = Math.min(state.stepIndex + 1, Math.max(stepCount, 1));
  const progressLabel =
    stepCount > 0 && state.phase !== "confirmed" && state.phase !== "failed"
      ? `Step ${Math.min(state.stepIndex + 1, stepCount)} of ${stepCount}`
      : stepCount > 1 && state.phase === "confirmed"
        ? `${stepCount} of ${stepCount} steps confirmed`
        : null;

  return (
    <div
      className={`tx-progress tx-${state.phase}`}
      role={state.phase === "failed" ? "alert" : "status"}
      aria-live="polite"
    >
      <div className="tx-progress-head">
        <strong>{progressLabel ?? "Transaction"}</strong>
        <span>{PHASE_COPY[state.phase]}</span>
      </div>
      {state.labels.length > 0 ? (
        <ol className="tx-steps">
          {state.labels.map((label, index) => {
            const done =
              state.phase === "confirmed" ||
              index < state.stepIndex ||
              (index === state.stepIndex && state.phase === "pending") ||
              false;
            const active =
              index === state.stepIndex && (state.phase === "wallet" || state.phase === "preflight");
            return (
              <li key={label + index} className={done ? "tx-step-done" : active ? "tx-step-active" : ""}>
                <span className="tx-step-index">{index + 1}</span>
                <span>{label}</span>
                {done ? <span className="tx-step-state">Done</span> : null}
                {active ? <span className="tx-step-state">Current</span> : null}
              </li>
            );
          })}
        </ol>
      ) : null}
      {state.hash ? (
        <p className="tx-hash">
          Transaction{" "}
          {explorerTxUrl(explorerUrl, state.hash) ? (
            <a href={explorerTxUrl(explorerUrl, state.hash) ?? "#"} target="_blank" rel="noreferrer">
              <span className="mono">{shortHash(state.hash)}</span>
            </a>
          ) : (
            <span className="mono">{shortHash(state.hash)}</span>
          )}
          {stepNumber > 0 && stepCount > 0 ? <span className="muted"> · step {stepNumber}</span> : null}
        </p>
      ) : null}
      {state.error ? (
        <p className="tx-error" role="alert">
          {state.error}
        </p>
      ) : null}
      {state.phase === "confirmed" ? (
        <p className="tx-confirmed-copy">
          Confirmed on-chain. If the projection lags, it refreshes within a few seconds.
        </p>
      ) : null}
    </div>
  );
}