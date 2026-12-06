import { TransactionReceiptNotFoundError, WaitForTransactionReceiptTimeoutError } from "viem";

/**
 * Transaction confirmation policy.
 *
 * One confirmation is enough on Hedera (finality is a few seconds); waiting for
 * more only adds latency to a demo. The timeout is shorter than viem's 180s
 * default so a stuck RPC surfaces as "still pending" while the user is still
 * looking at the dialog.
 */
export const TX_CONFIRMATIONS = 1;
export const TX_WAIT_TIMEOUT_MS = 120_000;

export type WaitFailure = {
  kind: "pending" | "missing" | "unknown";
  message: string;
};

/**
 * A receipt wait can end without telling us whether the transaction failed.
 * A timeout means the transaction may still be mined, so it must not be shown
 * as a revert; a not-found error means the node has not seen it yet.
 */
export function describeWaitFailure(error: unknown): WaitFailure {
  if (error instanceof WaitForTransactionReceiptTimeoutError) {
    return {
      kind: "pending",
      message:
        "The transaction is still pending on the network. It can still be mined; check the explorer before retrying.",
    };
  }
  if (error instanceof TransactionReceiptNotFoundError) {
    return {
      kind: "missing",
      message:
        "The node has not seen this transaction yet. It may still be propagating; check the explorer before retrying.",
    };
  }
  return {
    kind: "unknown",
    message: error instanceof Error ? error.message : "The transaction status could not be read.",
  };
}
