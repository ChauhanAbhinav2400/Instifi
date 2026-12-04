import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import type { Address, Hex } from "./types.ts";
import type { ModelConfig } from "./strategist.ts";
import type { LogLevel } from "./log.ts";

export type SignerSource = { provider: "env"; privateKey: Hex } | { provider: "keystore"; path: string };

/** Public Hedera testnet mirror. Override with HCS_MIRROR_URL. */
export const DEFAULT_HCS_MIRROR_URL = "https://testnet.mirrornode.hedera.com";

export type AgentConfig = {
  apiUrl: string;
  /** Model used for smart decisions. Null means the deterministic guards decide alone. */
  model: ModelConfig | null;
  rpcUrl: string | null;
  chainId: number | null;
  registry: Address | null;
  marketplace: Address | null;
  oracle: Address | null;
  stateDir: string;
  policyPath: string;
  runtimeConfigPath: string;
  httpTimeoutMs: number;
  maxActionsPerHour: number;
  pollIntervalSeconds: number;
  logLevel: LogLevel;
  signer: SignerSource;
  /** Hedera mirror node used by `--follow hcs`. */
  hcsMirrorUrl: string;
  /** Market event topic; null disables market following. */
  hcsMarketTopicId: string | null;
  /** Decision topic; null disables decision following. */
  hcsDecisionsTopicId: string | null;
};

export type ConfigInput = {
  env?: Record<string, string | undefined>;
  cwd?: string;
  policyPath?: string;
  runtimeConfigPath?: string;
  stateDir?: string;
  apiUrl?: string;
  rpcUrl?: string;
  chainId?: number;
  registry?: Address;
  marketplace?: Address;
  oracle?: Address;
};

