import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import {
  ConfigError,
  ensureKeySeparation,
  loadConfig,
  requireMarketplace,
  requireRpc,
  type AgentConfig,
} from "./config.ts";
import { parsePolicy, policyHash } from "./policy.ts";
import { createSigner, SignerError } from "./signer.ts";
import {
  onboardOnce,
  OnboardingError,
  type OnboardResult,
} from "./onboarding.ts";
import { ChainReader, ChainError } from "./chain.ts";
import { MarketClient } from "./market.ts";
import { OffersClient, ForbiddenMethodError } from "./execute.ts";
import { DecisionPublisher } from "./decisions.ts";
import { Logger } from "./log.ts";
import {
  acquireStateLock,
  defaultState,
  loadState,
  saveState,
  stateFilePath,
  type AgentState,
} from "./state.ts";
import { runOnce, runWatch } from "./watch.ts";
import type { Address, Policy } from "./types.ts";

type Mode = "setup" | "join" | "watch" | "once" | "status" | "help";

class GuardError extends Error {
  readonly code = "GUARD";
  constructor(message: string) {
    super(message);
    this.name = "GuardError";
  }
}

type Args = {
  mode: Mode;
  inviteId?: string;
  policyPath?: string;
  runtimeConfigPath?: string;
  stateDir?: string;
  apiUrl?: string;
  mcpUrl?: string;
  rpcUrl?: string;
  chainId?: number;
  registry?: Address;
  marketplace?: Address;
  operator?: Address;
  vault?: Address;
  name?: string;
  description?: string;
  enableWatcher?: boolean;
  json: boolean;
};

const USAGE = `instifi-agent

  --setup                 create or validate a policy and print setup values
  --join <inviteId>       join an invite, consent, and poll to REGISTERED
  --once                  evaluate one pass over open requests
  --watch                 run the opt-in outbound watcher loop
  --status                print local and remote status
  --policy <file>         policy.json path (default ./policy.json)
  --runtime-config <file> runtime.json path
  --state-dir <dir>       journal directory (default .runtime)
  --json                  print the result as JSON

Environment:
  INSTIFI_API_URL, INSTIFI_MCP_URL, INSTIFI_RPC_URL, INSTIFI_CHAIN_ID,
  INSTIFI_REGISTRY_ADDRESS, INSTIFI_MARKETPLACE_ADDRESS,
  SIGNER_PROVIDER=env|keystore, LENDER_AGENT_PRIVATE_KEY, LENDER_AGENT_KEYSTORE

This runtime never serves inbound traffic and never accepts an operator key.`;

export async function main(argv: string[], env = process.env): Promise<number> {
  let args: Args;
  try {
    args = parseArgs(argv);
  } catch (error) {
    return fail(error, true);
  }

  if (args.mode === "help") {
    stdout.write(USAGE + "\n");
    return 0;
  }

  try {
    switch (args.mode) {
      case "setup":
        return await runSetup(args, env);
      case "join":
        return await runJoin(args, env);
      case "once":
        return await runAgent(args, env, "once");
      case "watch":
        return await runAgent(args, env, "watch");
      case "status":
        return await runStatus(args, env);
      default:
        stdout.write(USAGE + "\n");
        return 0;
    }
  } catch (error) {
    return fail(error, args.json);
  }
}

