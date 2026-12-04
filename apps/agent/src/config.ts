import { chmodSync, lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import type { Address, Hex } from "./types.ts";
import type { LogLevel } from "./log.ts";

export type SignerSource =
  | { provider: "env"; privateKey: Hex }
  | { provider: "keystore"; path: string };

export type AgentConfig = {
  apiUrl: string;
  mcpUrl: string;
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
};

export type ConfigInput = {
  env?: Record<string, string | undefined>;
  cwd?: string;
  policyPath?: string;
  runtimeConfigPath?: string;
  stateDir?: string;
  apiUrl?: string;
  mcpUrl?: string;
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
const PRIVATE_KEY_RE = new RegExp("^0x[0-9a-fA-F]{64}$");

export function loadConfig(input: ConfigInput = {}): AgentConfig {
  const env = input.env ?? process.env;
  const cwd = input.cwd ?? process.cwd();

  const apiUrl = normalizeUrl(
    input.apiUrl ?? env.INSTIFI_API_URL ?? env.PUBLIC_API_BASE_URL ?? env.API_BASE_URL,
    "INSTIFI_API_URL",
  );
  const mcpUrl = normalizeUrl(
    input.mcpUrl ?? env.INSTIFI_MCP_URL ?? `${apiUrl}/mcp`,
    "INSTIFI_MCP_URL",
  );
  const rpcUrl = normalizeOptionalUrl(
    input.rpcUrl ?? env.INSTIFI_RPC_URL ?? env.HEDERA_RPC_URL,
    "INSTIFI_RPC_URL",
  );
  const chainId = parseOptionalInteger(
    input.chainId ?? env.INSTIFI_CHAIN_ID ?? env.CHAIN_ID,
    "INSTIFI_CHAIN_ID",
    1,
    2 ** 31 - 1,
  );
  const registry = parseOptionalAddress(
    input.registry ?? env.INSTIFI_REGISTRY_ADDRESS ?? env.REGISTRY_ADDRESS,
    "INSTIFI_REGISTRY_ADDRESS",
  );
  const marketplace = parseOptionalAddress(
    input.marketplace ?? env.INSTIFI_MARKETPLACE_ADDRESS ?? env.MARKETPLACE_ADDRESS,
    "INSTIFI_MARKETPLACE_ADDRESS",
  );
  const oracle = parseOptionalAddress(
    input.oracle ?? env.INSTIFI_ORACLE_ADDRESS ?? env.ORACLE_ADDRESS,
    "INSTIFI_ORACLE_ADDRESS",
  );

  const stateDir = resolvePath(input.stateDir ?? env.AGENT_STATE_DIR ?? ".runtime", cwd);
  const policyPath = resolvePath(
    input.policyPath ?? env.AGENT_POLICY_PATH ?? "./policy.json",
    cwd,
  );
  const runtimeConfigPath = resolvePath(
    input.runtimeConfigPath ?? env.AGENT_RUNTIME_CONFIG ?? "./runtime.json",
    cwd,
  );

  const httpTimeoutMs = parseOptionalInteger(env.AGENT_HTTP_TIMEOUT_MS, "AGENT_HTTP_TIMEOUT_MS", 500, 120_000) ?? 8_000;
  const maxActionsPerHour =
    parseOptionalInteger(env.AGENT_MAX_ACTIONS_PER_HOUR, "AGENT_MAX_ACTIONS_PER_HOUR", 1, 10_000) ?? 30;
  const pollIntervalSeconds =
    parseOptionalInteger(env.AGENT_POLL_INTERVAL_SECONDS, "AGENT_POLL_INTERVAL_SECONDS", 1, 3600) ?? 15;
  const logLevel = parseLogLevel(env.AGENT_LOG_LEVEL);

  return {
    apiUrl,
    mcpUrl,
    rpcUrl,
    chainId,
    registry,
    marketplace,
    oracle,
    stateDir,
    policyPath,
    runtimeConfigPath,
    httpTimeoutMs,
    maxActionsPerHour,
    pollIntervalSeconds,
    logLevel,
    signer: loadSignerSource(env, cwd),
  };
}

export function loadSignerSource(
  env: Record<string, string | undefined>,
  cwd: string,
): SignerSource {
  const provider = (env.SIGNER_PROVIDER ?? "").trim().toLowerCase();
  const envKey = env.LENDER_AGENT_PRIVATE_KEY ?? env.AGENT_RUNTIME_KEY;
  const filePath =
    env.LENDER_AGENT_KEYSTORE ??
    env.LENDER_AGENT_KEYSTORE_PATH ??
    env.AGENT_RUNTIME_KEY_FILE;

  if (envKey && filePath) {
    throw new ConfigError("provide exactly one runtime key source, not both");
  }

  if (provider === "env") {
    if (!envKey) throw new ConfigError("SIGNER_PROVIDER=env requires LENDER_AGENT_PRIVATE_KEY");
    return { provider: "env", privateKey: parsePrivateKey(envKey) };
  }

  if (provider === "keystore" || provider === "file") {
    if (!filePath) {
      throw new ConfigError("SIGNER_PROVIDER=keystore requires LENDER_AGENT_KEYSTORE");
    }
    return { provider: "keystore", path: readKeyFilePath(filePath, cwd) };
  }

  if (provider) {
    throw new ConfigError(`unsupported SIGNER_PROVIDER "${provider}"`);
  }

  if (envKey) return { provider: "env", privateKey: parsePrivateKey(envKey) };
  if (filePath) return { provider: "keystore", path: readKeyFilePath(filePath, cwd) };

  throw new ConfigError("no runtime key configured; set LENDER_AGENT_PRIVATE_KEY or LENDER_AGENT_KEYSTORE");
}

export function parsePrivateKey(value: string): Hex {
  const trimmed = value.trim();
  if (!PRIVATE_KEY_RE.test(trimmed)) {
    throw new ConfigError("runtime private key must be 0x-prefixed 32-byte hex");
  }
  return trimmed.toLowerCase() as Hex;
}

export function readKeyFile(path: string, cwd = process.cwd()): Hex {
  const resolved = readKeyFilePath(path, cwd);
  const material = readFileSync(resolved, "utf8").trim();
  return parsePrivateKey(material);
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
  if ((stat.mode & 0o077) !== 0) {
    throw new ConfigError("runtime key file permissions must be 0600");
  }
  if (stat.size > 256) throw new ConfigError("runtime key file is too large");
  return real;
}

export function requireRpc(config: AgentConfig): { rpcUrl: string; chainId: number; registry: Address } {
  if (!config.rpcUrl) throw new ConfigError("INSTIFI_RPC_URL is required for signing modes");
  if (config.chainId === null) throw new ConfigError("INSTIFI_CHAIN_ID is required for signing modes");
  if (!config.registry) throw new ConfigError("INSTIFI_REGISTRY_ADDRESS is required for signing modes");
  return { rpcUrl: config.rpcUrl, chainId: config.chainId, registry: config.registry };
}

export function requireMarketplace(config: AgentConfig): Address {
  if (!config.marketplace) {
    throw new ConfigError("INSTIFI_MARKETPLACE_ADDRESS is required for signing modes");
  }
  return config.marketplace;
}

export function ensureKeySeparation(input: {
  runtime: Address;
  operator?: Address | null;
  vault?: Address | null;
}): void {
  const runtime = input.runtime.toLowerCase();
  if (input.operator && input.operator.toLowerCase() === runtime) {
    throw new ConfigError("runtime address must differ from the operator address");
  }
  if (input.vault && input.vault.toLowerCase() === runtime) {
    throw new ConfigError("runtime address must differ from the vault address");
  }
}

export function normalizeUrl(value: string | undefined, name: string): string {
  if (!value || value.trim().length === 0) {
    throw new ConfigError(`${name} is required`);
  }
  const raw = value.trim();
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new ConfigError(`${name} must be a valid URL`);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new ConfigError(`${name} must use https`);
  }
  if (parsed.protocol === "http:" && !isLoopback(parsed.hostname)) {
    throw new ConfigError(`${name} must use https except on loopback`);
  }
  if (parsed.username || parsed.password) {
    throw new ConfigError(`${name} must not embed credentials`);
  }
  return parsed.toString().replace(/\/+$/, "");
}

function normalizeOptionalUrl(value: string | undefined, name: string): string | null {
  if (!value || value.trim().length === 0) return null;
  return normalizeUrl(value, name);
}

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

export function parseOptionalAddress(value: string | undefined, name: string): Address | null {
  if (!value || value.trim().length === 0) return null;
  const trimmed = value.trim();
  if (!ADDRESS_RE.test(trimmed)) throw new ConfigError(`${name} must be a 20-byte hex address`);
  return trimmed.toLowerCase() as Address;
}

export function parseOptionalInteger(
  value: string | number | undefined,
  name: string,
  min: number,
  max: number,
): number | null {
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

export function resolvePath(path: string, cwd = process.cwd()): string {
  const expanded = path.startsWith("~") ? path.replace(/^~/, homedir()) : path;
  return resolve(cwd, expanded);
}

export function ensurePrivateFile(path: string): void {
  // Best effort for files we create. Existing key files are validated stricter.
  try {
    chmodSync(path, 0o600);
  } catch {
    // Ignore: the caller may be on a filesystem without chmod support.
  }
}

export function statMode(path: string): number {
  return statSync(path).mode & 0o777;
}