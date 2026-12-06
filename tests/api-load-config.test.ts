import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "../apps/api/src/config.ts";

function manifestFile(extra: Record<string, unknown> = {}): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "instifi-config-"));
  const file = path.join(dir, "local.json");
  fs.writeFileSync(
    file,
    JSON.stringify({ network: "anvil-test", chainId: 31337, rpcUrl: "http://127.0.0.1:8545", contracts: {}, ...extra }),
  );
  return file;
}

test("loan schedule falls back to the manifest before the 30-day default", () => {
  const file = manifestFile({ schedule: { intervalSeconds: 300, graceSeconds: 60 } });
  const fromManifest = loadConfig({ env: { DEPLOYMENT_MANIFEST: file } });
  assert.equal(fromManifest.schedule.intervalSeconds, 300);
  assert.equal(fromManifest.schedule.graceSeconds, 60);

  const fromEnv = loadConfig({
    env: { DEPLOYMENT_MANIFEST: file, LOAN_INTERVAL_SECONDS: "120", LOAN_GRACE_SECONDS: "" },
  });
  assert.equal(fromEnv.schedule.intervalSeconds, 120);
  assert.equal(fromEnv.schedule.graceSeconds, 60, "a blank env value keeps the manifest value");

  const legacy = loadConfig({ env: { DEPLOYMENT_MANIFEST: manifestFile() } });
  assert.equal(legacy.schedule.intervalSeconds, 2_592_000);
  assert.equal(legacy.schedule.graceSeconds, 259_200);
});

test("default web origin and CORS match the Vite dev port 5200", () => {
  const config = loadConfig({ env: { DEPLOYMENT_MANIFEST: manifestFile() } });
  assert.equal(config.publicOrigin, "http://127.0.0.1:5200");
  assert.ok(config.corsOrigins.includes("http://127.0.0.1:5200"));
  assert.equal(config.apiBase, "http://127.0.0.1:4000");
});