export function parseArgs(argv: string[]): Args {
  const args: Args = { mode: "help", json: false };
  let modes = 0;
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index];
    if (token === "--") continue;
    if (token === "--help" || token === "-h") {
      args.mode = "help";
      continue;
    }
    if (token === "--json") {
      args.json = true;
      continue;
    }
    if (token === "--setup") {
      args.mode = "setup";
      modes++;
      continue;
    }
    if (token === "setup") {
      args.mode = "setup";
      modes++;
      continue;
    }
    if (token === "--watch") {
      args.mode = "watch";
      modes++;
      continue;
    }
    if (token === "watch") {
      args.mode = "watch";
      modes++;
      continue;
    }
    if (token === "--once") {
      args.mode = "once";
      modes++;
      continue;
    }
    if (token === "once" || token === "manual") {
      args.mode = "once";
      modes++;
      continue;
    }
    if (token === "--status") {
      args.mode = "status";
      modes++;
      continue;
    }
    if (token === "status") {
      args.mode = "status";
      modes++;
      continue;
    }
    if (token === "--join") {
      args.mode = "join";
      args.inviteId = requireValue(argv, ++index, "--join");
      modes++;
      continue;
    }
    if (token === "join" || token === "onboard") {
      args.mode = "join";
      modes++;
      const next = argv[index + 1];
      if (next && !next.startsWith("-")) {
        args.inviteId = next;
        index++;
      }
      continue;
    }
    if (token === "--invite") {
      args.inviteId = requireValue(argv, ++index, "--invite");
      continue;
    }
    if (token === "--request") {
      parseRequestId(requireValue(argv, ++index, "--request"));
      continue;
    }
    if (token === "--policy") {
      args.policyPath = requireValue(argv, ++index, "--policy");
      continue;
    }
    if (token === "--runtime-config") {
      args.runtimeConfigPath = requireValue(argv, ++index, "--runtime-config");
      continue;
    }
    if (token === "--state-dir") {
      args.stateDir = requireValue(argv, ++index, "--state-dir");
      continue;
    }
    if (token === "--api") {
      args.apiUrl = requireValue(argv, ++index, "--api");
      continue;
    }
    if (token === "--mcp") {
      args.mcpUrl = requireValue(argv, ++index, "--mcp");
      continue;
    }
    if (token === "--rpc") {
      args.rpcUrl = requireValue(argv, ++index, "--rpc");
      continue;
    }
    if (token === "--chain-id") {
      const raw = requireValue(argv, ++index, "--chain-id");
      const parsed = Number(raw);
      if (!Number.isSafeInteger(parsed) || parsed <= 0) {
        throw new ConfigError("--chain-id must be a positive integer");
      }
      args.chainId = parsed;
      continue;
    }
    if (token === "--registry") {
      args.registry = requireValue(argv, ++index, "--registry") as Address;
      continue;
    }
    if (token === "--marketplace") {
      args.marketplace = requireValue(argv, ++index, "--marketplace") as Address;
      continue;
    }
    if (token === "--operator") {
      args.operator = requireValue(argv, ++index, "--operator") as Address;
      continue;
    }
    if (token === "--vault") {
      args.vault = requireValue(argv, ++index, "--vault") as Address;
      continue;
    }
    if (token === "--name") {
      args.name = requireValue(argv, ++index, "--name");
      continue;
    }
    if (token === "--description") {
      args.description = requireValue(argv, ++index, "--description");
      continue;
    }
    if (token === "--enable-watcher") {
      args.enableWatcher = true;
      continue;
    }
    throw new ConfigError(`unknown argument: ${token}`);
  }
  if (modes > 1) throw new ConfigError("choose exactly one of --setup, --join, --once, --watch, --status");
  if (args.mode === "join" && !args.inviteId) throw new ConfigError("--join requires an invite id");
  return args;
}

function cfg(args: Args, env: Record<string, string | undefined>): AgentConfig {
  return loadConfig({
    env,
    policyPath: args.policyPath,
    runtimeConfigPath: args.runtimeConfigPath,
    stateDir: args.stateDir,
    apiUrl: args.apiUrl,
    mcpUrl: args.mcpUrl,
    rpcUrl: args.rpcUrl,
    chainId: Number.isSafeInteger(args.chainId) ? args.chainId : undefined,
    registry: args.registry,
    marketplace: args.marketplace,
  });
}

async function runSetup(args: Args, env: Record<string, string | undefined>): Promise<number> {
  const config = cfg(args, env);
  const signer = createSigner(config.signer);
  const runtime = await signer.address();
  ensureKeySeparation({ runtime, operator: args.operator ?? null, vault: args.vault ?? null });

  let policy: Policy;
  let name = args.name ?? "InstiFi Lender";
  let description = args.description ?? "Deterministic fixed-term iUSDC lender.";
  if (existsSync(config.policyPath)) {
    policy = readPolicy(config.policyPath);
  } else {
    if (!stdin.isTTY) {
      throw new ConfigError("policy file not found; provide --policy or run setup in a TTY");
    }
    const interview = await runInterview(config.policyPath);
    policy = interview.policy;
    name = args.name ?? interview.name;
    description = args.description ?? interview.description;
  }

  const hash = policyHash(policy);
  const watcher = {
    enabled: args.enableWatcher === true,
    pollIntervalSeconds: config.pollIntervalSeconds,
    jitterRatio: 0.2,
    maxActionsPerHour: config.maxActionsPerHour,
    stopOnPolicyHashChange: true,
    stopOnRegistrationLoss: true,
  };

  if (args.runtimeConfigPath) {
    mkdirSync(dirname(args.runtimeConfigPath), { recursive: true, mode: 0o700 });
    writeFileSync(
      args.runtimeConfigPath,
      JSON.stringify(
        {
          schemaVersion: "instifi.lender.runtime.v1",
          apiUrl: config.apiUrl,
          mcpUrl: config.mcpUrl,
          watcher,
        },
        null,
        2,
      ) + "\n",
      { mode: 0o600 },
    );
  }

  print(args.json, {
    runtime,
    name,
    description,
    policy,
    policyHash: hash,
    watcher,
  });
  return 0;
}

