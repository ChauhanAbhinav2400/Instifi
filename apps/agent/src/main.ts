import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import {
  ConfigError, ensureKeySeparation, loadConfig, requireMarketplace, requireRpc, type AgentConfig,
} from "./config.ts";
import { parsePolicy, policyHash } from "./policy.ts";
import { createSigner, SignerError } from "./signer.ts";
import { scaffoldRuntime } from "./scaffold.ts";
import { onboardOnce, OnboardingError, type OnboardResult } from "./onboarding.ts";
import { ChainReader, ChainError, ForbiddenMethodError, OffersClient } from "./execute.ts";
import { MarketClient } from "./market.ts";
import { DecisionPublisher } from "./decisions.ts";
import { Logger } from "./log.ts";
import { acquireStateLock, loadState, saveState, stateFilePath, type AgentState } from "./state.ts";
import { runOnce, runWatch } from "./watch.ts";
import { HcsFollower } from "./hcs-follow.ts";
import type { Address, Policy } from "./types.ts";
import { createPublicClient, http, parseAbi } from 'viem';
import { decisionBinding } from '../../../packages/chain/src/decision-binding.ts';

type Mode = "init" | "setup" | "join" | "watch" | "once" | "status" | "help";

class GuardError extends Error {
  readonly code = "GUARD";
  constructor(message: string) {
    super(message);
    this.name = "GuardError";
  }
}

type Args = {
  mode: Mode; json: boolean;
  inviteId?: string; policyPath?: string; runtimeConfigPath?: string; stateDir?: string; dir?: string;
  operator?: Address; vault?: Address; name?: string; description?: string; enableWatcher?: boolean;
  follow?: "rest" | "hcs";
};

const USAGE = `instifi-agent
  init                    create .instifi with a runtime key and state dir
  setup                   create or validate a policy and print setup values
  onboard <inviteId>      join an invite, consent, and poll to REGISTERED
  manual | once           evaluate one pass over open requests
  watch                   run the opt-in outbound watcher loop
  status                  print local and remote status
  --follow rest|hcs       trigger source for once/watch (default rest)
  --policy <file>         policy.json path (default .instifi/policy.json)
  --runtime-config <file> runtime.json path (default .instifi/runtime.json)
  --state-dir <dir>       journal directory (default .instifi/state)
  --json                  print the result as JSON
Environment:
  INSTIFI_API_URL, INSTIFI_RPC_URL, INSTIFI_CHAIN_ID,
  INSTIFI_REGISTRY_ADDRESS, INSTIFI_MARKETPLACE_ADDRESS,
  SIGNER_PROVIDER=env|keystore, LENDER_AGENT_PRIVATE_KEY, LENDER_AGENT_KEYSTORE
  HCS_MIRROR_URL, HCS_MARKET_TOPIC_ID, HCS_DECISIONS_TOPIC_ID (for --follow hcs)
This reference runtime is outbound-only: it never serves inbound traffic and
holds only the runtime key. The lender may substitute its own harness.`;

const MODES: Record<string, Mode> = {
  init: "init", "--init": "init",
  setup: "setup", "--setup": "setup",
  watch: "watch", "--watch": "watch",
  once: "once", manual: "once", "--once": "once",
  status: "status", "--status": "status",
};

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
      case "init": return runInit(args);
      case "setup": return await runSetup(args, env);
      case "join": return await runJoin(args, env);
      case "once": return await runAgent(args, env, "once");
      case "watch": return await runAgent(args, env, "watch");
      case "status": return await runStatus(args, env);
      default: stdout.write(USAGE + "\n"); return 0;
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
    if (token === "--help" || token === "-h") { args.mode = "help"; continue; }
    if (token === "--json") { args.json = true; continue; }
    if (MODES[token]) { args.mode = MODES[token]; modes++; continue; }
    if (token === "join" || token === "onboard") {
      args.mode = "join";
      modes++;
      const next = argv[index + 1];
      if (next && !next.startsWith("-")) { args.inviteId = next; index++; }
      continue;
    }
    const value = () => requireValue(argv, ++index, token);
    switch (token) {
      case "--policy": args.policyPath = value(); break;
      case "--runtime-config": args.runtimeConfigPath = value(); break;
      case "--state-dir": args.stateDir = value(); break;
      case "--dir": args.dir = value(); break;
      case "--operator": args.operator = value() as Address; break;
      case "--vault": args.vault = value() as Address; break;
      case "--name": args.name = value(); break;
      case "--description": args.description = value(); break;
      case "--enable-watcher": args.enableWatcher = true; break;
      case "--follow": args.follow = parseFollow(value()); break;
      default: throw new ConfigError(`unknown argument: ${token}`);
    }
  }
  if (modes > 1) throw new ConfigError("choose exactly one of setup, onboard, once, watch, status");
  if (args.mode === "join" && !args.inviteId) throw new ConfigError("onboard requires an invite id");
  return args;
}

