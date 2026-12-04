import { test } from "node:test";
import assert from "node:assert/strict";
import { TransactionReceiptNotFoundError, WaitForTransactionReceiptTimeoutError } from "viem";
import { describeWaitFailure } from "../apps/web/src/tx/confirm.ts";

const hash = `0x${"11".repeat(32)}` as const;

test("a receipt timeout is pending, not failed", () => {
  const failure = describeWaitFailure(new WaitForTransactionReceiptTimeoutError({ hash }));
  assert.equal(failure.kind, "pending");
  assert.match(failure.message, /still pending/i);
});

test("a receipt the node has not seen is missing, not failed", () => {
  const failure = describeWaitFailure(new TransactionReceiptNotFoundError({ hash }));
  assert.equal(failure.kind, "missing");
  assert.match(failure.message, /has not seen/i);
});

test("anything else keeps its own message", () => {
  const failure = describeWaitFailure(new Error("rpc exploded"));
  assert.equal(failure.kind, "unknown");
  assert.equal(failure.message, "rpc exploded");
});
