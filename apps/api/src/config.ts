import fs from "node:fs";
import path from "node:path";
import { PROTOCOL_VERSION } from "../../../packages/protocol/src/index.ts";
import type { Address } from "./types.ts";

export type Network = "hedera-testnet" | "anvil-test";

export interface ScheduleConfig {
  intervalSeconds: number;
  graceSeconds: number;
  liquidationThresholdBps: number;
  maxInstallments: 36;
}

export interface OracleConfig {
  kind: "chainlink" | "simulation";
  source: string;
  maxAgeSeconds: number;
  address: Address;
  contractName: "ChainlinkOracleAdapter" | "FixedPriceOracle";
}

export interface Capabilities {
  hts: boolean;
  hcs: boolean;
  ens: boolean;
  x402: boolean;
  chainlink: boolean;
  postgres: boolean;
  model: boolean;
}

export interface ApiConfig {
  network: Network;
  chainId: number;
  rpcUrl: string | null;
  manifestPath: string;
  manifestError: string | null;
  /** First block of the deployment, so the event indexer can backfill. */
  deploymentBlock: string | null;
  contracts: Record<string, Address>;
  loanAsset: {
    symbol: "iUSDC";
    decimals: 6;
    kind: "hts" | "local-mock";
    tokenId: string | null;
    address: Address;
  };
  collateralAsset: { symbol: "tWETH"; decimals: 18; address: Address };
  oracle: OracleConfig;
  topics: { market: string; decisions: string; economics: string } | null;
  schedule: ScheduleConfig;
  publicOrigin: string;
  apiBase: string;
  corsOrigins: string[];
  capabilities: Capabilities;
  missingCapabilities: string[];
  ensEnabled: boolean;
}

export const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as Address;

const isAddress = (value: unknown): value is Address =>
  typeof value === "string" && /^0x[0-9a-fA-F]{40}$/.test(value);