async function runJoin(args: Args, env: Record<string, string | undefined>): Promise<number> {
  const config = cfg(args, env);
  const policy = readPolicy(config.policyPath);
  const signer = createSigner(config.signer);
  const runtime = await signer.address();
  ensureKeySeparation({ runtime, operator: args.operator ?? null, vault: args.vault ?? null });

  const result = await onboardOnce({
    apiUrl: config.apiUrl,
    inviteId: args.inviteId as string,
    runtime,
    policy,
    signer,
    chainId: config.chainId ?? undefined,
    registry: config.registry ?? undefined,
    rpcUrl: config.rpcUrl ?? undefined,
    timeoutMs: parseTimeout(env.AGENT_ONBOARD_TIMEOUT_MS),
    httpTimeoutMs: config.httpTimeoutMs,
  });

  const path = stateFilePath(config.stateDir);
  const state = loadState(path, {
    runtime,
    chainId: config.chainId,
    registry: config.registry,
  });
  state.agentId = result.agentId;
  state.operator = result.operator;
  state.vault = result.vault;
  state.policyHash = result.policyHash;
  state.onboarding = {
    inviteId: result.inviteId,
    status: "REGISTERED",
    digest: result.digest,
    consentSignature: result.consentSignature,
  };
  saveState(path, state);
  print(args.json, result);
  return 0;
}

async function runAgent(
  args: Args,
  env: Record<string, string | undefined>,
  mode: "once" | "watch",
): Promise<number> {
  const config = cfg(args, env);
  const policy = readPolicy(config.policyPath);
  const signer = createSigner(config.signer);
  const runtime = await signer.address();
  const { rpcUrl, chainId, registry } = requireRpc(config);
  const marketplace = requireMarketplace(config);

  const path = stateFilePath(config.stateDir);
  const state = loadState(path, { runtime, chainId, registry });
  const localHash = policyHash(policy);
  if (!state.policyHash) {
    throw new GuardError("runtime has no pinned policy hash; complete onboarding first");
  }
  if (state.policyHash.toLowerCase() !== localHash.toLowerCase()) {
    throw new GuardError("policy hash does not match the artifact bound to this runtime");
  }
  if (state.stopped) throw new GuardError("runtime is stopped; operator action is required");

  const chain = new ChainReader({
    rpcUrl,
    chainId,
    registry,
    marketplace,
    oracle: config.oracle,
  });
  await chain.assertChainId();
  if (!state.agentId) {
    const discovered = await chain.agentIdOfWallet(runtime);
    if (discovered === "0") throw new GuardError("runtime is not registered on chain");
    state.agentId = discovered;
  }
  const agent = await chain.getAgent(state.agentId);
  if (!agent) throw new GuardError("registered agent could not be read");
  ensureKeySeparation({ runtime, operator: agent.operator, vault: agent.vault });
  state.operator = agent.operator;
  state.vault = agent.vault;

  const logger = new Logger({ level: config.logLevel });
  const market = new MarketClient({
    apiUrl: config.apiUrl,
    mcpUrl: config.mcpUrl,
    chainId,
    timeoutMs: config.httpTimeoutMs,
    logger,
  });
  const offers = new OffersClient({
    account: signer.account(),
    marketplace,
    rpcUrl,
    chainId,
    logger,
  });
  const publisher = new DecisionPublisher({
    apiUrl: config.apiUrl,
    signer,
    timeoutMs: config.httpTimeoutMs,
    logger,
  });

  const release = acquireStateLock(path);
  try {
    const options = {
      config,
      policy,
      state,
      signer,
      market,
      chain,
      offers,
      publisher,
      agentId: state.agentId as string,
      runtime,
      logger,
      save: (next: AgentState) => saveState(path, next),
    };
    if (mode === "once") {
      const result = await runOnce(options);
      saveState(path, state);
      if (
        result.kind === "stopped" &&
        result.stopReason &&
        result.stopReason !== "pause_file" &&
        result.stopReason !== "signal"
      ) {
        throw new GuardError(result.stopReason);
      }
      print(args.json, result);
      return 0;
    }

    const controller = new AbortController();
    const stop = () => controller.abort();
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    let stopReason: string | null = null;
    try {
      stopReason = await runWatch({ ...options, signal: controller.signal });
    } finally {
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
    }
    saveState(path, state);
    if (stopReason && stopReason !== "signal" && stopReason !== "pause_file") {
      throw new GuardError(stopReason);
    }
    return 0;
  } finally {
    release();
  }
}

