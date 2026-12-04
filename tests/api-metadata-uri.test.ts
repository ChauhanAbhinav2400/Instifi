import { test } from "node:test";
import assert from "node:assert/strict";
import { assertMetadataUriSafe } from "../apps/api/src/metadata-uri.ts";

const base = { network: "hedera-testnet", isTest: false };

test("a public deployment requires HTTPS metadata", () => {
  assert.doesNotThrow(() =>
    assertMetadataUriSafe("https://api.example.com/api/agents/onboard/x/registration.json", {
      ...base,
      apiBase: "https://api.example.com",
    }),
  );
});

test("a loopback deployment may publish loopback metadata on testnet", () => {
  // The local demo runs the API on 127.0.0.1 against chain 296. Without this the
  // documented start command cannot create a single invite.
  assert.doesNotThrow(() =>
    assertMetadataUriSafe("http://127.0.0.1:4100/api/agents/onboard/x/registration.json", {
      ...base,
      apiBase: "http://127.0.0.1:4100",
    }),
  );
});

test("a public deployment still rejects loopback metadata", () => {
  assert.throws(
    () =>
      assertMetadataUriSafe("http://127.0.0.1:4100/api/agents/onboard/x/registration.json", {
        ...base,
        apiBase: "https://api.example.com",
      }),
    /HTTPS unless it is a loopback host/,
  );
});

test("a test run may publish loopback metadata", () => {
  assert.doesNotThrow(() =>
    assertMetadataUriSafe("http://localhost:4000/api/agents/onboard/x/registration.json", {
      ...base,
      isTest: true,
      apiBase: "http://localhost:4000",
    }),
  );
});

test("non-http schemes and malformed values are rejected", () => {
  assert.throws(
    () =>
      assertMetadataUriSafe("ftp://api.example.com/doc", {
        ...base,
        apiBase: "https://api.example.com",
      }),
    /metadata_uri_invalid|HTTPS/,
  );
  assert.throws(
    () => assertMetadataUriSafe("not-a-url", { ...base, apiBase: "https://api.example.com" }),
    /not a valid absolute URL/,
  );
});