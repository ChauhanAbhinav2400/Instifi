import { useState } from "react";
import { Badge } from "../ui/Badge.tsx";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { CopyValue } from "../ui/CopyValue.tsx";
import { useWallet } from "../wallet/WalletProvider.tsx";
import { formatToken, shortAddress } from "../api/format.ts";
import type { AppConfig, Health } from "../api/types.ts";
import { useBalances } from "../api/balances.ts";

export function WalletDialog({
  open,
  onClose,
  config,
}: {
  open: boolean;
  onClose: () => void;
  config: AppConfig;
}) {
  const wallet = useWallet();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The shell already polls balances for the strip. Do not add a second
  // observer (and its chain fallback) while this dialog is closed.
  const balances = useBalances(open ? wallet.account : null, { poll: false });

  const handleConnect = async () => {
    setError(null);
    setBusy(true);
    try {
      await wallet.connect();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "The wallet request did not complete.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={wallet.account ? "Wallet" : "Connect a wallet"}
      description={
        wallet.account
          ? "This wallet signs every transaction. The app never stores a key."
          : "InstiFi reads chain state and asks your injected wallet to sign. Disconnecting only affects this browser session."
      }
      size="sm"
    >
      {!wallet.hasProvider ? (
        <div className="stack stack-3">
          <p className="strong">No browser wallet detected.</p>
          <p className="muted">
            Install a compatible EVM wallet (for example MetaMask or Rabby, or a wallet that
            supports Hedera JSON-RPC), then retry.
          </p>
        </div>
      ) : wallet.account ? (
        <div className="stack stack-4">
          <div className="cluster">
            <span className="muted">Address</span>
            <CopyValue value={wallet.account} display={shortAddress(wallet.account, 6)} label="Copy wallet address" />
          </div>
          <div className="cluster">
            <span className="muted">Chain</span>
            <Badge tone={wallet.status === "connected" ? "success" : "warning"}>
              {wallet.chainId === config.chainId ? config.networkLabel : `Chain ${wallet.chainId ?? "unknown"}`}
            </Badge>
          </div>
          <dl className="definition-list">
            <div className="definition-row">
              <dt>{config.loanAsset.symbol} balance</dt>
              <dd className="mono">
                {balances.data
                  ? formatToken(balances.data.loan, config.loanAsset.decimals, config.loanAsset.symbol)
                  : balances.loading
                    ? "Loading…"
                    : "Unavailable"}
              </dd>
            </div>
            <div className="definition-row">
              <dt>{config.collateralAsset.symbol} balance</dt>
              <dd className="mono">
                {balances.data
                  ? formatToken(balances.data.collateral, config.collateralAsset.decimals, config.collateralAsset.symbol)
                  : balances.loading
                    ? "Loading…"
                    : "Unavailable"}
              </dd>
            </div>
            <div className="definition-row">
              <dt>{config.nativeCurrency.symbol} balance</dt>
              <dd className="mono">
                {balances.data
                  ? formatToken(balances.data.native, 18, config.nativeCurrency.symbol)
                  : balances.loading
                    ? "Loading…"
                    : "Unavailable"}
              </dd>
            </div>
          </dl>
          <p className="muted">
            Association: {balances.data?.associated === true ? "Associated" : balances.data?.associated === false ? "Not associated" : "check unavailable"}
          </p>
          <p className="hint">
            {config.loanAsset.symbol} is a test USDC issued as a native Hedera token (HTS):
            it behaves like USDC but the testnet treasury can issue it freely.
            {" "}
            {config.collateralAsset.symbol} is a mock WETH used as collateral; a production
            deployment would use a bridged WETH such as LayerZero&apos;s.
          </p>
          <div className="cluster">
            {wallet.status === "wrong-network" ? (
              <Button
                variant="primary"
                onClick={() =>
                  void wallet.switchNetwork().catch((cause: unknown) =>
                    setError(cause instanceof Error ? cause.message : "The switch did not complete."),
                  )
                }
              >
                Switch to {config.networkLabel}
              </Button>
            ) : null}
            <Button
              variant="secondary"
              onClick={() => {
                setError(null);
                setBusy(true);
                void wallet
                  .reconnect()
                  .catch((cause: unknown) =>
                    setError(cause instanceof Error ? cause.message : "The wallet request did not complete."),
                  )
                  .finally(() => setBusy(false));
              }}
              disabled={busy}
            >
              Reconnect
            </Button>
            <Button variant="danger" onClick={() => void wallet.disconnect()} disabled={busy}>
              Disconnect
            </Button>
          </div>
          <p className="hint">
            Reconnect clears the cached wallet permission first, then asks for approval again.
            Disconnecting only affects this browser session; it does not revoke token approvals or
            on-chain roles.
          </p>
        </div>
      ) : (
        <div className="stack stack-4">
          <p className="muted">
            Connecting reads your account address and chain only. Nothing is signed until you
            start a transaction.
          </p>
          <Button variant="primary" onClick={() => void handleConnect()} loading={busy || wallet.status === "connecting"}>
            {wallet.status === "connecting" ? "Connecting…" : "Connect wallet"}
          </Button>
          {wallet.status === "wrong-network" ? (
            <Button onClick={() => void wallet.switchNetwork().catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "The switch did not complete."))}>
              Switch to {config.networkLabel}
            </Button>
          ) : null}
        </div>
      )}
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
      {wallet.lastError ? <p className="inline-warning">{wallet.lastError}</p> : null}
    </Dialog>
  );
}


export function HealthBanner({ health }: { health: Health }) {
  const [expanded, setExpanded] = useState(false);
  if (health.status === "ok") return null;
  const tone = health.status === "down" ? "danger" : "warning";
  return (
    <div className={`health-banner health-${tone}`} role="status">
      <div className="health-banner-head">
        <strong>
          {health.status === "down"
            ? "The platform is unavailable. Product actions are disabled."
            : "The platform is degraded. Some actions are limited."}
        </strong>
        <button type="button" className="link-button" onClick={() => setExpanded((value) => !value)} aria-expanded={expanded}>
          {expanded ? "Hide details" : "Show details"}
        </button>
      </div>
      {expanded ? (
        <ul className="health-reasons">
          {health.reasons.map((reason, index) => (
            <li key={`${reason.code}-${index}`}>
              <span className="mono">{reason.code}</span> — {reason.message}
            </li>
          ))}
        </ul>
      ) : (
        <p className="health-summary">{health.reasons.map((reason) => reason.message).join(" · ") || "No further detail."}</p>
      )}
    </div>
  );
}