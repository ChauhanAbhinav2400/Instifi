import { useCallback, useRef, useState } from "react";
import { BaseError, type Abi, type Address, type Hex, type TransactionReceipt } from "viem";
import { TX_CONFIRMATIONS, TX_WAIT_TIMEOUT_MS, describeWaitFailure } from "./confirm.ts";
import { invalidate } from "../api/query.ts";
import { apiRequest } from "../api/client.ts";
import type { AppConfig } from "../api/types.ts";
import { useToast } from "../ui/Toast.tsx";
import { useWallet } from "../wallet/WalletProvider.tsx";
import {
  publicClientFromConfig,
  chainFromConfig,
  walletClientFromProvider,
  walletErrorCode,
  walletErrorMessage,
} from "../wallet/chain.ts";

export type TxStep =
  | {
      kind: "contract";
      label: string;
      address: Address;
      abi: Abi;
      functionName: string;
      args?: readonly unknown[];
      value?: bigint;
      gasBufferBps?: number;
    }
  | {
      kind: "send";
      label: string;
      to: Address;
      value: bigint;
      gasBufferBps?: number;
    };

export type TxPlan = {
  steps: TxStep[];
  refresh?: string[];
  successMessage: string;
  onConfirmed?: (
    outcome: { hashes: Hex[]; receipts: TransactionReceipt[] },
  ) => void | Promise<void>;
};

export type TxPhase = "idle" | "preflight" | "wallet" | "pending" | "confirmed" | "failed";

export type TxState = {
  phase: TxPhase;
  labels: string[];
  stepIndex: number;
  hash: Hex | null;
  hashes: Hex[];
  error: string | null;
  message: string | null;
};

const IDLE: TxState = {
  phase: "idle",
  labels: [],
  stepIndex: 0,
  hash: null,
  hashes: [],
  error: null,
  message: null,
};

export type TxContext = {
  config: AppConfig;
};

