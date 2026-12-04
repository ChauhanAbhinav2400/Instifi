import { createContext, useContext, type ReactNode } from "react";
import { useApiQuery } from "../api/query.ts";
import { isApiError } from "../api/client.ts";
import type { AppConfig } from "../api/types.ts";
import { Button } from "../ui/Button.tsx";

const ConfigContext = createContext<AppConfig | null>(null);

export function useAppConfig(): AppConfig {
  const config = useContext(ConfigContext);
  if (!config) throw new Error("useAppConfig must be used inside ConfigProvider");
  return config;
}

function validateConfig(config: AppConfig): string | null {
  if (config.schemaVersion !== "instifi.api") return "Unsupported deployment schema.";
  if (!Number.isInteger(config.chainId) || config.chainId <= 0) return "The chain ID is missing.";
  if (config.chainId !== 296 && config.chainId !== 31337) {
    return `Chain ${config.chainId} is not a supported InstiFi network.`;
  }
  const required: Array<keyof AppConfig["contracts"]> = [
    "CreditMarketplace",
    "InstallmentLoan",
    "LenderAgentRegistry",
    "CollateralEscrow",
    "LoanToken",
    "CollateralToken",
  ];
  for (const name of required) {
    const value = config.contracts[name];
    if (typeof value !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(value)) {
      return `The ${name} contract address is missing.`;
    }
  }
  if (config.loanAsset?.decimals !== 6) return "The loan asset decimals do not match the manifest.";
  if (config.collateralAsset?.decimals !== 18) return "The collateral asset decimals do not match the manifest.";
  return null;
}

export function ConfigProvider({ children }: { children: ReactNode }) {
  const query = useApiQuery<AppConfig>("/api/config");

  if (query.loading) {
    return (
      <div className="boot-screen" aria-busy="true">
        <div className="boot-card">
          <p className="brand-mark">InstiFi</p>
          <h1>Loading the InstiFi deployment.</h1>
          <div className="skeleton-stack" aria-hidden="true">
            <span className="skeleton skeleton-title" />
            <span className="skeleton skeleton-row" />
            <span className="skeleton skeleton-row" />
            <span className="skeleton skeleton-row" />
          </div>
          <p className="muted">Reading the manifest, chain, and contract addresses.</p>
        </div>
      </div>
    );
  }

  // A background refresh failure must not tear down an already-loaded shell:
  // unmounting would abort every in-flight query and force a full refetch when
  // the operator retries. Only a boot with no config is fatal.
  if (!query.data) {
    const limited = isApiError(query.error, "rate_limited");
    return (
      <div className="boot-screen">
        <div className="boot-card" role={limited ? "status" : "alert"}>
          <p className="brand-mark">InstiFi</p>
          <h1>{limited ? "Rate limited for a moment." : "The platform API is unreachable."}</h1>
          <p className="muted">
            {limited
              ? "The console is pausing requests briefly and retries automatically. No funds or transactions are affected."
              : "The platform API is unreachable, so the InstiFi deployment could not be loaded. Check your connection and retry."}
          </p>
          <p className="inline-error">
            {query.error instanceof Error ? query.error.message : "No config response was returned."}
          </p>
          {query.error ? (
            <details className="request-reference">
              <summary>Request reference</summary>
              <p className="mono">{requestIdOf(query.error)}</p>
            </details>
          ) : null}
          <Button variant="primary" onClick={query.refetch}>
            Retry
          </Button>
        </div>
      </div>
    );
  }

  const invalid = validateConfig(query.data);
  if (invalid) {
    return (
      <div className="boot-screen">
        <div className="boot-card" role="alert">
          <p className="brand-mark">InstiFi</p>
          <h1>The deployment manifest is invalid.</h1>
          <p className="muted">Product actions are disabled.</p>
          <p className="inline-error">{invalid}</p>
          <Button variant="secondary" onClick={query.refetch}>
            Retry
          </Button>
        </div>
      </div>
    );
  }

  return <ConfigContext.Provider value={query.data}>{children}</ConfigContext.Provider>;
}

function requestIdOf(error: unknown): string {
  if (typeof error === "object" && error !== null && "requestId" in error) {
    const value = (error as { requestId?: unknown }).requestId;
    if (typeof value === "string" && value) return value;
  }
  return "Not provided";
}