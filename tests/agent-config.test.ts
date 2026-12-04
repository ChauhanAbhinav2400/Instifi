import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { loadConfig, ConfigError, ensureKeySeparation } from "../apps/agent/src/config.ts";
import { Logger, redact } from "../apps/agent/src/log.ts";
import type { Address } from "../apps/agent/src/types.ts";

const KEY = ("0x" + "11".repeat(32)) as `0x${string}`;

test("config_fails_closed_without_api_or_key", () => {
  assert.throws(
    () => loadConfig({ env: { LENDER_AGENT_PRIVATE_KEY: KEY }, cwd: "/tmp" }),
    ConfigError,
  );
  assert.throws(
    () => loadConfig({ env: { INSTIFI_API_URL: "http://127.0.0.1:4000" }, cwd: "/tmp" }),
    ConfigError,
  );
});

test("config_rejects_plain_http_off_loopback", () => {
  assert.throws(
    () =>
      loadConfig({
        env: { INSTIFI_API_URL: "http://api.example", LENDER_AGENT_PRIVATE_KEY: KEY },
        cwd: "/tmp",
      }),
    ConfigError,
  );
});

test("config_rejects_two_key_sources", () => {
  assert.throws(
    () =>
      loadConfig({
        env: {
          INSTIFI_API_URL: "http://127.0.0.1:4000",
          LENDER_AGENT_PRIVATE_KEY: KEY,
          LENDER_AGENT_KEYSTORE: "/tmp/key",
        },
        cwd: "/tmp",
      }),
    ConfigError,
  );
});

test("keystore_requires_0600_and_regular_file", () => {
  const dir = mkdtempSync(join(tmpdir(), "instifi-agent-key-"));
  try {
    const path = join(dir, "runtime.key");
    writeFileSync(path, KEY, { mode: 0o644 });
    assert.throws(
      () =>
        loadConfig({
          env: {
            INSTIFI_API_URL: "http://127.0.0.1:4000",
            SIGNER_PROVIDER: "keystore",
            LENDER_AGENT_KEYSTORE: path,
          },
          cwd: dir,
        }),
      (error: unknown) => {
        assert.ok(error instanceof ConfigError);
        assert.match(error.message, /0600/);
        return true;
      },
    );
    chmodSync(path, 0o600);
    const config = loadConfig({
      env: {
        INSTIFI_API_URL: "http://127.0.0.1:4000",
        SIGNER_PROVIDER: "keystore",
        LENDER_AGENT_KEYSTORE: path,
      },
      cwd: dir,
    });
    assert.equal(config.signer.provider, "keystore");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("key_separation_rejects_shared_addresses", () => {
  const runtime = "0x0000000000000000000000000000000000000001" as Address;
  assert.throws(() => ensureKeySeparation({ runtime, operator: runtime }), ConfigError);
  assert.throws(() => ensureKeySeparation({ runtime, vault: runtime }), ConfigError);
  assert.doesNotThrow(() =>
    ensureKeySeparation({
      runtime,
      operator: "0x0000000000000000000000000000000000000002",
      vault: "0x0000000000000000000000000000000000000003",
    }),
  );
});

test("logger_and_redact_hide_secret_fields", () => {
  const lines: string[] = [];
  const logger = new Logger({ level: "debug", sink: (line) => lines.push(line) });
  logger.info("boot", {
    privateKey: KEY,
    mnemonic: "seed words",
    authorization: "Bearer abc",
    runtime: "0x0000000000000000000000000000000000000001",
  });
  assert.equal(lines.length, 1);
  const record = JSON.parse(lines[0]) as Record<string, unknown>;
  assert.equal(record.privateKey, "[REDACTED]");
  assert.equal(record.mnemonic, "[REDACTED]");
  assert.equal(record.authorization, "[REDACTED]");
  assert.equal(record.runtime, "0x0000000000000000000000000000000000000001");
  assert.equal((redact({ seed: "abc" }) as Record<string, unknown>).seed, "[REDACTED]");
});

function runtimeSources(): Record<string, string> {
  const dir = fileURLToPath(new URL("../apps/agent/src/", import.meta.url));
  return Object.fromEntries(
    readdirSync(dir)
      .filter((file) => file.endsWith(".ts"))
      .sort()
      .map((file) => [file, readFileSync(join(dir, file), "utf8")]),
  );
}

test("runtime_has_no_inbound_server_imports", () => {
  const forbidden = [
    /createServer\s*\(/,
    /\.listen\s*\(/,
    /express\s*\(/,
    /fastify\s*\(/,
    /Bun\.serve/,
    /new WebSocketServer/,
    /from\s+"node:http"/,
    /from\s+"node:net"/,
    /from\s+"ws"/,
  ];
  const sources = runtimeSources();
  assert.equal(sources["chain.ts"], undefined);
  assert.equal(sources["http.ts"], undefined);
  assert.equal(sources["abi.ts"], undefined);
  for (const [file, source] of Object.entries(sources)) {
    for (const pattern of forbidden) {
      assert.doesNotMatch(source, pattern, `${file} contains ${pattern}`);
    }
  }
});

test("every_runtime_module_is_reachable_from_the_cli_entry", () => {
  const sources = runtimeSources();
  const seen = new Set(["main.ts"]);
  const queue = ["main.ts"];
  while (queue.length > 0) {
    const source = sources[queue.pop() as string];
    for (const match of source.matchAll(/from\s+"\.\/([^"]+)"/g)) {
      const dependency = match[1];
      if (sources[dependency] && !seen.has(dependency)) {
        seen.add(dependency);
        queue.push(dependency);
      }
    }
  }
  assert.deepEqual(
    Object.keys(sources).filter((file) => !seen.has(file)),
    [],
    "orphan runtime modules",
  );
});