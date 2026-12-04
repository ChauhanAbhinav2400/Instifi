import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { privateKeyToAccount } from "viem/accounts";
import { scaffoldRuntime } from "../apps/agent/src/scaffold.ts";
import { loadConfig } from "../apps/agent/src/config.ts";

const root = () => mkdtempSync(join(tmpdir(), "instifi-scaffold-"));

test("init creates a private workspace with a 0600 runtime key", () => {
  const cwd = root();
  try {
    const scaffold = scaffoldRuntime({ cwd });
    assert.equal(scaffold.createdKey, true);
    assert.equal(scaffold.dir, join(cwd, ".instifi"));
    assert.equal(statSync(scaffold.dir).mode & 0o777, 0o700);
    assert.equal(statSync(scaffold.keyPath).mode & 0o777, 0o600);
    assert.equal(statSync(scaffold.stateDir).isDirectory(), true);

    const key = readFileSync(scaffold.keyPath, "utf8").trim() as `0x${string}`;
    assert.match(key, /^0x[0-9a-f]{64}$/);
    assert.equal(privateKeyToAccount(key).address, scaffold.address);

    // The directory ignores itself so a runtime key cannot be committed.
    assert.equal(readFileSync(join(scaffold.dir, ".gitignore"), "utf8").trim(), "*");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("init keeps an existing key and never replaces it", () => {
  const cwd = root();
  try {
    const first = scaffoldRuntime({ cwd });
    const again = scaffoldRuntime({ cwd });
    assert.equal(again.createdKey, false);
    assert.equal(again.address, first.address);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("the agent defaults to the workspace paths and the scaffold key", () => {
  const cwd = root();
  try {
    const scaffold = scaffoldRuntime({ cwd });
    const config = loadConfig({
      cwd,
      env: { INSTIFI_API_URL: "http://127.0.0.1:4100" } as NodeJS.ProcessEnv,
    });
    assert.equal(config.stateDir, scaffold.stateDir);
    assert.equal(config.policyPath, scaffold.policyPath);
    assert.equal(config.runtimeConfigPath, scaffold.runtimeConfigPath);
    assert.equal(config.signer.provider, "keystore");
    assert.equal((config.signer as { path: string }).path, scaffold.keyPath);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("a world-readable runtime key is refused by the agent", () => {
  const cwd = root();
  try {
    const scaffold = scaffoldRuntime({ cwd });
    chmodSync(scaffold.keyPath, 0o644);
    assert.throws(
      () =>
        loadConfig({
          cwd,
          env: { INSTIFI_API_URL: "http://127.0.0.1:4100" } as NodeJS.ProcessEnv,
        }),
      /0600/,
    );
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("the setup prompt points the runtime at the workspace", async () => {
  const { buildSetupPrompt, buildAgentPrompt, STARTER_POLICY } = await import(
    "../apps/web/src/features/onboarding/prompts.ts"
  );
  const { testConfig } = await import("./api-support.ts");
  const config = testConfig() as unknown as Parameters<typeof buildSetupPrompt>[0];
  const setup = buildSetupPrompt(config, "http://127.0.0.1:4100");
  for (const needle of [
    "reference CLI",
    ".instifi/runtime.key",
    ".instifi/policy.json",
    ".instifi/state/",
    "does not run inside the platform repo",
  ]) {
    assert.ok(setup.includes(needle), `setup prompt is missing ${needle}`);
  }
  // The runtime is a public agent: the prompt must not require our repo or pnpm.
  assert.ok(
    !/Create the runtime workspace with \`pnpm agent init\`/.test(setup),
    "the prompt must not make the reference CLI mandatory",
  );

  const agent = buildAgentPrompt(
    {
      inviteId: "abc",
      operator: "0x0000000000000000000000000000000000000001",
      runtime: "0x0000000000000000000000000000000000000002",
      metadataURI: "http://127.0.0.1:4100/x",
      metadataHash: `0x${"11".repeat(32)}`,
      policyHash: `0x${"22".repeat(32)}`,
    } as never,
    config,
    "http://127.0.0.1:4100",
  );
  assert.ok(agent.includes(".instifi/runtime.key"));
  assert.ok(JSON.stringify(STARTER_POLICY).includes("instifi.lender.policy.v1"));
});