const cfg = (args: Args, env: Record<string, string | undefined>): AgentConfig => loadConfig({
  env,
  policyPath: args.policyPath,
  runtimeConfigPath: args.runtimeConfigPath,
  stateDir: args.stateDir,
});

function runInit(args: Args): number {
  const scaffold = scaffoldRuntime({ dir: args.dir });
  print({
    runtime: scaffold.address,
    dir: scaffold.dir,
    key: scaffold.keyPath,
    policy: scaffold.policyPath,
    stateDir: scaffold.stateDir,
    runtimeConfig: scaffold.runtimeConfigPath,
    createdKey: scaffold.createdKey,
    next: [
      "write the agreed policy to the policy path",
      "create the invite in the console, then run `pnpm agent onboard <inviteId>`",
    ],
  });
  return 0;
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
    if (!stdin.isTTY) throw new ConfigError("policy file not found; provide --policy or run setup in a TTY");
    const interview = await runInterview(config.policyPath);
    policy = interview.policy;
    name = args.name ?? interview.name;
    description = args.description ?? interview.description;
  }
  const watcher = {
    enabled: args.enableWatcher === true, pollIntervalSeconds: config.pollIntervalSeconds,
    jitterRatio: 0.2, maxActionsPerHour: config.maxActionsPerHour,
    stopOnPolicyHashChange: true, stopOnRegistrationLoss: true,
  };
  if (args.runtimeConfigPath) {
    mkdirSync(dirname(args.runtimeConfigPath), { recursive: true, mode: 0o700 });
    writeFileSync(
      args.runtimeConfigPath,
      JSON.stringify({ schemaVersion: "instifi.lender.runtime.v1", apiUrl: config.apiUrl, watcher }, null, 2) + "\n",
      { mode: 0o600 },
    );
  }
  print({ runtime, name, description, policy, policyHash: policyHash(policy), watcher });
  return 0;
}