export class ConfigError extends Error {
  readonly code = "CONFIG";
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const PRIVATE_KEY_RE = /^0x[0-9a-f]{64}$/i;
const TOPIC_ID_RE = /^\d+\.\d+\.\d+$/;

export function loadConfig(input: ConfigInput = {}): AgentConfig {
  const env = input.env ?? process.env;
  const cwd = input.cwd ?? process.cwd();
  const apiUrl = normalizeUrl(input.apiUrl ?? env.INSTIFI_API_URL ?? env.PUBLIC_API_BASE_URL ?? env.API_BASE_URL, "INSTIFI_API_URL");
  return {
    apiUrl,
    model: loadModelConfig(env),
    rpcUrl: optionalUrl(input.rpcUrl ?? env.INSTIFI_RPC_URL ?? env.HEDERA_RPC_URL, "INSTIFI_RPC_URL"),
    chainId: optionalInteger(input.chainId ?? env.INSTIFI_CHAIN_ID ?? env.CHAIN_ID, "INSTIFI_CHAIN_ID", 1, 2 ** 31 - 1),
    registry: optionalAddress(input.registry ?? env.INSTIFI_REGISTRY_ADDRESS ?? env.REGISTRY_ADDRESS, "INSTIFI_REGISTRY_ADDRESS"),
    marketplace: optionalAddress(input.marketplace ?? env.INSTIFI_MARKETPLACE_ADDRESS ?? env.MARKETPLACE_ADDRESS, "INSTIFI_MARKETPLACE_ADDRESS"),
    oracle: optionalAddress(input.oracle ?? env.INSTIFI_ORACLE_ADDRESS ?? env.ORACLE_ADDRESS, "INSTIFI_ORACLE_ADDRESS"),
    stateDir: resolvePath(input.stateDir ?? env.AGENT_STATE_DIR ?? ".instifi/state", cwd),
    policyPath: resolvePath(input.policyPath ?? env.AGENT_POLICY_PATH ?? ".instifi/policy.json", cwd),
    runtimeConfigPath: resolvePath(input.runtimeConfigPath ?? env.AGENT_RUNTIME_CONFIG ?? ".instifi/runtime.json", cwd),
    httpTimeoutMs: optionalInteger(env.AGENT_HTTP_TIMEOUT_MS, "AGENT_HTTP_TIMEOUT_MS", 500, 120_000) ?? 8_000,
    maxActionsPerHour: optionalInteger(env.AGENT_MAX_ACTIONS_PER_HOUR, "AGENT_MAX_ACTIONS_PER_HOUR", 1, 10_000) ?? 30,
    pollIntervalSeconds: optionalInteger(env.AGENT_POLL_INTERVAL_SECONDS, "AGENT_POLL_INTERVAL_SECONDS", 1, 3_600) ?? 15,
    logLevel: parseLogLevel(env.AGENT_LOG_LEVEL),
    signer: loadSignerSource(env, cwd),
    hcsMirrorUrl: normalizeUrl(env.HCS_MIRROR_URL ?? DEFAULT_HCS_MIRROR_URL, "HCS_MIRROR_URL"),
    hcsMarketTopicId: optionalTopicId(env.HCS_MARKET_TOPIC_ID, "HCS_MARKET_TOPIC_ID"),
    hcsDecisionsTopicId: optionalTopicId(env.HCS_DECISIONS_TOPIC_ID, "HCS_DECISIONS_TOPIC_ID"),
  };
}

function loadModelConfig(env: Record<string, string | undefined>): ModelConfig | null {
  const baseUrl = env.MODEL_BASE_URL?.trim();
  const apiKey = env.MODEL_API_KEY?.trim();
  const name = env.MODEL_NAME?.trim();
  if (!baseUrl && !apiKey && !name) return null;
  if (!baseUrl || !apiKey || !name) {
    throw new ConfigError("MODEL_BASE_URL, MODEL_API_KEY and MODEL_NAME must be set together");
  }
  return {
    baseUrl,
    apiKey,
    name,
    timeoutMs: optionalInteger(env.MODEL_TIMEOUT_MS, "MODEL_TIMEOUT_MS", 1_000, 120_000) ?? 20_000,
  };
}

function loadSignerSource(env: Record<string, string | undefined>, cwd: string): SignerSource {
  const provider = (env.SIGNER_PROVIDER ?? "").trim().toLowerCase();
  const envKey = env.LENDER_AGENT_PRIVATE_KEY ?? env.AGENT_RUNTIME_KEY;
  const filePath = env.LENDER_AGENT_KEYSTORE ?? env.LENDER_AGENT_KEYSTORE_PATH ?? env.AGENT_RUNTIME_KEY_FILE;
  if (envKey && filePath) throw new ConfigError("provide exactly one runtime key source, not both");
  if (provider === "env") {
    if (!envKey) throw new ConfigError("SIGNER_PROVIDER=env requires LENDER_AGENT_PRIVATE_KEY");
    return { provider: "env", privateKey: parsePrivateKey(envKey) };
  }
  if (provider === "keystore" || provider === "file") {
    if (!filePath) throw new ConfigError("SIGNER_PROVIDER=keystore requires LENDER_AGENT_KEYSTORE");
    return { provider: "keystore", path: readKeyFilePath(filePath, cwd) };
  }
  if (provider) throw new ConfigError(`unsupported SIGNER_PROVIDER "${provider}"`);
  if (envKey) return { provider: "env", privateKey: parsePrivateKey(envKey) };
  if (filePath) return { provider: "keystore", path: readKeyFilePath(filePath, cwd) };
  // The standard workspace, written by `agent init`.
  const scaffoldKey = resolvePath(".instifi/runtime.key", cwd);
  if (existsSync(scaffoldKey)) return { provider: "keystore", path: readKeyFilePath(scaffoldKey, cwd) };
  throw new ConfigError(
    "no runtime key configured; run `pnpm agent init` or set LENDER_AGENT_PRIVATE_KEY / LENDER_AGENT_KEYSTORE",
  );
}

export function readKeyFile(path: string, cwd = process.cwd()): Hex {
  return parsePrivateKey(readFileSync(readKeyFilePath(path, cwd), "utf8").trim());
}

function readKeyFilePath(path: string, cwd: string): string {
  const resolved = resolvePath(path, cwd);
  let real: string;
  try {
    real = realpathSync(resolved);
  } catch {
    throw new ConfigError("runtime key file does not exist");
  }
  if (real !== resolved) throw new ConfigError("runtime key file must not be a symlink");
  const stat = lstatSync(real);
  if (!stat.isFile()) throw new ConfigError("runtime key must be a regular file");
  if ((stat.mode & 0o077) !== 0) throw new ConfigError("runtime key file permissions must be 0600");
  if (stat.size > 256) throw new ConfigError("runtime key file is too large");
  return real;
}

function parsePrivateKey(value: string): Hex {
  const trimmed = value.trim();
  if (!PRIVATE_KEY_RE.test(trimmed)) throw new ConfigError("runtime private key must be 0x-prefixed 32-byte hex");
  return trimmed.toLowerCase() as Hex;
}

export function requireRpc(config: AgentConfig): { rpcUrl: string; chainId: number; registry: Address } {
  if (!config.rpcUrl) throw new ConfigError("INSTIFI_RPC_URL is required for signing modes");
  if (config.chainId === null) throw new ConfigError("INSTIFI_CHAIN_ID is required for signing modes");
  if (!config.registry) throw new ConfigError("INSTIFI_REGISTRY_ADDRESS is required for signing modes");
  return { rpcUrl: config.rpcUrl, chainId: config.chainId, registry: config.registry };
}

export function requireMarketplace(config: AgentConfig): Address {
  if (!config.marketplace) throw new ConfigError("INSTIFI_MARKETPLACE_ADDRESS is required for signing modes");
  return config.marketplace;
}

export function ensureKeySeparation(input: { runtime: Address; operator?: Address | null; vault?: Address | null }): void {
  const runtime = input.runtime.toLowerCase();
  if (input.operator && input.operator.toLowerCase() === runtime) {
    throw new ConfigError("runtime address must differ from the operator address");
  }
  if (input.vault && input.vault.toLowerCase() === runtime) {
    throw new ConfigError("runtime address must differ from the vault address");
  }
}

function normalizeUrl(value: string | undefined, name: string): string {
  if (!value || value.trim().length === 0) throw new ConfigError(`${name} is required`);
  let parsed: URL;
  try {
    parsed = new URL(value.trim());
  } catch {
    throw new ConfigError(`${name} must be a valid URL`);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new ConfigError(`${name} must use https`);
  if (parsed.protocol === "http:" && !isLoopback(parsed.hostname)) {
    throw new ConfigError(`${name} must use https except on loopback`);
  }
  if (parsed.username || parsed.password) throw new ConfigError(`${name} must not embed credentials`);
  return parsed.toString().replace(/\/+$/, "");
}

const optionalUrl = (value: string | undefined, name: string): string | null =>
  !value || value.trim().length === 0 ? null : normalizeUrl(value, name);
export function isLoopback(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
}

export function isSafeHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || (url.protocol === "http:" && isLoopback(url.hostname));
  } catch {
    return false;
  }
}