const numberFromEnv = (value: string | undefined, fallback: number): number => {
  if (!value) return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

const firstAddress = (...values: Array<string | undefined>): Address | null => {
  for (const value of values) if (isAddress(value)) return value;
  return null;
};

interface ManifestShape {
  network?: string;
  chainId?: number;
  rpcUrl?: string;
  deploymentBlock?: string;
  contracts?: Record<string, string>;
  loanAsset?: { symbol?: string; decimals?: number; kind?: string; tokenId?: string; address?: string };
  oracle?: { kind?: string; feed?: string; maxAge?: number; source?: string; address?: string };
  topics?: { market?: string; decisions?: string; economics?: string };
  schedule?: { intervalSeconds?: number; graceSeconds?: number };
}

const positive = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;

export interface LoadConfigOptions {
  env?: NodeJS.ProcessEnv;
  /** Stored capability, resolved after the store exists. */
  postgres?: boolean;
}

export function loadConfig(options: LoadConfigOptions = {}): ApiConfig {
  const env = options.env ?? process.env;
  const manifestPath = env.DEPLOYMENT_MANIFEST ?? "deployments/local.json";
  const apiBase = (env.PUBLIC_API_BASE_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
  const publicOrigin = (env.PUBLIC_WEB_URL ?? "http://127.0.0.1:5200").replace(/\/$/, "");
  const corsOrigins = (env.CORS_ORIGINS ?? "http://127.0.0.1:5200,http://localhost:5200")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);

  let manifest: ManifestShape | null = null;
  let manifestError: string | null = null;
  try {
    const resolved = path.resolve(process.cwd(), manifestPath);
    if (!fs.existsSync(resolved)) {
      manifestError = `Deployment manifest not found at ${manifestPath}.`;
    } else {
      manifest = JSON.parse(fs.readFileSync(resolved, "utf8")) as ManifestShape;
    }
  } catch (error) {
    manifestError = `Deployment manifest could not be read: ${(error as Error).message}`;
  }

  const network: Network =
    (manifest?.network as Network | undefined) ??
    (env.INSTIFI_NETWORK === "hedera-testnet" ? "hedera-testnet" : "anvil-test");
  const chainId = Number(manifest?.chainId ?? env.INSTIFI_CHAIN_ID ?? (network === "hedera-testnet" ? 296 : 31337));
  const rpcUrl = manifest?.rpcUrl ?? (env.HEDERA_RPC_URL || env.ANVIL_RPC_URL || null);

  const rawContracts = manifest?.contracts ?? {};
  const contracts: Record<string, Address> = {};
  for (const [name, value] of Object.entries(rawContracts)) {
    if (isAddress(value)) contracts[name] = value;
  }

  const loanAssetKind = manifest?.loanAsset?.kind === "hts" ? "hts" : "local-mock";
  const loanTokenAddress =
    firstAddress(rawContracts.LoanToken, manifest?.loanAsset?.address, rawContracts.iUSDC) ?? ZERO_ADDRESS;
  const collateralTokenAddress =
    firstAddress(rawContracts.CollateralToken, rawContracts.tWETH) ?? ZERO_ADDRESS;

  const oracleKind = manifest?.oracle?.kind === "chainlink" ? "chainlink" : "simulation";
  const oracleAddress =
    firstAddress(
      rawContracts.PriceOracle,
      rawContracts.Oracle,
      manifest?.oracle?.address,
      manifest?.oracle?.feed,
    ) ?? ZERO_ADDRESS;

  const topics = (() => {
    const topics = manifest?.topics;
    if (!topics) return null;
    const { market, decisions, economics } = topics;
    if (!market && !decisions && !economics) return null;
    return {
      market: market ?? "",
      decisions: decisions ?? "",
      economics: economics ?? "",
    };
  })();

  const ensEnabled = env.ENS_ENABLED === "1";
  const capabilities: Capabilities = {
    hts: loanAssetKind === "hts",
    hcs: topics !== null,
    ens: ensEnabled,
    x402: env.X402_ENABLED === "1",
    chainlink: oracleKind === "chainlink",
    postgres: options.postgres === true,
    model: env.MODEL_ENABLED === "1",
  };

  const requiredContracts = [
    "CreditMarketplace",
    "InstallmentLoan",
    "LenderAgentRegistry",
    "CollateralToken",
    "CollateralEscrow",
  ];
  if (manifest && !manifestError) {
    const missing = requiredContracts.filter((name) => !contracts[name]);
    if (missing.length > 0) {
      manifestError = `Manifest is missing contract addresses: ${missing.join(", ")}.`;
    }
  }

  return {
    network,
    chainId,
    rpcUrl,
    manifestPath,
    manifestError,
    deploymentBlock: manifest?.deploymentBlock ?? null,
    contracts,
    loanAsset: {
      symbol: "iUSDC",
      decimals: 6,
      kind: loanAssetKind,
      tokenId: manifest?.loanAsset?.tokenId ?? null,
      address: loanTokenAddress,
    },
    collateralAsset: {
      symbol: "tWETH",
      decimals: 18,
      address: collateralTokenAddress,
    },
    oracle: {
      kind: oracleKind,
      source: manifest?.oracle?.source ?? "instifi-test-oracle",
      maxAgeSeconds: manifest?.oracle?.maxAge ?? numberFromEnv(env.ORACLE_MAX_AGE_SECONDS, 86_400),
      address: oracleAddress,
      contractName: oracleKind === "chainlink" ? "ChainlinkOracleAdapter" : "FixedPriceOracle",
    },
    topics,
    schedule: {
      // Env overrides, then the schedule deploy.ts recorded in the manifest,
      // then the 30-day / 3-day testnet defaults.
      intervalSeconds: numberFromEnv(
        env.LOAN_INTERVAL_SECONDS,
        positive(manifest?.schedule?.intervalSeconds) ?? 2_592_000,
      ),
      graceSeconds: numberFromEnv(
        env.LOAN_GRACE_SECONDS,
        positive(manifest?.schedule?.graceSeconds) ?? 259_200,
      ),
      liquidationThresholdBps: numberFromEnv(env.LIQUIDATION_THRESHOLD_BPS, 8_500),
      maxInstallments: 36,
    },
    publicOrigin,
    apiBase,
    corsOrigins,
    capabilities,
    missingCapabilities: Object.entries(capabilities)
      .filter(([, enabled]) => !enabled)
      .map(([name]) => name),
    ensEnabled,
  };
}

export function configWithStoreCapability(config: ApiConfig, postgres: boolean): ApiConfig {
  const capabilities = { ...config.capabilities, postgres };
  return {
    ...config,
    capabilities,
    missingCapabilities: Object.entries(capabilities)
      .filter(([, enabled]) => !enabled)
      .map(([name]) => name),
  };
}

export { PROTOCOL_VERSION };