async function runJoin(args: Args, env: Record<string, string | undefined>): Promise<number> {
  const config = cfg(args, env);
  const policy = readPolicy(config.policyPath);
  const signer = createSigner(config.signer);
  const runtime = await signer.address();
  ensureKeySeparation({ runtime, operator: args.operator ?? null, vault: args.vault ?? null });
  const result: OnboardResult = await onboardOnce({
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
  const state = loadState(path, { runtime, chainId: config.chainId, registry: config.registry });
  state.agentId = result.agentId; state.operator = result.operator; state.vault = result.vault;
  state.policyHash = result.policyHash;
  state.onboarding = { inviteId: result.inviteId, status: "REGISTERED", digest: result.digest, consentSignature: result.consentSignature };
  saveState(path, state);
  print(result);
  return 0;
}

async function runAgent(args: Args, env: Record<string, string | undefined>, mode: "once" | "watch"): Promise<number> {
  const config = cfg(args, env);
  // There is no rules-only runtime: every decision is a smart decision, and the
  // deterministic guards only bound what the model may do.
  if (!config.model) {
    throw new ConfigError(
      "decisions require MODEL_BASE_URL, MODEL_API_KEY and MODEL_NAME; the reference runtime does not run rule-only",
    );
  }
  const policy = readPolicy(config.policyPath);
  const signer = createSigner(config.signer);
  const runtime = await signer.address();
  const { rpcUrl, chainId, registry } = requireRpc(config);
  const marketplace = requireMarketplace(config);
  const path = stateFilePath(config.stateDir);
  const state = loadState(path, { runtime, chainId, registry });
  if (!state.policyHash) throw new GuardError("runtime has no pinned policy hash; complete onboarding first");
  if (state.policyHash.toLowerCase() !== policyHash(policy).toLowerCase()) {
    throw new GuardError("policy hash does not match the artifact bound to this runtime");
  }
  if (state.stopped) throw new GuardError("runtime is stopped; operator action is required");
  const chain = new ChainReader({ rpcUrl, chainId, registry, marketplace, oracle: config.oracle });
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
  const market = new MarketClient({ apiUrl: config.apiUrl, chainId, timeoutMs: config.httpTimeoutMs });
  const offers = new OffersClient({ account: signer.account(), marketplace, rpcUrl, chainId, logger });
  const publisher = new DecisionPublisher({ apiUrl: config.apiUrl, signer, timeoutMs: config.httpTimeoutMs, logger });
  const follower = args.follow === "hcs" ? createHcsFollower(config, state, logger, path) : null;
  const release = acquireStateLock(path);
  try {
    const options = {
      config, policy, state, signer, market, chain, offers, publisher,
      agentId: state.agentId as string,
      runtime,
      logger,
      hcs: follower,
      save: (next: AgentState) => saveState(path, next),
    };
    if (mode === "once") {
      const result = await runOnce(options);
      saveState(path, state);
      if (result.kind === "stopped" && result.stopReason && !["pause_file", "signal"].includes(result.stopReason)) {
        throw new GuardError(result.stopReason);
      }
      print(result);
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
    if (stopReason && stopReason !== "signal" && stopReason !== "pause_file") throw new GuardError(stopReason);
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
  const state = loadState(path, { runtime, chainId: config.chainId, registry: config.registry });
  const health = await new MarketClient({
    apiUrl: config.apiUrl, chainId: config.chainId, timeoutMs: config.httpTimeoutMs,
  }).health();
  print({
    runtime,
    signer: "ready",
    api: health ? "ready" : "unavailable",
    apiStatus: health?.status ?? null,
    rpc: config.rpcUrl ? "ready" : "not_configured",
    chainId: health?.chainId ?? config.chainId ?? null,
    state: {
      path, agentId: state.agentId, policyHash: state.policyHash, cursor: state.cursor, stopped: state.stopped,
      hcsCursor: state.hcsCursor,
      pendingRequests: Object.values(state.requests).filter(
        (request) => request.intent?.status === "PENDING" || request.intent?.status === "RECONCILE",
      ).length,
    },
  });
  return 0;
}

async function runInterview(path: string): Promise<{ policy: Policy; name: string; description: string }> {
  const rl = createInterface({ input: stdin, output: stdout });
  try {
    const name = await ask(rl, "Agent name (1-40 chars)", "InstiFi Lender");
    const description = await ask(rl, "Description (1-280 chars, factual only)", "Deterministic fixed-term iUSDC lender.");
    const policy = parsePolicy({
      schemaVersion: "instifi.lender.policy.v1",
      objective: await ask(rl, "Objective (preservation|competitive|yield)", "preservation"),
      rules: {
        minAprBps: await askNumber(rl, "Minimum APR in bps (0-10000)", 480),
        maxAprBps: await askNumber(rl, "Maximum APR in bps", 1450),
        maxPrincipal: await ask(rl, "Maximum principal in iUSDC base units", "250000000000"),
        minMonths: await askNumber(rl, "Minimum term in months (1-36)", 3),
        maxMonths: await askNumber(rl, "Maximum term in months (1-36)", 12),
        maxLtvBps: await askNumber(rl, "Maximum LTV in bps (1000-7500)", 6500),
        maxUtilizationBps: await askNumber(rl, "Maximum utilization in bps (100-10000)", 8000),
        maxRevisions: await askNumber(rl, "Maximum revisions per request (0-20)", 2),
        repriceCooldownSeconds: await askNumber(rl, "Reprice cooldown in seconds (5-3600)", 90),
        minImprovementBps: await askNumber(rl, "Minimum reprice improvement in bps (1-1000)", 25),
        offerValiditySeconds: await askNumber(rl, "Offer validity in seconds (60-3600)", 900),
        oracleMaxAgeSeconds: await askNumber(rl, "Oracle max age in seconds (60-7200, at least 2x the feed heartbeat)", 7_200),
        validUntil: await askValidUntil(rl),
      },
    });
    stdout.write("\nPolicy summary\n");
    stdout.write(`  name: ${name}\n  objective: ${policy.objective}\n`);
    stdout.write(`  APR: ${(policy.rules.minAprBps / 100).toFixed(2)}% to ${(policy.rules.maxAprBps / 100).toFixed(2)}%\n`);
    stdout.write(`  principal: up to ${policy.rules.maxPrincipal} base units\n`);
    stdout.write(`  term: ${policy.rules.minMonths} to ${policy.rules.maxMonths} months\n`);
    stdout.write(`  max LTV: ${(policy.rules.maxLtvBps / 100).toFixed(2)}%\n`);
    stdout.write(`  max utilization: ${(policy.rules.maxUtilizationBps / 100).toFixed(2)}%\n`);
    stdout.write(`  policy hash: ${policyHash(policy)}\n\n`);
    if ((await ask(rl, 'Reply "confirm" to write the policy', "")).trim().toLowerCase() !== "confirm") {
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
  try {
    return parsePolicy(JSON.parse(raw));
  } catch (error) {
    if (error instanceof ConfigError) throw error;
    if (error instanceof SyntaxError) throw new ConfigError(`policy file is not valid JSON: ${path}`);
    throw error;
  }
}

const print = (value: unknown): void => void stdout.write(JSON.stringify(value, null, 2) + "\n");

function fail(error: unknown, json: boolean): number {
  const code = errorCode(error);
  const message = error instanceof Error ? error.message : String(error);
  if (json) stdout.write(JSON.stringify({ error: { code, message } }) + "\n");
  else process.stderr.write(`${code}: ${message}\n`);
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
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new ConfigError("AGENT_ONBOARD_TIMEOUT_MS must be a positive integer");
  return parsed;
}

function parseFollow(value: string): "rest" | "hcs" {
  if (value === "rest" || value === "hcs") return value;
  throw new ConfigError("--follow must be rest or hcs");
}

function createHcsFollower(
  config: AgentConfig,
  state: AgentState,
  logger: Logger,
  path: string,
): HcsFollower {
  if (!config.hcsMarketTopicId && !config.hcsDecisionsTopicId) {
    throw new ConfigError("--follow hcs requires HCS_MARKET_TOPIC_ID or HCS_DECISIONS_TOPIC_ID");
  }
  return new HcsFollower({
    binding: async body => {
      const rpc=requireRpc(config);
      const response=await fetch(`${config.apiUrl.replace(/\/$/,'').replace(/\/api$/,'')}/api/config`,{signal:AbortSignal.timeout(config.httpTimeoutMs)});
      if(!response.ok)return false;
      const deployment=await response.json() as {chainId:number;contracts:Record<string,Address>};
      if(deployment.chainId!==rpc.chainId||deployment.contracts.LenderAgentRegistry?.toLowerCase()!==rpc.registry.toLowerCase()||!deployment.contracts.MetadataRegistry)return false;
      const client=createPublicClient({transport:http(config.rpcUrl!)});
      if(await client.getChainId()!==config.chainId)return false;
      const reader=new ChainReader(rpc);
      return decisionBinding(body,{chainId:rpc.chainId,registry:rpc.registry,getAgent:async id=>await reader.getAgent(id) as unknown as Record<string,unknown>|null,getPolicyHash:async id=>{
        return await client.readContract({address:deployment.contracts.MetadataRegistry,abi:parseAbi(['function policyHashOf(uint64 agentId) view returns (bytes32)']),functionName:'policyHashOf',args:[BigInt(id)]});
      }});
    },
    mirrorUrl: config.hcsMirrorUrl,
    marketTopicId: config.hcsMarketTopicId,
    decisionsTopicId: config.hcsDecisionsTopicId,
    state,
    logger,
    timeoutMs: config.httpTimeoutMs,
    save: (next) => saveState(path, next),
  });
}

function ask(rl: ReturnType<typeof createInterface>, question: string, fallback: string): Promise<string> {
  return rl.question(`${question}${fallback ? ` [${fallback}]` : ""}: `).then((answer) => {
    const trimmed = answer.trim();
    return trimmed.length > 0 ? trimmed : fallback;
  });
}

async function askNumber(rl: ReturnType<typeof createInterface>, question: string, fallback: number): Promise<number> {
  const parsed = Number(await ask(rl, question, String(fallback)));
  if (!Number.isSafeInteger(parsed)) throw new ConfigError(`${question} must be an integer`);
  return parsed;
}

async function askValidUntil(rl: ReturnType<typeof createInterface>): Promise<number | null> {
  const raw = await ask(rl, "Policy expiry as unix seconds or none", "none");
  return raw === "none" ? null : Number(raw);
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
