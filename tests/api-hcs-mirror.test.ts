import { test } from "node:test";
import assert from "node:assert/strict";
import { describeMirrorFailure } from "../apps/api/src/hcs/hedera.ts";

const url = "https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.1/messages";

test("a mirror timeout names the host and the budget", () => {
  const error = Object.assign(new Error("The operation was aborted due to timeout"), {
    name: "TimeoutError",
  });
  const message = describeMirrorFailure(url, error, 15_000);
  assert.equal(message, "mirror_unreachable: testnet.mirrornode.hedera.com timed out after 15000ms");
});

test("other mirror failures keep their detail", () => {
  const message = describeMirrorFailure(url, new Error("getaddrinfo ENOTFOUND"), 15_000);
  assert.match(message, /^mirror_unreachable: testnet\.mirrornode\.hedera\.com getaddrinfo ENOTFOUND$/);
});
