import { useEffect, useMemo, useState } from "react";
import type { AgentSummary, Offer } from "../../api/types.ts";
import { useAppConfig } from "../../app/ConfigProvider.tsx";
import { useWallet } from "../../wallet/WalletProvider.tsx";
import { Link } from "../../router.tsx";
import { useApiQuery, invalidate } from "../../api/query.ts";
import { formatBps, formatDateTime, formatRelative, formatToken, parseBaseUnits, shortAddress } from "../../api/format.ts";
import { publicClientFromConfig } from "../../wallet/chain.ts";
import { useTx } from "../../tx/useTx.ts";
import { STATUS_ENUM, erc20Abi, marketplaceAbi, registryAbi, vaultAbi } from "../../tx/abis.ts";
import { agentName, identityCopy } from "../shared/agentPresentation.ts";
import { Badge, StatusBadge } from "../../ui/Badge.tsx";
import { Button } from "../../ui/Button.tsx";
import { TextField } from "../../ui/Field.tsx";
import { DataState } from "../../ui/DataState.tsx";
import { Alert } from "../../ui/Feedback.tsx";
import { TxProgress } from "../../ui/TxProgress.tsx";
import { GasDialog } from "./GasDialog.tsx";
import { Dialog } from "../../ui/Dialog.tsx";
import { POLL } from "../../api/intervals.ts";

