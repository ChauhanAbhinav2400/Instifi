import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { getAddress, isAddress, type Address } from "viem";
import type { Manifest } from "../../packages/chain/src/index.ts";

dotenv.config({ path: path.resolve(process.cwd(), ".env") });

export const REPO_ROOT = process.cwd();
export const CONTRACTS_DIR = path.join(REPO_ROOT, "contracts");
// Overridable so a throwaway stack (e2e) does not archive the developer's
// deployments/local.json.
export const DEPLOYMENTS_DIR = process.env.INSTIFI_DEPLOYMENTS_DIR
  ? path.resolve(REPO_ROOT, process.env.INSTIFI_DEPLOYMENTS_DIR)
  : path.join(REPO_ROOT, "deployments");

export type NetworkKey = "local" | "hedera-testnet";

export type NetworkConfig = {
  key: NetworkKey;
  manifest: Manifest["network"];
  chainId: number;
  rpcUrl: string;
  manifestPath: string;
  progressPath: string;
};

export const DEFAULT_ANVIL_PORT = Number(process.env.ANVIL_PORT ?? 8545);
export const DEFAULT_ANVIL_RPC_URL =
  process.env.ANVIL_RPC_URL ?? `http://127.0.0.1:${DEFAULT_ANVIL_PORT}`;
export const DEFAULT_ANVIL_MNEMONIC =
  process.env.ANVIL_MNEMONIC ?? "test test test test test test test test test test test junk";

export function networkConfig(key: NetworkKey): NetworkConfig {
  if (key === "local") {
    return {
      key,
      manifest: "anvil-test",
      chainId: 31337,
      rpcUrl: DEFAULT_ANVIL_RPC_URL,
      manifestPath: path.join(DEPLOYMENTS_DIR, "local.json"),
      progressPath: path.join(DEPLOYMENTS_DIR, "local.progress.json"),
    };
  }

  const rpcUrl = process.env.HEDERA_RPC_URL?.trim();
  if (!rpcUrl) throw new Error("missing_env: HEDERA_RPC_URL is required for hedera-testnet");

  return {
    key,
    manifest: "hedera-testnet",
    chainId: 296,
    rpcUrl,
    manifestPath: path.join(DEPLOYMENTS_DIR, "hedera-testnet.json"),
    progressPath: path.join(DEPLOYMENTS_DIR, "hedera-testnet.progress.json"),
  };
}

export function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

export function readJson<T>(file: string): T {
  return JSON.parse(fs.readFileSync(file, "utf8")) as T;
}

export function writeJson(file: string, value: unknown): void {
  ensureDir(path.dirname(file));
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o644 });
  fs.renameSync(tmp, file);
}

export function exists(file: string): boolean {
  return fs.existsSync(file);
}

export function timestampSlug(date = new Date()): string {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

/**
 * Moves an existing manifest/progress pair into deployments/archive/<stamp>/
 * instead of deleting it. Only local (anvil-test) runs may use this.
 */
export function archiveDeploymentEvidence(cfg: NetworkConfig): string | null {
  const files = [cfg.manifestPath, cfg.progressPath].filter(exists);
  if (files.length === 0) return null;

  const dir = path.join(DEPLOYMENTS_DIR, "archive", timestampSlug());
  ensureDir(dir);
  for (const file of files) fs.renameSync(file, path.join(dir, path.basename(file)));
  return dir;
}

export function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value || isPlaceholder(value)) {
    throw new Error(`missing_env: ${name} is required and must not be a placeholder`);
  }
  return value;
}

export function optionalEnv(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value && !isPlaceholder(value) ? value : undefined;
}

export function isPlaceholder(value: string): boolean {
  return (
    value.length === 0 ||
    /SI_SECRET_/i.test(value) ||
    /^<.*>$/.test(value) ||
    /^(TODO|TBD|CHANGEME|EXAMPLE|PENDING)$/i.test(value) ||
    /^0x0{40}$/i.test(value) ||
    /^0{64}$/i.test(value)
  );
}

export function requirePrivateKey(name: string): `0x${string}` {
  const value = requireEnv(name);
  const normalized = (value.startsWith("0x") ? value.slice(2) : value).toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(normalized)) {
    throw new Error(`invalid_env: ${name} must be a 32-byte hex private key`);
  }
  return `0x${normalized}`;
}

export function requireAddress(name: string): Address {
  const value = requireEnv(name);
  if (!isAddress(value)) throw new Error(`invalid_env: ${name} is not an EVM address`);
  return getAddress(value);
}

export function parseNetworkArg(value: string | undefined): NetworkKey {
  if (!value || value === "local" || value === "anvil" || value === "anvil-test") return "local";
  if (value === "testnet" || value === "hedera-testnet") return "hedera-testnet";
  throw new Error(`unknown_network: ${value} (expected local or hedera-testnet)`);
}

export function isMain(metaUrl: string): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return path.resolve(entry) === fileURLToPath(metaUrl);
}

export function fail(error: unknown): never {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`error: ${message}`);
  process.exit(1);
}