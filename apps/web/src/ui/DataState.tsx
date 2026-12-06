import type { ReactNode } from "react";
import { errorCopy, isApiError } from "../api/client.ts";

export type DataStateValue = "loading" | "empty" | "error" | "success";

export function DataState({
  state,
  children,
  loadingLabel = "Loading…",
  emptyTitle,
  emptyBody,
  emptyAction,
  error,
  onRetry,
  skeletonRows = 3,
}: {
  state: DataStateValue;
  children?: ReactNode;
  loadingLabel?: string;
  emptyTitle?: string;
  emptyBody?: ReactNode;
  emptyAction?: ReactNode;
  error?: unknown;
  onRetry?: () => void;
  skeletonRows?: number;
}) {
  if (state === "loading") {
    return (
      <div className="data-state" aria-busy="true">
        <p className="data-state-label">{loadingLabel}</p>
        <div className="skeleton-stack" aria-hidden="true">
          {Array.from({ length: skeletonRows }).map((_, index) => (
            <span className="skeleton skeleton-row" key={index} />
          ))}
        </div>
      </div>
    );
  }

  if (state === "empty") {
    return (
      <div className="data-state data-empty">
        <p className="data-empty-title">{emptyTitle ?? "Nothing here yet."}</p>
        {emptyBody ? <div className="data-empty-body">{emptyBody}</div> : null}
        {emptyAction ? <div className="data-empty-action">{emptyAction}</div> : null}
      </div>
    );
  }

  if (state === "error") {
    const limited = isApiError(error, "rate_limited");
    return (
      <div className="data-state data-error" role={limited ? "status" : "alert"}>
        <p className="data-error-title">
          {limited ? "Temporarily rate limited." : "This data could not be loaded."}
        </p>
        <p className="data-error-body">
          {limited
            ? "The console pauses requests for a moment and retries automatically."
            : errorCopy(error)}
        </p>
        {onRetry ? (
          <button type="button" className="btn btn-secondary btn-sm" onClick={onRetry}>
            Retry
          </button>
        ) : null}
      </div>
    );
  }

  return <>{children}</>;
}