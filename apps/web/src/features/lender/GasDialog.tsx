import { useEffect, useState } from "react";
import type { AgentSummary } from "../../api/types.ts";
import { useAppConfig } from "../../app/ConfigProvider.tsx";
import { useWallet } from "../../wallet/WalletProvider.tsx";
import { useToast } from "../../ui/Toast.tsx";
import { formatToken, parseBaseUnits, shortAddress } from "../../api/format.ts";
import { publicClientFromConfig } from "../../wallet/chain.ts";
import { useTx } from "../../tx/useTx.ts";
import { Button } from "../../ui/Button.tsx";
import { Dialog } from "../../ui/Dialog.tsx";
import { TextField } from "../../ui/Field.tsx";
import { TxProgress } from "../../ui/TxProgress.tsx";
import { Alert } from "../../ui/Feedback.tsx";
import { agentName } from "../shared/agentPresentation.ts";

export function GasDialog({
  agent,
  open,
  onClose,
  nativeBalance,
}: {
  agent: AgentSummary;
  open: boolean;
  onClose: () => void;
  nativeBalance: string | null;
}) {
  const config = useAppConfig();
  const wallet = useWallet();
  const toast = useToast();
  const tx = useTx({ config });
  const [amount, setAmount] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [fee, setFee] = useState<{ estimate: bigint; buffered: bigint; fee: bigint; gasPrice: bigint } | null>(null);
  const [estimating, setEstimating] = useState(false);

  useEffect(() => {
    if (!open) {
      setAmount("");
      setError(null);
      setFee(null);
      tx.reset();
    }
    // Reset when the dialog closes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const value = parseBaseUnits(amount, 18);

  const estimate = async () => {
    setError(null);
    setFee(null);
    if (!wallet.account) {
      setError("Connect the operator wallet first.");
      return;
    }
    if (value === null || value <= 0n) {
      setError("Enter a positive native amount.");
      return;
    }
    if (nativeBalance !== null && value > BigInt(nativeBalance)) {
      setError(`The operator wallet does not have enough ${config.nativeCurrency.symbol} for this transfer and gas.`);
      return;
    }
    setEstimating(true);
    try {
      const publicClient = publicClientFromConfig(config);
      const raw = await publicClient.estimateGas({
        account: wallet.account,
        to: agent.runtime,
        value,
      });
      const buffered = (raw * 13_000n) / 10_000n;
      const gasPrice = await publicClient.getGasPrice();
      setFee({ estimate: raw, buffered, fee: buffered * gasPrice, gasPrice });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The transfer could not be estimated.");
    } finally {
      setEstimating(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    if (value === null || value <= 0n) {
      setFee(null);
      return;
    }
    const timer = window.setTimeout(() => {
      void estimate();
    }, 450);
    return () => window.clearTimeout(timer);
    // Re-estimate only when the amount changes; the dialog is short-lived.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [amount, open]);

  const send = async () => {
    if (value === null || value <= 0n) {
      setError("Enter a positive native amount.");
      return;
    }
    setError(null);
    if (!fee) {
      await estimate();
    }
    const outcome = await tx.run({
      steps: [
        {
          kind: "send",
          label: `Send ${config.nativeCurrency.symbol} to runtime`,
          to: agent.runtime,
          value,
          gasBufferBps: 13_000,
        },
      ],
      refresh: ["/api/balances"],
      successMessage: "Gas sent to the runtime.",
    });
    if (outcome) {
      toast.show({ tone: "info", message: "Vault accounting is unchanged; only native gas moved." });
      onClose();
    }
  };

  return (
    <Dialog
      open={open}
      onClose={() => {
        if (tx.busy) return;
        onClose();
      }}
      title="Send ETH to runtime"
      description={`This sends native gas only to the runtime of ${agentName(agent)}. It does not grant vault withdrawal rights.`}
      size="sm"
      dismissible={!tx.busy}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={tx.busy}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={() => void send()}
            disabled={value === null || value <= 0n || tx.busy}
            loading={tx.busy}
          >
            Confirm transfer
          </Button>
        </>
      }
    >
      <div className="stack stack-4">
        <TextField
          label={`Runtime gas (${config.nativeCurrency.symbol})`}
          value={amount}
          onChange={setAmount}
          inputMode="decimal"
          placeholder="0.1"
          hint={`Sent to ${shortAddress(agent.runtime, 6)}. The recipient is the registry runtime, never a typed address.`}
          error={null}
        />
        <Button variant="secondary" size="sm" onClick={() => void estimate()} loading={estimating}>
          Estimate gas with 30% buffer
        </Button>
        {fee ? (
          <div className="status-note">
            <dl className="definition-list">
              <div className="definition-row">
                <dt>Raw gas estimate</dt>
                <dd className="mono">{fee.estimate.toString()} gas</dd>
              </div>
              <div className="definition-row">
                <dt>Buffered limit (+30%)</dt>
                <dd className="mono">{fee.buffered.toString()} gas</dd>
              </div>
              <div className="definition-row">
                <dt>Gas price</dt>
                <dd className="mono">{fee.gasPrice.toString()} wei</dd>
              </div>
              <div className="definition-row">
                <dt>Maximum fee</dt>
                <dd className="mono">{formatToken(fee.fee, 18, config.nativeCurrency.symbol)}</dd>
              </div>
            </dl>
          </div>
        ) : null}
        <dl className="definition-list">
          <div className="definition-row">
            <dt>Runtime address</dt>
            <dd className="mono">{agent.runtime}</dd>
          </div>
          <div className="definition-row">
            <dt>Amount</dt>
            <dd className="mono">
              {amount ? `${amount} ${config.nativeCurrency.symbol}` : `0 ${config.nativeCurrency.symbol}`}
            </dd>
          </div>
          <div className="definition-row">
            <dt>Vault effect</dt>
            <dd>None. This is a native transfer for gas.</dd>
          </div>
        </dl>
        {error ? <Alert tone="danger" title="Transfer not sent">{error}</Alert> : null}
        <TxProgress state={tx.state} explorerUrl={config.explorerUrl} />
      </div>
    </Dialog>
  );
}