function optionalAddress(value: string | undefined, name: string): Address | null {
  if (!value || value.trim().length === 0) return null;
  const trimmed = value.trim();
  if (!ADDRESS_RE.test(trimmed)) throw new ConfigError(`${name} must be a 20-byte hex address`);
  return trimmed.toLowerCase() as Address;
}

function optionalTopicId(value: string | undefined, name: string): string | null {
  if (!value || value.trim().length === 0) return null;
  const trimmed = value.trim();
  if (!TOPIC_ID_RE.test(trimmed)) throw new ConfigError(`${name} must be a Hedera topic id like 0.0.12345`);
  return trimmed;
}

function optionalInteger(value: string | number | undefined, name: string, min: number, max: number): number | null {
  if (value === undefined || value === "") return null;
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new ConfigError(`${name} must be an integer in [${min}, ${max}]`);
  }
  return parsed;
}

function parseLogLevel(value: string | undefined): LogLevel {
  if (!value) return "info";
  if (value === "debug" || value === "info" || value === "warn" || value === "error") return value;
  throw new ConfigError("AGENT_LOG_LEVEL must be debug, info, warn, or error");
}

function resolvePath(path: string, cwd = process.cwd()): string {
  const expanded = path.startsWith("~") ? path.replace(/^~/, homedir()) : path;
  return resolve(cwd, expanded);
}
