import { spawn, spawnSync, type SpawnOptions } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { foundryCommand } from "../../scripts/lib/foundry.ts";
import {
  ANVIL_INDEX,
  ANVIL_MNEMONIC,
  MODE,
  PORTS,
  REPO_ROOT,
  RUN_DIR,
  readState,
  writeState,
  type StackState,
} from "./env.ts";
import { stopStack } from "./teardown.ts";

/**
 * Playwright globalSetup. In anvil mode it starts a throwaway stack that never
 * touches the developer's ports, database or deployments/local.json:
 *
 *   anvil (E2E_ANVIL_PORT, default 8546)      Docker fallback when not installed
 *   Postgres 16 (E2E_PG_PORT, default 5435)   container instifi-e2e-pg-<pid>
 *   compile + deploy --fresh                  into tests/e2e/.run/deployments
 *   migrate, API (4300), Vite (5300)
 *   a reference runtime workspace             tests/e2e/.run/runtime
 *
 * Everything started is recorded in tests/e2e/.run/stack.json so the teardown
 * stops only what this run started. In key mode nothing is started.
 */

const TSX = path.join(REPO_ROOT, "node_modules/.bin/tsx");
const VITE = path.join(REPO_ROOT, "node_modules/.bin/vite");
const LOG_DIR = path.join(RUN_DIR, "logs");
const DEPLOY_DIR = path.join(RUN_DIR, "deployments");
const RUNTIME_DIR = path.join(RUN_DIR, "runtime", ".instifi");
const DEPLOYER_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const PG_PASSWORD = "instifi_e2e";

function log(message: string): void {
  process.stdout.write(`[e2e stack] ${message}\n`);
}

function run(command: string, args: string[], env: NodeJS.ProcessEnv, label: string): void {
  const logFile = path.join(LOG_DIR, `${label}.log`);
  const out = fs.openSync(logFile, "a");
  const result = spawnSync(command, args, { cwd: REPO_ROOT, env, stdio: ["ignore", out, out] });
  fs.closeSync(out);
  if (result.status !== 0) {
    const tail = fs.readFileSync(logFile, "utf8").split("\n").slice(-30).join("\n");
    throw new Error(`${label} failed (exit ${result.status ?? result.error?.message}):\n${tail}`);
  }
}

function startDetached(
  state: StackState,
  name: string,
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
): void {
  const out = fs.openSync(path.join(LOG_DIR, `${name}.log`), "a");
  const options: SpawnOptions = { cwd: REPO_ROOT, env, stdio: ["ignore", out, out], detached: true };
  const child = spawn(command, args, options);
  fs.closeSync(out);
  if (!child.pid) throw new Error(`${name} did not start`);
  child.unref();
  state.pids.push({ name, pid: child.pid });
  writeState(state);
}

function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.once("listening", () => server.close(() => resolve(true)));
    server.listen(port, "127.0.0.1");
  });
}

async function waitFor(label: string, check: () => Promise<boolean>, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check().catch(() => false)) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`timeout waiting for ${label}; see ${LOG_DIR}`);
}

const httpOk = (url: string) => async () => (await fetch(url, { signal: AbortSignal.timeout(2000) })).ok;

async function rpcChainId(url: string): Promise<boolean> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
    signal: AbortSignal.timeout(2000),
  });
  return ((await response.json()) as { result?: string }).result === "0x7a69";
}