export function useTx({ config }: TxContext) {
  const wallet = useWallet();
  const toast = useToast();
  const [state, setState] = useState<TxState>(IDLE);
  const running = useRef(false);

  const reset = useCallback(() => setState(IDLE), []);

  const run = useCallback(
    async (plan: TxPlan): Promise<{ hashes: Hex[]; receipts: TransactionReceipt[] } | null> => {
      if (running.current) return null;
      if (!wallet.account) {
        const message = "Connect a wallet before sending a transaction.";
        setState({ ...IDLE, phase: "failed", error: message });
        toast.show({ tone: "error", message, persistent: true });
        return null;
      }
      if (wallet.chainId !== config.chainId) {
        const message = `Wrong network. Switch to ${config.networkLabel} (${config.chainId}) before signing.`;
        setState({ ...IDLE, phase: "failed", error: message });
        toast.show({ tone: "error", message, persistent: true });
        return null;
      }

      running.current = true;
      const labels = plan.steps.map((step) => step.label);
      setState({
        phase: "preflight",
        labels,
        stepIndex: 0,
        hash: null,
        hashes: [],
        error: null,
        message: null,
      });

      const publicClient = publicClientFromConfig(config);
      const walletClient = walletClientFromProvider(wallet.account, chainFromConfig(config));
      const hashes: Hex[] = [];
      const receipts: TransactionReceipt[] = [];

      /**
       * Wait for one receipt and follow a replacement. A wallet speed-up or an
       * external cancel replaces the hash, so watching only the original would
       * hang until the timeout. A cancel ends the step instead of waiting for
       * the cancellation transaction to look successful.
       */
      const confirm = async (hash: Hex): Promise<TransactionReceipt> => {
        const controller = new AbortController();
        let cancelled = false;
        try {
          return await publicClient.waitForTransactionReceipt({
            hash,
            confirmations: TX_CONFIRMATIONS,
            timeout: TX_WAIT_TIMEOUT_MS,
            // Hedera blocks land every ~2s; the default 4s poll makes a
            // confirmed transaction look stuck for an extra beat.
            pollingInterval: 1_000,
            signal: controller.signal,
            onReplaced: (replacement) => {
              if (replacement.reason === "cancelled") {
                cancelled = true;
                controller.abort();
                return;
              }
              setState((previous) => ({
                ...previous,
                hash: replacement.transaction.hash,
                message: "The wallet replaced the transaction; waiting for the replacement.",
              }));
            },
          });
        } catch (error) {
          if (cancelled) throw new Error("The transaction was cancelled in the wallet.");
          throw error;
        }
      };

      try {
        for (let index = 0; index < plan.steps.length; index += 1) {
          const step = plan.steps[index];
          setState((previous) => ({ ...previous, phase: "preflight", stepIndex: index, error: null }));

          if (step.kind === "contract") {
            const simulation = await publicClient.simulateContract({
              account: wallet.account,
              address: step.address,
              abi: step.abi,
              functionName: step.functionName,
              args: step.args ?? [],
              value: step.value,
            } as never);

            const estimate = await publicClient.estimateContractGas({
              account: wallet.account,
              address: step.address,
              abi: step.abi,
              functionName: step.functionName,
              args: step.args ?? [],
              value: step.value,
            } as never);

            setState((previous) => ({ ...previous, phase: "wallet", stepIndex: index }));
            const hash = await walletClient.writeContract({
              ...simulation.request,
              account: wallet.account,
              gas: (estimate * BigInt(step.gasBufferBps ?? 12_000)) / 10_000n,
            } as never);
            hashes.push(hash);
            setState((previous) => ({ ...previous, phase: "pending", hash }));

            const receipt = await confirm(hash);
            if (receipt.status !== "success") {
              throw new Error(`The transaction reverted on-chain (${hash}).`);
            }
            receipts.push(receipt);
          } else {
            const estimate = await publicClient.estimateGas({
              account: wallet.account,
              to: step.to,
              value: step.value,
            });
            setState((previous) => ({ ...previous, phase: "wallet", stepIndex: index }));
            const hash = await walletClient.sendTransaction({
              account: wallet.account,
              chain: chainFromConfig(config),
              to: step.to,
              value: step.value,
              gas: (estimate * BigInt(step.gasBufferBps ?? 13_000)) / 10_000n,
            });
            hashes.push(hash);
            setState((previous) => ({ ...previous, phase: "pending", hash }));
            const receipt = await confirm(hash);
            if (receipt.status !== "success") {
              throw new Error(`The transaction reverted on-chain (${hash}).`);
            }
            receipts.push(receipt);
          }
        }

        setState({
          phase: "confirmed",
          labels,
          stepIndex: labels.length,
          hash: hashes.length ? hashes[hashes.length - 1] : null,
          hashes,
          error: null,
          message: "Confirmed on-chain.",
        });
        // Converge the API's projection on exactly what these transactions
        // touched before refetching; otherwise the next GET still shows the
        // pre-transaction row until the 15 s sync cycle. Best effort: a slow or
        // failed sync only falls back to the background cycle.
        await Promise.allSettled(
          hashes.map((hash) =>
            apiRequest("/api/sync/tx", { method: "POST", body: { hash }, timeoutMs: 6_000 }),
          ),
        );
        // Dialogs may forget `refresh`; a confirmed write always moves at least
        // one of these projections, and the indexer pushes the authoritative
        // update a moment later.
        invalidate(
          plan.refresh?.length
            ? plan.refresh
            : [
                "/api/market",
                "/api/loans",
                "/api/balances",
                "/api/agents",
                "/api/vaults/summary",
                "/api/decisions",
                "/api/hcs",
              ],
          { cancelRefetch: false },
        );
        toast.show({ tone: "success", message: plan.successMessage });
        try {
          await plan.onConfirmed?.({ hashes, receipts });
        } catch (error) {
          const message =
            error instanceof Error
              ? error.message
              : "Confirmed on-chain, but refreshing the projection failed.";
          setState((previous) => ({ ...previous, error: message }));
          toast.show({ tone: "error", message, persistent: true });
        }
        return { hashes, receipts };
      } catch (error) {
        const wait = describeWaitFailure(error);
        if (wait.kind !== "unknown") {
          // The transaction is not failed; the node just has not produced the
          // receipt yet. Keep the hash visible instead of telling the user it
          // reverted.
          setState({
            phase: "pending",
            labels,
            stepIndex: Math.max(hashes.length - 1, 0),
            hash: hashes.length ? hashes[hashes.length - 1]! : null,
            hashes,
            error: null,
            message: wait.message,
          });
          toast.show({ tone: "info", message: wait.message });
          return null;
        }
        const code = walletErrorCode(error);
        const message =
          code === 4001
            ? "You rejected the wallet request. Nothing was sent."
            : error instanceof BaseError
              ? error.shortMessage
              : error instanceof Error
                ? error.message
                : walletErrorMessage(error);
        setState({
          phase: "failed",
          labels,
          stepIndex: Math.max(hashes.length, 0),
          hash: hashes.length ? hashes[hashes.length - 1] : null,
          hashes,
          error: message,
          message: null,
        });
        toast.show({ tone: "error", message, persistent: true });
        return null;
      } finally {
        running.current = false;
      }
    },
    [config, toast, wallet.account, wallet.chainId],
  );

  return { state, run, reset, busy: state.phase === "preflight" || state.phase === "wallet" || state.phase === "pending" };
}