export function AgentPanel({
  agent,
  onChanged,
  loanBalance,
  nativeBalance,
  primaryDeposit,
}: {
  agent: AgentSummary;
  onChanged: () => void;
  loanBalance: string | null;
  nativeBalance: string | null;
  primaryDeposit: boolean;
}) {
  const config = useAppConfig();
  const wallet = useWallet();
  const [amount, setAmount] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  const [retireOpen, setRetireOpen] = useState(false);
  const [gasOpen, setGasOpen] = useState(false);
  const capitalTx = useTx({ config });
  const statusTx = useTx({ config });
  const offerTx = useTx({ config });

  const offers = useApiQuery<{ offers: Offer[] }>(
    `/api/agents/${agent.agentId}/offers?status=RESERVED`,
    { interval: POLL.live },
  );

  useEffect(() => {
    setAmount("");
    setLocalError(null);
    setGasOpen(false);
  }, [wallet.account]);

  const accounting = agent.vaultAccounting;
  const available = safeBigInt(accounting?.availableLiquidity);
  const value = parseBaseUnits(amount, config.loanAsset.decimals);
  const overFree = value !== null && available !== null && value > available;
  const identity = identityCopy(agent.identity);
  const identityClass = !identity
    ? ""
    : identity.tone === "danger" ? "identity-danger" : identity.tone === "warning" ? "identity-warning" : identity.tone === "success" ? "identity-success" : "";

  const deposit = async () => {
    setLocalError(null);
    if (!wallet.account) {
      setLocalError("Connect the operator wallet.");
      return;
    }
    if (value === null || value <= 0n) {
      setLocalError("Enter a positive amount to deposit.");
      return;
    }
    if (loanBalance !== null && value > safeBigInt(loanBalance)!) {
      setLocalError(`The operator wallet does not hold that much ${config.loanAsset.symbol}.`);
      return;
    }
    try {
      const publicClient = publicClientFromConfig(config);
      const allowance = (await publicClient.readContract({
        address: config.contracts.LoanToken,
        abi: erc20Abi,
        functionName: "allowance",
        args: [wallet.account, agent.vault],
      })) as bigint;
      const totalSteps = allowance < value ? 2 : 1;
      const steps = [];
      if (allowance < value) {
        steps.push({
          kind: "contract" as const,
          label: `Step 1 of ${totalSteps}: Approve ${config.loanAsset.symbol}`,
          address: config.contracts.LoanToken,
          abi: erc20Abi,
          functionName: "approve",
          args: [agent.vault, value],
        });
      }
      steps.push({
        kind: "contract" as const,
        label: totalSteps === 2 ? "Step 2 of 2: Deposit iUSDC" : "Deposit iUSDC",
        address: agent.vault,
        abi: vaultAbi,
        functionName: "deposit",
        args: [value],
      });
      const outcome = await capitalTx.run({
        steps,
        refresh: ["/api/agents", "/api/vaults/summary", "/api/balances"],
        successMessage: "Deposit confirmed.",
        onConfirmed: onChanged,
      });
      if (outcome) {
        setAmount("");
        onChanged();
      }
    } catch {
      setLocalError("The deposit could not be prepared. Review the amount and allowance.");
    }
  };

  const withdraw = async () => {
    setLocalError(null);
    if (!wallet.account) {
      setLocalError("Connect the operator wallet.");
      return;
    }
    if (value === null || value <= 0n) {
      setLocalError("Enter a positive amount to withdraw.");
      return;
    }
    try {
      const publicClient = publicClientFromConfig(config);
      const live = (await publicClient.readContract({
        address: agent.vault,
        abi: vaultAbi,
        functionName: "availableLiquidity",
      })) as bigint;
      if (value > live) {
        setLocalError("Free liquidity changed. Review the available amount and retry.");
        onChanged();
        return;
      }
      const outcome = await capitalTx.run({
        steps: [
          {
            kind: "contract",
            label: "Withdraw free liquidity",
            address: agent.vault,
            abi: vaultAbi,
            functionName: "withdrawFreeLiquidity",
            args: [value],
          },
        ],
        refresh: ["/api/agents", "/api/vaults/summary", "/api/balances", "/api/loans", "/api/liquidation"],
        successMessage: "Withdrawal confirmed.",
        onConfirmed: onChanged,
      });
      if (outcome) {
        setAmount("");
        onChanged();
      }
    } catch {
      setLocalError("The withdrawal could not be prepared. Free liquidity may have changed.");
    }
  };

  const setStatus = async (next: "ACTIVE" | "PAUSED" | "RETIRED") => {
    setLocalError(null);
    const label =
      next === "PAUSED" ? "Pause agent" : next === "RETIRED" ? "Retire agent" : "Activate agent";
    const success =
      next === "PAUSED"
        ? "Agent paused."
        : next === "RETIRED"
          ? "Agent retired. It can no longer submit offers."
          : "Agent activated.";
    // setStatus only accepts ACTIVE and PAUSED; retiring has its own entry
    // point. Sending RETIRED through setStatus reverts with InvalidStatus(3).
    const outcome = await statusTx.run({
      steps: [
        next === "RETIRED"
          ? {
              kind: "contract",
              label,
              address: config.contracts.LenderAgentRegistry,
              abi: registryAbi,
              functionName: "retireAgent",
              args: [BigInt(agent.agentId)],
            }
          : {
              kind: "contract",
              label,
              address: config.contracts.LenderAgentRegistry,
              abi: registryAbi,
              functionName: "setStatus",
              args: [BigInt(agent.agentId), STATUS_ENUM[next]],
            },
      ],
      refresh: ["/api/agents", "/api/vaults/summary"],
      successMessage: success,
      onConfirmed: onChanged,
    });
    if (outcome) {
      setRetireOpen(false);
      onChanged();
    }
  };

  const cancelOffer = async (offer: Offer) => {
    setLocalError(null);
    const outcome = await offerTx.run({
      steps: [
        {
          kind: "contract",
          label: `Cancel offer ${offer.offerId}`,
          address: config.contracts.CreditMarketplace,
          abi: marketplaceAbi,
          functionName: "cancelOffer",
          args: [BigInt(offer.offerId)],
        },
      ],
      refresh: ["/api/agents", "/api/market", "/api/vaults/summary"],
      successMessage: "Offer cancelled and reservation released.",
      onConfirmed: () => {
        offers.refetch();
        invalidate(["/api/agents"]);
        onChanged();
      },
    });
    if (outcome) offers.refetch();
  };

  const offerList = offers.data?.offers ?? [];
  const sortedOffers = useMemo(
    () =>
      [...offerList].sort((a, b) => {
        const left = typeof a.expiresAt === "number" ? a.expiresAt : Date.parse(String(a.expiresAt)) || 0;
        const right = typeof b.expiresAt === "number" ? b.expiresAt : Date.parse(String(b.expiresAt)) || 0;
        return left - right;
      }),
    [offerList],
  );

  const depositVariant = primaryDeposit ? "primary" : "secondary";
  const activateVariant = primaryDeposit ? "secondary" : "primary";

  return (
    <section className="panel" aria-labelledby={`agent-${agent.agentId}-heading`}>
      <div className="panel-header">
        <div className="panel-heading">
          <h2 className="agent-panel-title" id={`agent-${agent.agentId}-heading`}>
            {agentName(agent)}
          </h2>
          <p className="agent-panel-meta">
            Agent #{agent.agentId} · <StatusBadge status={agent.status} /> ·{" "}
            <span className="mono">{formatToken(accounting?.availableLiquidity ?? "0", config.loanAsset.decimals, config.loanAsset.symbol)}</span> free
          </p>
          <p className="agent-panel-meta">
            Operator <span className="mono">{shortAddress(agent.operator, 6)}</span> · runtime{" "}
            <span className="mono">{shortAddress(agent.runtime, 6)}</span> · vault{" "}
            <span className="mono">{shortAddress(agent.vault, 6)}</span>
          </p>
        </div>
        <div className="panel-actions">
          {agent.status === "ACTIVE" ? (
            <Button variant="secondary" size="sm" onClick={() => void setStatus("PAUSED")} loading={statusTx.busy}>
              Pause
            </Button>
          ) : null}
          {agent.status === "PAUSED" ? (
            <Button variant={activateVariant} size="sm" onClick={() => void setStatus("ACTIVE")} loading={statusTx.busy}>
              Activate
            </Button>
          ) : null}
          {agent.status !== "RETIRED" ? (
            <Button variant="danger" size="sm" onClick={() => setRetireOpen(true)} disabled={statusTx.busy}>
              Retire
            </Button>
          ) : null}
        </div>
      </div>

      <Dialog
        open={retireOpen}
        onClose={() => setRetireOpen(false)}
        title={`Retire ${agentName(agent)}?`}
        description="Retiring is an on-chain status change. The runtime can no longer submit offers, but vault funds stay in the vault until you withdraw them."
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setRetireOpen(false)} disabled={statusTx.busy}>
              Cancel
            </Button>
            <Button variant="danger" onClick={() => void setStatus("RETIRED")} loading={statusTx.busy}>
              Retire agent
            </Button>
          </>
        }
      >
        <p className="muted">
          Agent #{agent.agentId} · runtime {shortAddress(agent.runtime, 6)} · vault{" "}
          {shortAddress(agent.vault, 6)}
        </p>
        <p className="hint">This cannot be undone from the console.</p>
      </Dialog>

      <div className="panel-body stack stack-4">
        {identity ? (
          <p className={`identity-note ${identityClass}`}>
            <Badge tone={identity.tone}>{identity.label}</Badge> {identity.body}
          </p>
        ) : null}

        <div>
          <h3 className="panel-title">Vault accounting</h3>
          <p className="hint">
            Only the operator wallet can withdraw. Outstanding loans are receivables, not free
            liquidity.
          </p>
        </div>
        <div className="vault-grid">
          <VaultStat label="Free iUSDC" value={accounting?.availableLiquidity ?? "0"} />
          <VaultStat label="Reserved iUSDC" value={accounting?.totalReserved ?? "0"} />
          <VaultStat label="Outstanding principal" value={accounting?.outstandingPrincipal ?? "0"} />
          <VaultStat label="Repaid principal" value={accounting?.principalRepaid ?? "0"} />
          <VaultStat label="Interest received" value={accounting?.interestReceived ?? "0"} />
          <VaultStat label="Bad debt" value={accounting?.badDebt ?? "0"} />
        </div>

        <div className="capital-form">
          <TextField
            label={`Amount (${config.loanAsset.symbol})`}
            value={amount}
            onChange={(next) => {
              setAmount(next);
              setLocalError(null);
            }}
            inputMode="decimal"
            placeholder="250"
            error={overFree ? "Amount exceeds free liquidity." : null}
            hint={
              loanBalance !== null
                ? `Wallet ${formatToken(loanBalance, config.loanAsset.decimals, config.loanAsset.symbol)} · free ${formatToken(accounting?.availableLiquidity ?? "0", config.loanAsset.decimals, config.loanAsset.symbol)}`
                : `Free ${formatToken(accounting?.availableLiquidity ?? "0", config.loanAsset.decimals, config.loanAsset.symbol)}`
            }
          />
          <Button variant={depositVariant} onClick={() => void deposit()} loading={capitalTx.busy}>
            Deposit iUSDC
          </Button>
          <Button variant="secondary" onClick={() => void withdraw()} loading={capitalTx.busy} disabled={overFree}>
            Withdraw free liquidity
          </Button>
          <Button variant="secondary" onClick={() => setGasOpen(true)} disabled={capitalTx.busy}>
            Send ETH to runtime
          </Button>
        </div>

        {localError ? <Alert tone="danger" title="Action not started">{localError}</Alert> : null}
        {capitalTx.state.phase !== "idle" ? (
          <TxProgress state={capitalTx.state} explorerUrl={config.explorerUrl} />
        ) : null}

        <div className="cluster-between">
          <h3 className="panel-title">Active offers</h3>
          <span className="muted">{sortedOffers.length} reserved</span>
        </div>
        <DataState
          state={
            offers.loading && !offers.data
              ? "loading"
              : offers.error && !offers.data
                ? "error"
                : sortedOffers.length === 0
                  ? "empty"
                  : "success"
          }
          error={offers.error}
          onRetry={offers.refetch}
          emptyTitle="No reserved offers."
          emptyBody="None of this agent's offers is holding capital right now."
        >
          <div className="table-wrap">
            <table className="table">
              <caption>Active offers from this agent's runtime.</caption>
              <thead>
                <tr>
                  <th scope="col">Offer</th>
                  <th scope="col">Request</th>
                  <th scope="col" className="num">APR</th>
                  <th scope="col" className="num">Reserved</th>
                  <th scope="col">Expires</th>
                  <th scope="col">Status</th>
                  <th scope="col">Action</th>
                </tr>
              </thead>
              <tbody>
                {sortedOffers.map((offer) => (
                  <tr key={offer.offerId}>
                    <th scope="row">#{offer.offerId}</th>
                    <td>
                      <Link to={`/marketplace/${offer.requestId}`}>#{offer.requestId}</Link>
                    </td>
                    <td className="num">{formatBps(offer.aprBps)}</td>
                    <td className="num">{formatToken(offer.reservedAmount, config.loanAsset.decimals, config.loanAsset.symbol)}</td>
                    <td>{formatRelative(offer.expiresAt)}</td>
                    <td>
                      <StatusBadge status={offer.status} />
                      {offer.cleanupPending ? <p className="hint">Reservation cleanup pending</p> : null}
                    </td>
                    <td>
                      {offer.status !== "RESERVED" ? (
                        <span className="muted">—</span>
                      ) : offer.cleanupPending ? (
                        <Link to={`/marketplace/${offer.requestId}`}>Open request</Link>
                      ) : (
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => void cancelOffer(offer)}
                          loading={offerTx.busy}
                          aria-label={`Cancel offer ${offer.offerId}`}
                        >
                          Cancel offer
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </DataState>

        {offerTx.state.phase !== "idle" ? (
          <TxProgress state={offerTx.state} explorerUrl={config.explorerUrl} />
        ) : null}

        <p className="hint">
          Registered {formatDateTime(agent.registeredAt)} · runtime account{" "}
          <span className="mono">{agent.runtime}</span>
        </p>
      </div>

      <GasDialog
        agent={agent}
        open={gasOpen}
        onClose={() => setGasOpen(false)}
        nativeBalance={nativeBalance}
      />
    </section>
  );
}

function VaultStat({ label, value }: { label: string; value: string }) {
  const config = useAppConfig();
  return (
    <div className="vault-stat">
      <p className="vault-stat-label">{label}</p>
      <p className="vault-stat-value">{formatToken(value, config.loanAsset.decimals, config.loanAsset.symbol)}</p>
    </div>
  );
}

function safeBigInt(value: string | null | undefined): bigint | null {
  if (!value) return null;
  try {
    return BigInt(value);
  } catch {
    return null;
  }
}