export default async function globalSetup(): Promise<void> {
  if (MODE === "key") {
    if (!process.env.E2E_BASE_URL) throw new Error("E2E_MODE=key needs E2E_BASE_URL (the running console)");
    log(`key mode: using ${process.env.E2E_BASE_URL}; no local stack is started`);
    return;
  }

  const previous = readState();
  // Dev loop: E2E_REUSE_STACK=1 (with E2E_KEEP_STACK=1 on the earlier run)
  // keeps a healthy stack instead of rebuilding it. Specs assume a fresh chain,
  // so only use this while iterating on a single spec.
  if (process.env.E2E_REUSE_STACK === "1" && previous?.runtime) {
    const healthy = await httpOk(`http://127.0.0.1:${PORTS.api}/api/health`)().catch(() => false);
    if (healthy) {
      log("reusing the running stack (E2E_REUSE_STACK=1)");
      return;
    }
  }
  // A crashed earlier run may have left its own processes behind.
  if (previous) await stopStack(previous);
  fs.rmSync(RUN_DIR, { recursive: true, force: true });
  fs.mkdirSync(LOG_DIR, { recursive: true });

  for (const [name, port] of Object.entries(PORTS)) {
    if (!(await portFree(port))) {
      throw new Error(`port ${port} (${name}) is in use; set E2E_${name.toUpperCase()}_PORT to another port`);
    }
  }

  const tag = `${process.pid}`;
  const state: StackState = { mode: "anvil", startedAt: new Date().toISOString(), containers: [], pids: [] };
  writeState(state);

  try {
    // 1. Chain.
    const anvilName = `instifi-e2e-anvil-${tag}`;
    const anvil = foundryCommand(
      "anvil",
      ["--host", "127.0.0.1", "--port", String(PORTS.anvil), "--chain-id", "31337", "--mnemonic",
        ANVIL_MNEMONIC, "--accounts", "10", "--balance", "10000", "--silent"],
      { containerName: anvilName },
    );
    if (anvil.docker) state.containers.push(anvilName);
    startDetached(state, "anvil", anvil.command, anvil.args, process.env);
    const rpcUrl = `http://127.0.0.1:${PORTS.anvil}`;

    // 2. Postgres.
    const pgName = `instifi-e2e-pg-${tag}`;
    run("docker", ["run", "-d", "--rm", "--name", pgName, "-p", `127.0.0.1:${PORTS.postgres}:5432`,
      "-e", "POSTGRES_USER=instifi", "-e", `POSTGRES_PASSWORD=${PG_PASSWORD}`, "-e", "POSTGRES_DB=instifi_e2e",
      "postgres:16-alpine"], process.env, "postgres");
    state.containers.push(pgName);
    writeState(state);
    const databaseUrl = `postgres://instifi:${PG_PASSWORD}@127.0.0.1:${PORTS.postgres}/instifi_e2e`;

    // 3. Contracts.
    log("compiling contracts");
    run(TSX, ["scripts/compile.ts"], process.env, "compile");
    await waitFor("anvil", () => rpcChainId(rpcUrl), 90_000);
    log("deploying");
    const deployEnv = { ...process.env, ANVIL_PORT: String(PORTS.anvil), ANVIL_RPC_URL: rpcUrl,
      INSTIFI_DEPLOYMENTS_DIR: DEPLOY_DIR };
    run(TSX, ["scripts/deploy.ts", "--fresh"], deployEnv, "deploy");
    const manifestPath = path.join(DEPLOY_DIR, "local.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
      contracts: Record<string, string>;
      chainId: number;
    };
    state.manifestPath = manifestPath;
    state.contracts = manifest.contracts;
    state.chainId = manifest.chainId;
    writeState(state);

    // 4. Database.
    await waitFor(
      "postgres",
      async () => spawnSync("docker", ["exec", pgName, "pg_isready", "-U", "instifi", "-d", "instifi_e2e"]).status === 0,
      60_000,
    );
    const dbEnv = { ...process.env, DATABASE_URL: databaseUrl };
    // pg_isready can pass during the init restart; retry once.
    try {
      run(TSX, ["scripts/migrate.ts"], dbEnv, "migrate");
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      run(TSX, ["scripts/migrate.ts"], dbEnv, "migrate");
    }

    // 5. API + web.
    const apiUrl = `http://127.0.0.1:${PORTS.api}`;
    const webUrl = `http://127.0.0.1:${PORTS.web}`;
    const appEnv: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: "development",
      DEPLOYMENT_MANIFEST: manifestPath,
      DATABASE_URL: databaseUrl,
      API_HOST: "127.0.0.1",
      API_PORT: String(PORTS.api),
      WEB_PORT: String(PORTS.web),
      PUBLIC_API_BASE_URL: apiUrl,
      PUBLIC_WEB_URL: webUrl,
      CORS_ORIGINS: `${webUrl},http://localhost:${PORTS.web}`,
      SIGNER_PROVIDER: "env",
      ALLOW_RAW_KEYS: "1",
      FAUCET_PRIVATE_KEY: DEPLOYER_KEY,
      KEEPER_PRIVATE_KEY: DEPLOYER_KEY,
      LOAN_INTERVAL_SECONDS: "300",
      LOAN_GRACE_SECONDS: "60",
      RATE_LIMIT_MAX: "100000",
      // /api/config does not publish rpcUrl; tell the browser where anvil is.
      VITE_RPC_URL: rpcUrl,
      HEDERA_RPC_URL: "",
      HEDERA_MIRROR_URL: "",
    };
    startDetached(state, "api", TSX, ["apps/api/src/main.ts"], appEnv);
    startDetached(state, "web", VITE, ["--config", "apps/web/vite.config.ts"], appEnv);
    log("waiting for api and web");
    await waitFor("api", httpOk(`${apiUrl}/api/health`), 120_000);
    await waitFor("web", httpOk(webUrl), 120_000);

    // 6. Reference runtime workspace (onboarded later by the fleet spec).
    run(TSX, ["apps/agent/src/main.ts", "init", "--dir", RUNTIME_DIR], process.env, "agent-init");
    const { STARTER_POLICY } = await import("../../apps/web/src/features/onboarding/prompts.ts");
    fs.writeFileSync(path.join(RUNTIME_DIR, "policy.json"), `${JSON.stringify(STARTER_POLICY, null, 2)}\n`);
    const { readKeyFile } = await import("../../apps/agent/src/config.ts");
    const { privateKeyToAccount } = await import("viem/accounts");
    const runtimeAddress = privateKeyToAccount(readKeyFile(path.join(RUNTIME_DIR, "runtime.key"))).address;
    state.runtime = {
      dir: RUNTIME_DIR,
      address: runtimeAddress,
      env: {
        INSTIFI_API_URL: apiUrl,
        INSTIFI_RPC_URL: rpcUrl,
        INSTIFI_CHAIN_ID: "31337",
        INSTIFI_REGISTRY_ADDRESS: manifest.contracts.LenderAgentRegistry,
        INSTIFI_MARKETPLACE_ADDRESS: manifest.contracts.CreditMarketplace,
        INSTIFI_ORACLE_ADDRESS: manifest.contracts.PriceOracle,
        LENDER_AGENT_KEYSTORE: path.join(RUNTIME_DIR, "runtime.key"),
        AGENT_POLICY_PATH: path.join(RUNTIME_DIR, "policy.json"),
        AGENT_STATE_DIR: path.join(RUNTIME_DIR, "state"),
        AGENT_RUNTIME_CONFIG: path.join(RUNTIME_DIR, "runtime.json"),
        AGENT_ONBOARD_TIMEOUT_MS: "180000",
        // A dead model endpoint: the strategist falls back to the rules.
        MODEL_BASE_URL: "http://127.0.0.1:9",
        MODEL_API_KEY: "x",
        MODEL_NAME: "x",
        MODEL_TIMEOUT_MS: "1000",
      },
    };
    writeState(state);
    log(`ready: web ${webUrl} api ${apiUrl} rpc ${rpcUrl} runtime ${runtimeAddress}`);
    log(`roles: operator=anvil#${ANVIL_INDEX.operator} borrower=anvil#${ANVIL_INDEX.borrower} keeper=anvil#${ANVIL_INDEX.keeper}`);
  } catch (error) {
    await stopStack(state);
    throw error;
  }
}