async function runStatus(args: Args, env: Record<string, string | undefined>): Promise<number> {
  const config = cfg(args, env);
  const signer = createSigner(config.signer);
  const runtime = await signer.address();
  const path = stateFilePath(config.stateDir);
  const state = loadState(path, {
    runtime,
    chainId: config.chainId,
    registry: config.registry,
  });
  const market = new MarketClient({
    apiUrl: config.apiUrl,
    mcpUrl: config.mcpUrl,
    chainId: config.chainId,
    timeoutMs: config.httpTimeoutMs,
  });
  const health = await market.health();
  print(args.json, {
    runtime,
    signer: "ready",
    api: health ? "ready" : "unavailable",
    apiStatus: health?.status ?? null,
    mcp: config.mcpUrl ? "ready" : "not_configured",
    rpc: config.rpcUrl ? "ready" : "not_configured",
    chainId: health?.chainId ?? config.chainId ?? null,
    state: {
      path,
      agentId: state.agentId,
      policyHash: state.policyHash,
      cursor: state.cursor,
      stopped: state.stopped,
      pendingRequests: Object.values(state.requests).filter(
        (request) => request.intent?.status === "PENDING" || request.intent?.status === "RECONCILE",
      ).length,
    },
  });
  return 0;
}

async function runInterview(path: string): Promise<{
  policy: Policy;
  name: string;
  description: string;
}> {
  const rl = createInterface({ input: stdin, output: stdout });
  try {
    const name = await ask(rl, "Agent name (1-40 chars)", "InstiFi Lender");
    const description = await ask(
      rl,
      "Description (1-280 chars, factual only)",
      "Deterministic fixed-term iUSDC lender.",
    );
    const objective = await ask(rl, "Objective (preservation|competitive|yield)", "preservation");
    const minAprBps = await askNumber(rl, "Minimum APR in bps (0-10000)", 480);
    const maxAprBps = await askNumber(rl, "Maximum APR in bps", 1450);
    const maxPrincipal = await ask(rl, "Maximum principal in iUSDC base units", "250000000000");
    const minMonths = await askNumber(rl, "Minimum term in months (1-36)", 3);
    const maxMonths = await askNumber(rl, "Maximum term in months (1-36)", 12);
    const maxLtvBps = await askNumber(rl, "Maximum LTV in bps (1000-7500)", 6500);
    const maxUtilizationBps = await askNumber(rl, "Maximum utilization in bps (100-10000)", 8000);
    const maxRevisions = await askNumber(rl, "Maximum revisions per request (0-20)", 2);
    const repriceCooldownSeconds = await askNumber(rl, "Reprice cooldown in seconds (5-3600)", 90);
    const minImprovementBps = await askNumber(rl, "Minimum reprice improvement in bps (1-1000)", 25);
    const offerValiditySeconds = await askNumber(rl, "Offer validity in seconds (60-3600)", 900);
    const oracleMaxAgeSeconds = await askNumber(rl, "Oracle max age in seconds (60-3600)", 300);
    const validUntilRaw = await ask(rl, "Policy expiry as unix seconds or none", "none");

    const policy = parsePolicy({
      schemaVersion: "instifi.lender.policy.v1",
      objective,
      rules: {
        minAprBps,
        maxAprBps,
        maxPrincipal,
        minMonths,
        maxMonths,
        maxLtvBps,
        maxUtilizationBps,
        maxRevisions,
        repriceCooldownSeconds,
        minImprovementBps,
        offerValiditySeconds,
        oracleMaxAgeSeconds,
        validUntil: validUntilRaw === "none" ? null : Number(validUntilRaw),
      },
    });

    stdout.write("\nPolicy summary\n");
    stdout.write(`  name: ${name}\n`);
    stdout.write(`  objective: ${policy.objective}\n`);
    stdout.write(`  APR: ${(policy.rules.minAprBps / 100).toFixed(2)}% to ${(policy.rules.maxAprBps / 100).toFixed(2)}%\n`);
    stdout.write(`  principal: up to ${policy.rules.maxPrincipal} base units\n`);
    stdout.write(`  term: ${policy.rules.minMonths} to ${policy.rules.maxMonths} months\n`);
    stdout.write(`  max LTV: ${(policy.rules.maxLtvBps / 100).toFixed(2)}%\n`);
    stdout.write(`  max utilization: ${(policy.rules.maxUtilizationBps / 100).toFixed(2)}%\n`);
    stdout.write(`  policy hash: ${policyHash(policy)}\n\n`);
    const confirmation = await ask(rl, 'Reply "confirm" to write the policy', "");
    if (confirmation.trim().toLowerCase() !== "confirm") {
      throw new ConfigError("policy was not confirmed; nothing was written");
    }
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, JSON.stringify(policy, null, 2) + "\n", { mode: 0o600 });
    return { policy, name, description };
  } finally {
    rl.close();
  }
}

function readPolicy(path: string): Policy {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    throw new ConfigError(`policy file not found: ${path}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ConfigError(`policy file is not valid JSON: ${path}`);
  }
  return parsePolicy(parsed);
}

function print(json: boolean, value: unknown): void {
  void json;
  stdout.write(JSON.stringify(value, null, 2) + "\n");
}

function fail(error: unknown, json: boolean): number {
  const code = errorCode(error);
  const message = error instanceof Error ? error.message : String(error);
  if (json) {
    stdout.write(JSON.stringify({ error: { code, message } }) + "\n");
  } else {
    process.stderr.write(`${code}: ${message}\n`);
  }
  return exitCode(error);
}

function errorCode(error: unknown): string {
  if (error instanceof ConfigError) return "CONFIG";
  if (error instanceof GuardError) return "GUARD";
  if (error instanceof OnboardingError) return error.code;
  if (error instanceof SignerError) return error.code;
  if (error instanceof ChainError) return error.code;
  if (error instanceof ForbiddenMethodError) return "forbidden_method";
  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string") return code;
  }
  return "ERROR";
}

function exitCode(error: unknown): number {
  if (error instanceof ConfigError) return 2;
  if (error instanceof GuardError) return 6;
  if (error instanceof OnboardingError) return error.exitCode;
  if (error instanceof SignerError) return error.code === "WRONG_SIGNER" ? 4 : 2;
  if (error instanceof ChainError) return 5;
  if (error instanceof ForbiddenMethodError) return 6;
  return 5;
}

function requireValue(argv: string[], index: number, flag: string): string {
  const value = argv[index];
  if (!value || value.startsWith("--")) throw new ConfigError(`${flag} requires a value`);
  return value;
}

function parseTimeout(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new ConfigError("AGENT_ONBOARD_TIMEOUT_MS must be a positive integer");
  }
  return parsed;
}

function parseRequestId(value: string): void {
  if (!/^[0-9]+$/.test(value)) throw new ConfigError("--request must be an integer id");
}

function ask(
  rl: ReturnType<typeof createInterface>,
  question: string,
  fallback: string,
): Promise<string> {
  return rl.question(`${question}${fallback ? ` [${fallback}]` : ""}: `).then((answer) => {
    const trimmed = answer.trim();
    return trimmed.length > 0 ? trimmed : fallback;
  });
}

async function askNumber(
  rl: ReturnType<typeof createInterface>,
  question: string,
  fallback: number,
): Promise<number> {
  const answer = await ask(rl, question, String(fallback));
  const parsed = Number(answer);
  if (!Number.isSafeInteger(parsed)) throw new ConfigError(`${question} must be an integer`);
  return parsed;
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}