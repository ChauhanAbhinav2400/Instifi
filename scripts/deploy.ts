import fs from "node:fs";
import {
  encodeDeployData,
  getAddress,
  type Address,
  type Hex,
} from "viem";
import { mnemonicToAccount, privateKeyToAccount } from "viem/accounts";
import { artifact, clients, read, type Manifest } from "../packages/chain/src/index.ts";
import {
  DEFAULT_ANVIL_MNEMONIC,
  archiveDeploymentEvidence,
  exists,
  fail,
  isMain,
  isPlaceholder,
  networkConfig,
  parseNetworkArg,
  readJson,
  requireAddress,
  requireEnv,
  requirePrivateKey,
  timestampSlug,
  writeJson,
  type NetworkConfig,
  type NetworkKey,
} from "./lib/common.ts";

// Local demo: an installment every five minutes and a one-minute grace, so
// an overdue payment can be tested without warping time.
const LOCAL_INTERVAL = 300n;
const LOCAL_GRACE = 60n;
// The local FixedPriceOracle never updates on its own, so a 1h maxAge made
// offers and accepts revert an hour into a session. Local only: 1 year.
const LOCAL_ORACLE_MAX_AGE = 365 * 24 * 60 * 60;
const TESTNET_INTERVAL = 30n * 24n * 60n * 60n;
const TESTNET_GRACE = 3n * 24n * 60n * 60n;
const MAX_LTV_BPS = 8000;
const HAIRCUT_BPS = 1000;
const LOCAL_PRICE_6 = 3000n * 1_000_000n;
const LOCAL_POOL_FUNDING = 50_000n * 10n ** 6n;

const ERC20_ABI = [
  { type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{ type: "uint8" }] },
  { type: "function", name: "symbol", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ type: "address" }], outputs: [{ type: "uint256" }] },
] as const;

const AGGREGATOR_V3_ABI = [
  { type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{ type: "uint8" }] },
  { type: "function", name: "description", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
  {
    type: "function",
    name: "latestRoundData",
    stateMutability: "view",
    inputs: [],
    outputs: [
      { type: "uint80", name: "roundId" },
      { type: "int256", name: "answer" },
      { type: "uint256", name: "startedAt" },
      { type: "uint256", name: "updatedAt" },
      { type: "uint80", name: "answeredInRound" },
    ],
  },
] as const;

type ProgressStatus = "AWAITING_RECEIPT" | "IN_PROGRESS" | "COMPLETE" | "FAILED";

type Progress = {
  schemaVersion: "instifi.deploy-progress";
  network: string;
  chainId: number;
  state: "STARTED" | "IN_PROGRESS" | "COMPLETE" | "FAILED";
  startedAt: string;
  updatedAt: string;
  deploymentBlock: string;
  aliases: Record<string, { status: ProgressStatus; hash?: Hex; address?: Address }>;
  error?: string;
};

type HtsSidecar = {
  schemaVersion: string;
  chainId: number;
  symbol: string;
  decimals: number;
  tokenId: string;
  evmAddress: string;
  treasury?: string;
  initialSupply?: string;
  transactionId?: string;
};

type HcsSidecar = {
  schemaVersion: string;
  chainId: number;
  publisher: Address;
  topics: { market?: string; decisions?: string; economics?: string };
};

type Ctx = {
  cfg: NetworkConfig;
  manifest: Manifest;
  publicClient: any;
  walletClient: any;
  account: any;
  progress: Progress;
};

export type DeployResult = {
  manifest: Manifest;
  manifestPath: string;
  progressPath: string;
};

function now(): string {
  return new Date().toISOString();
}

function localAccount(index: number) {
  return mnemonicToAccount(DEFAULT_ANVIL_MNEMONIC, { addressIndex: index });
}

function deployerAccount(cfg: NetworkConfig) {
  if (cfg.key === "local") return localAccount(0);
  const key = requirePrivateKey("HEDERA_DEPLOYER_PRIVATE_KEY");
  return privateKeyToAccount(key);
}

function writeProgress(ctx: Ctx): void {
  ctx.progress.updatedAt = now();
  writeJson(ctx.cfg.progressPath, ctx.progress);
}

function setAlias(ctx: Ctx, alias: string, status: ProgressStatus, hash?: Hex, address?: Address) {
  ctx.progress.aliases[alias] = {
    status,
    ...(hash ? { hash } : {}),
    ...(address ? { address } : {}),
  };
  writeProgress(ctx);
}

async function deployOne(
  ctx: Ctx,
  alias: string,
  artifactName: string,
  args: readonly unknown[],
): Promise<{ address: Address; hash: Hex }> {
  const compiled = artifact(artifactName);
  if (!compiled.bytecode?.object || compiled.bytecode.object === "0x") {
    throw new Error(`bytecode_missing: ${artifactName} has no deployable bytecode`);
  }

  setAlias(ctx, alias, "AWAITING_RECEIPT");

  let gas: bigint | undefined;
  try {
    const data = encodeDeployData({
      abi: compiled.abi as any,
      bytecode: compiled.bytecode.object,
      args: args as any,
    });
    const estimate = await ctx.publicClient.estimateGas({ account: ctx.account, data });
    gas = (estimate * 13n) / 10n;
  } catch {
    // Hedera's eth_estimateGas can be unreliable for contract creation.
    // Fall back to an explicit limit instead of dropping the field.
    gas = 8_000_000n;
  }

  const hash = await ctx.walletClient.deployContract({
    account: ctx.account,
    chain: ctx.walletClient.chain,
    abi: compiled.abi as any,
    bytecode: compiled.bytecode.object,
    args: args as any,
    ...(gas ? { gas } : {}),
  });

  setAlias(ctx, alias, "IN_PROGRESS", hash);

  const receipt = await ctx.publicClient.waitForTransactionReceipt({
    hash,
    timeout: 180_000,
    pollingInterval: 500,
  });
  if (receipt.status !== "success") throw new Error(`${alias} deployment reverted (tx ${hash})`);
  if (!receipt.contractAddress) throw new Error(`${alias} deployment returned no contract address`);

  const address = getAddress(receipt.contractAddress);
  setAlias(ctx, alias, "COMPLETE", hash, address);
  console.log(`deploy: ${alias} ${address} tx=${hash}`);
  return { address, hash };
}

async function send(
  ctx: Ctx,
  artifactName: string,
  address: Address,
  fn: string,
  args: readonly unknown[] = [],
): Promise<Hex> {
  const compiled = artifact(artifactName);
  const { request } = await ctx.publicClient.simulateContract({
    account: ctx.account,
    address,
    abi: compiled.abi as any,
    functionName: fn,
    args: args as any,
  } as any);
  const estimate = await ctx.publicClient
    .estimateContractGas({
      account: ctx.account,
      address,
      abi: compiled.abi as any,
      functionName: fn,
      args: args as any,
    } as any)
    .catch(() => 3_000_000n);
  const hash = await ctx.walletClient.writeContract({
    ...request,
    account: ctx.account,
    gas: (estimate * 13n) / 10n,
  } as any);
  const receipt = await ctx.publicClient.waitForTransactionReceipt({
    hash,
    timeout: 180_000,
    pollingInterval: 500,
  });
  if (receipt.status !== "success") throw new Error(`${fn} reverted (tx ${hash})`);
  return hash;
}

async function assertChain(ctx: Ctx): Promise<void> {
  const actual = await ctx.publicClient.getChainId();
  if (actual !== ctx.cfg.chainId) {
    throw new Error(
      `wrong deployment network: RPC is chain ${actual}, expected ${ctx.cfg.chainId} (${ctx.cfg.key})`,
    );
  }
}

async function preflightFeed(ctx: Ctx, feed: Address): Promise<{ maxAge: number; description: string }> {
  const code = await ctx.publicClient.getCode({ address: feed });
  if (!code || code === "0x") throw new Error(`oracle_mismatch: no code at feed ${feed}`);

  const maxAgeRaw = requireEnv("ORACLE_MAX_AGE_SECONDS");
  const maxAge = Number(maxAgeRaw);
  if (!Number.isInteger(maxAge) || maxAge < 1 || maxAge > 86400) {
    throw new Error(`invalid_env: ORACLE_MAX_AGE_SECONDS must be an integer in 1..86400`);
  }

  const [description, decimals, round] = await Promise.all([
    ctx.publicClient.readContract({ address: feed, abi: AGGREGATOR_V3_ABI, functionName: "description" }),
    ctx.publicClient.readContract({ address: feed, abi: AGGREGATOR_V3_ABI, functionName: "decimals" }),
    ctx.publicClient.readContract({ address: feed, abi: AGGREGATOR_V3_ABI, functionName: "latestRoundData" }),
  ]);

  const [roundId, answer, startedAt, updatedAt, answeredInRound] = round as [
    bigint,
    bigint,
    bigint,
    bigint,
    bigint,
  ];

  if (String(description).replace(/\s/g, "") !== "ETH/USD") {
    throw new Error(`ETH/USD feed preflight failed: description() returned "${description}"`);
  }
  if (Number(decimals) < 1 || Number(decimals) > 18) {
    throw new Error(`ETH/USD feed preflight failed: unsupported decimals ${decimals}`);
  }
  if (answer <= 0n) throw new Error(`ETH/USD feed preflight failed: non-positive answer ${answer}`);
  if (updatedAt === 0n || startedAt === 0n) {
    throw new Error("ETH/USD feed preflight failed: round has no timestamps");
  }
  if (answeredInRound < roundId) {
    throw new Error("ETH/USD feed preflight failed: answeredInRound is behind roundId");
  }

  const age = BigInt(Math.floor(Date.now() / 1000)) - updatedAt;
  if (age < 0n || age > BigInt(maxAge)) {
    throw new Error(`ETH/USD feed preflight failed: round is stale (age ${age}s, max ${maxAge}s)`);
  }

  return { maxAge, description: String(description) };
}

function readHtsSidecar(): HtsSidecar & { evmAddress: Address } {
  const file = "deployments/hts-testnet.json";
  if (!exists(file)) {
    throw new Error(`missing_evidence: ${file} is required (run the HTS asset script first)`);
  }
  const sidecar = readJson<HtsSidecar>(file);
  if (sidecar.chainId !== 296) throw new Error(`token_mismatch: ${file} chainId is not 296`);
  if (sidecar.symbol !== "iUSDC") throw new Error(`token_mismatch: ${file} symbol is not iUSDC`);
  if (sidecar.decimals !== 6) throw new Error(`decimals_mismatch: ${file} iUSDC is not 6 decimals`);
  if (!/^0\.0\.\d+$/.test(sidecar.tokenId ?? "")) {
    throw new Error(`token_mismatch: ${file} has no valid tokenId`);
  }
  if (!sidecar.evmAddress || isPlaceholder(sidecar.evmAddress)) {
    throw new Error(`token_mismatch: ${file} has no EVM address`);
  }
  return { ...sidecar, evmAddress: getAddress(sidecar.evmAddress) };
}

function readHcsSidecar(publisherEnv: Address): HcsSidecar & {
  topics: { market: string; decisions: string; economics: string };
} {
  const file = "deployments/hcs-testnet.json";
  if (!exists(file)) {
    throw new Error(`missing_evidence: ${file} is required (run the HCS topic script first)`);
  }
  const sidecar = readJson<HcsSidecar>(file);
  if (sidecar.chainId !== 296) throw new Error(`topic_mismatch: ${file} chainId is not 296`);
  if (!sidecar.publisher || getAddress(sidecar.publisher) !== publisherEnv) {
    throw new Error(`topic_mismatch: ${file} publisher does not match HCS_RELAY_SIGNER_ADDRESS`);
  }
  for (const role of ["market", "decisions", "economics"] as const) {
    if (!/^0\.0\.\d+$/.test(sidecar.topics?.[role] ?? "")) {
      throw new Error(`topic_mismatch: ${file} is missing a valid ${role} topic`);
    }
  }
  return sidecar as HcsSidecar & { topics: { market: string; decisions: string; economics: string } };
}

async function assertToken(
  ctx: Ctx,
  address: Address,
  expectedSymbol: string,
  expectedDecimals: number,
): Promise<void> {
  const code = await ctx.publicClient.getCode({ address });
  if (!code || code === "0x") throw new Error(`token_mismatch: no code at ${address}`);

  const [symbol, decimals] = await Promise.all([
    ctx.publicClient.readContract({ address, abi: ERC20_ABI, functionName: "symbol" }),
    ctx.publicClient.readContract({ address, abi: ERC20_ABI, functionName: "decimals" }),
  ]);
  if (String(symbol) !== expectedSymbol) {
    throw new Error(`token_mismatch: ${address} symbol is "${symbol}", expected ${expectedSymbol}`);
  }
  if (Number(decimals) !== expectedDecimals) {
    throw new Error(
      `decimals_mismatch: ${address} has ${decimals} decimals, expected ${expectedDecimals}`,
    );
  }
}

async function verifyWiring(manifest: Manifest): Promise<void> {
  const at = manifest.contracts;
  const expectations: Array<[string, unknown, unknown]> = [
    [
      "marketplace.loanToken",
      await read(manifest, "CreditMarketplace", at.CreditMarketplace, "loanToken"),
      at.LoanToken,
    ],
    [
      "marketplace.collateralToken",
      await read(manifest, "CreditMarketplace", at.CreditMarketplace, "collateralToken"),
      at.CollateralToken,
    ],
    [
      "marketplace.oracle",
      await read(manifest, "CreditMarketplace", at.CreditMarketplace, "oracle"),
      at.PriceOracle,
    ],
    [
      "marketplace.registry",
      await read(manifest, "CreditMarketplace", at.CreditMarketplace, "registry"),
      at.LenderAgentRegistry,
    ],
    [
      "marketplace.loans",
      await read(manifest, "CreditMarketplace", at.CreditMarketplace, "loans"),
      at.InstallmentLoan,
    ],
    [
      "marketplace.escrow",
      await read(manifest, "CreditMarketplace", at.CreditMarketplace, "escrow"),
      at.CollateralEscrow,
    ],
    [
      "loans.marketplace",
      await read(manifest, "InstallmentLoan", at.InstallmentLoan, "marketplace"),
      at.CreditMarketplace,
    ],
    [
      "loans.escrow",
      await read(manifest, "InstallmentLoan", at.InstallmentLoan, "escrow"),
      at.CollateralEscrow,
    ],
    ["loans.pool", await read(manifest, "InstallmentLoan", at.InstallmentLoan, "pool"), at.LiquidationPool],
    [
      "escrow.loans",
      await read(manifest, "CollateralEscrow", at.CollateralEscrow, "loans"),
      at.InstallmentLoan,
    ],
    [
      "escrow.collateralToken",
      await read(manifest, "CollateralEscrow", at.CollateralEscrow, "collateralToken"),
      at.CollateralToken,
    ],
    ["pool.loans", await read(manifest, "LiquidationPool", at.LiquidationPool, "loans"), at.InstallmentLoan],
    [
      "pool.loanToken",
      await read(manifest, "LiquidationPool", at.LiquidationPool, "loanToken"),
      at.LoanToken,
    ],
    [
      "pool.collateralToken",
      await read(manifest, "LiquidationPool", at.LiquidationPool, "collateralToken"),
      at.CollateralToken,
    ],
    [
      "factory.loanToken",
      await read(manifest, "LenderVaultFactory", at.LenderVaultFactory, "loanToken"),
      at.LoanToken,
    ],
    [
      "registry.loanToken",
      await read(manifest, "LenderAgentRegistry", at.LenderAgentRegistry, "loanToken"),
      at.LoanToken,
    ],
  ];

  for (const [label, actual, expected] of expectations) {
    if (String(actual).toLowerCase() !== String(expected).toLowerCase()) {
      throw new Error(`derived_address_mismatch: ${label} is ${actual}, expected ${expected}`);
    }
  }
}

async function verifyBytecode(manifest: Manifest): Promise<number> {
  const { publicClient } = clients(manifest);
  let verified = 0;
  for (const [alias, address] of Object.entries(manifest.contracts)) {
    const code = await publicClient.getCode({ address });
    if (!code || code === "0x") throw new Error(`bytecode_missing: ${alias} at ${address}`);
    verified += 1;
  }
  return verified;
}

function baseManifest(cfg: NetworkConfig, deploymentBlock: string): Manifest {
  return {
    schemaVersion: "instifi.deployment",
    name: "InstiFi",
    network: cfg.manifest,
    chainId: cfg.chainId,
    rpcUrl: cfg.rpcUrl,
    deploymentBlock,
    contracts: {},
    transactions: {},
    loanAsset: { symbol: "iUSDC", decimals: 6, kind: cfg.key === "local" ? "local-mock" : "hts" },
    oracle: {
      kind: cfg.key === "local" ? "simulation" : "chainlink",
      maxAge: cfg.key === "local" ? LOCAL_ORACLE_MAX_AGE : 0,
      source: "",
    },
  };
}

type TestnetPreflight = {
  sidecar: HtsSidecar & { evmAddress: Address };
  publisher: Address;
  topics: HcsSidecar & { topics: { market: string; decisions: string; economics: string } };
  feed: Address;
  feedSource: string;
  maxAge: number;
};

type Preflight = { testnet?: TestnetPreflight };

async function preflight(ctx: Ctx): Promise<Preflight> {
  await assertChain(ctx);
  if (ctx.cfg.key === "local") return {};

  const sidecar = readHtsSidecar();
  const publisher = requireAddress("HCS_RELAY_SIGNER_ADDRESS");
  const topics = readHcsSidecar(publisher);
  const feed = requireAddress("CHAINLINK_ETH_USD_FEED");
  const feedSource = requireEnv("CHAINLINK_FEED_SOURCE_URL");
  const { maxAge, description } = await preflightFeed(ctx, feed);

  await assertToken(ctx, sidecar.evmAddress, "iUSDC", 6);
  console.log(`oracle preflight: ${description} feed=${feed} maxAge=${maxAge}s`);

  return { testnet: { sidecar, publisher, topics, feed, feedSource, maxAge } };
}

async function run(ctx: Ctx, preflightResult: Preflight): Promise<DeployResult> {
  await assertChain(ctx);

  const governor = ctx.account.address as Address;
  const manifest = ctx.manifest;

  if (ctx.cfg.key === "local") {
    const iUSDC = await deployOne(ctx, "LoanToken", "MockToken", ["iUSDC", 6]);
    const tWETH = await deployOne(ctx, "CollateralToken", "MockToken", ["tWETH", 18]);
    const oracle = await deployOne(ctx, "PriceOracle", "FixedPriceOracle", [
      LOCAL_PRICE_6,
      LOCAL_ORACLE_MAX_AGE,
    ]);
    const loans = await deployOne(ctx, "InstallmentLoan", "InstallmentLoan", [
      iUSDC.address,
      tWETH.address,
      oracle.address,
      governor,
      LOCAL_INTERVAL,
      LOCAL_GRACE,
    ]);
    const registry = await deployOne(ctx, "LenderAgentRegistry", "LenderAgentRegistry", [iUSDC.address]);
    const marketplace = await deployOne(ctx, "CreditMarketplace", "CreditMarketplace", [
      iUSDC.address,
      tWETH.address,
      oracle.address,
      registry.address,
      loans.address,
      MAX_LTV_BPS,
    ]);
    const factory = await deployOne(ctx, "LenderVaultFactory", "LenderVaultFactory", [
      iUSDC.address,
      marketplace.address,
      loans.address,
    ]);
    const metadata = await deployOne(ctx, "MetadataRegistry", "MetadataRegistry", [registry.address]);

    await send(ctx, "InstallmentLoan", loans.address, "installMarketplace", [marketplace.address]);
    // Registration only accepts vaults this factory created.
    const installedFactory = await read(manifest, "LenderAgentRegistry", registry.address, "vaultFactory");
    if (String(installedFactory).toLowerCase() !== factory.address.toLowerCase()) {
      await send(ctx, "LenderAgentRegistry", registry.address, "installVaultFactory", [factory.address]);
    }

    const escrow = getAddress(await read(manifest, "InstallmentLoan", loans.address, "escrow"));
    const pool = getAddress(await read(manifest, "InstallmentLoan", loans.address, "pool"));

    manifest.contracts = {
      LoanToken: iUSDC.address,
      CollateralToken: tWETH.address,
      PriceOracle: oracle.address,
      InstallmentLoan: loans.address,
      CollateralEscrow: escrow,
      LiquidationPool: pool,
      LenderAgentRegistry: registry.address,
      CreditMarketplace: marketplace.address,
      LenderVaultFactory: factory.address,
      MetadataRegistry: metadata.address,
    };
    manifest.transactions = {
      LoanToken: iUSDC.hash,
      CollateralToken: tWETH.hash,
      PriceOracle: oracle.hash,
      InstallmentLoan: loans.hash,
      CollateralEscrow: loans.hash,
      LiquidationPool: loans.hash,
      LenderAgentRegistry: registry.hash,
      CreditMarketplace: marketplace.hash,
      LenderVaultFactory: factory.hash,
      MetadataRegistry: metadata.hash,
    };
    manifest.schedule = { intervalSeconds: Number(LOCAL_INTERVAL), graceSeconds: Number(LOCAL_GRACE) };
    manifest.oracle = {
      kind: "simulation",
      maxAge: LOCAL_ORACLE_MAX_AGE,
      source: "local FixedPriceOracle (3000 USD/ETH)",
    };

    const borrower = localAccount(3).address as Address;
    await send(ctx, "MockToken", iUSDC.address, "mint", [borrower, 100_000n * 10n ** 6n]);
    await send(ctx, "MockToken", tWETH.address, "mint", [borrower, 100n * 10n ** 18n]);
    manifest.borrower = borrower;
    console.log(`seeded borrower ${borrower} with 100000 iUSDC and 100 tWETH`);

    // Without backstop liquidity every liquidation reverts with
    // Pool__InsufficientLiquidity, and the console has no pool-funding action.
    const poolFunding = LOCAL_POOL_FUNDING;
    await send(ctx, "MockToken", iUSDC.address, "mint", [governor, poolFunding]);
    await send(ctx, "MockToken", iUSDC.address, "approve", [pool, poolFunding]);
    await send(ctx, "LiquidationPool", pool, "fund", [poolFunding]);
    console.log(`funded the liquidation pool with ${poolFunding / 10n ** 6n} iUSDC`);
  } else {
    const pre = preflightResult.testnet;
    if (!pre) throw new Error("internal: testnet preflight missing");
    const { sidecar, publisher, topics, feed, feedSource, maxAge } = pre;

    const tWETH = await deployOne(ctx, "CollateralToken", "MockToken", ["tWETH", 18]);
    const oracle = await deployOne(ctx, "PriceOracle", "ChainlinkOracleAdapter", [feed, maxAge]);
    const loans = await deployOne(ctx, "InstallmentLoan", "InstallmentLoan", [
      sidecar.evmAddress,
      tWETH.address,
      oracle.address,
      governor,
      TESTNET_INTERVAL,
      TESTNET_GRACE,
    ]);
    const registry = await deployOne(ctx, "LenderAgentRegistry", "LenderAgentRegistry", [
      sidecar.evmAddress,
    ]);
    const marketplace = await deployOne(ctx, "CreditMarketplace", "CreditMarketplace", [
      sidecar.evmAddress,
      tWETH.address,
      oracle.address,
      registry.address,
      loans.address,
      MAX_LTV_BPS,
    ]);
    const factory = await deployOne(ctx, "LenderVaultFactory", "LenderVaultFactory", [
      sidecar.evmAddress,
      marketplace.address,
      loans.address,
    ]);
    const metadata = await deployOne(ctx, "MetadataRegistry", "MetadataRegistry", [registry.address]);

    await send(ctx, "InstallmentLoan", loans.address, "installMarketplace", [marketplace.address]);
    // Registration only accepts vaults this factory created.
    const installedFactory = await read(manifest, "LenderAgentRegistry", registry.address, "vaultFactory");
    if (String(installedFactory).toLowerCase() !== factory.address.toLowerCase()) {
      await send(ctx, "LenderAgentRegistry", registry.address, "installVaultFactory", [factory.address]);
    }

    const escrow = getAddress(await read(manifest, "InstallmentLoan", loans.address, "escrow"));
    const pool = getAddress(await read(manifest, "InstallmentLoan", loans.address, "pool"));

    // A contract that can receive iUSDC exposes associate(); on chain 296 this
    // calls the HTS system contract, on 31337 it returns early.
    await send(ctx, "LiquidationPool", pool, "associate");

    manifest.contracts = {
      LoanToken: sidecar.evmAddress,
      CollateralToken: tWETH.address,
      PriceOracle: oracle.address,
      InstallmentLoan: loans.address,
      CollateralEscrow: escrow,
      LiquidationPool: pool,
      LenderAgentRegistry: registry.address,
      CreditMarketplace: marketplace.address,
      LenderVaultFactory: factory.address,
      MetadataRegistry: metadata.address,
    };
    manifest.transactions = {
      CollateralToken: tWETH.hash,
      PriceOracle: oracle.hash,
      InstallmentLoan: loans.hash,
      CollateralEscrow: loans.hash,
      LiquidationPool: loans.hash,
      LenderAgentRegistry: registry.hash,
      CreditMarketplace: marketplace.hash,
      LenderVaultFactory: factory.hash,
      MetadataRegistry: metadata.hash,
    };
    manifest.loanAsset = {
      symbol: "iUSDC",
      decimals: 6,
      kind: "hts",
      tokenId: sidecar.tokenId,
    };
    manifest.schedule = {
      intervalSeconds: Number(TESTNET_INTERVAL),
      graceSeconds: Number(TESTNET_GRACE),
    };
    manifest.oracle = {
      kind: "chainlink",
      feed,
      maxAge,
      source: feedSource,
    };
    manifest.topics = {
      publisher,
      market: topics.topics.market,
      decisions: topics.topics.decisions,
      economics: topics.topics.economics,
    };

    const borrower = process.env.DEMO_BORROWER_ADDRESS?.trim();
    if (borrower) manifest.borrower = requireAddress("DEMO_BORROWER_ADDRESS");
  }

  await verifyWiring(manifest);
  const verifiedCount = await verifyBytecode(manifest);

  const deployedCount = Object.keys(manifest.contracts).length;
  ctx.progress.state = "COMPLETE";
  ctx.progress.deploymentBlock = manifest.deploymentBlock;
  writeProgress(ctx);

  writeJson(ctx.cfg.manifestPath, manifest);

  console.log(`deployed ${deployedCount} contracts on chain ${ctx.cfg.chainId} at block ${manifest.deploymentBlock}`);
  console.log(`bytecode verified: ${verifiedCount}/${deployedCount}`);
  console.log(`manifest: ${relative(ctx.cfg.manifestPath)}`);

  return { manifest, manifestPath: ctx.cfg.manifestPath, progressPath: ctx.cfg.progressPath };
}

function relative(file: string): string {
  return file.replace(`${process.cwd()}/`, "");
}

async function deployInternal(
  network: NetworkKey,
  options: { fresh?: boolean } = {},
): Promise<DeployResult> {
  const cfg = networkConfig(network);

  if (exists(cfg.manifestPath) || exists(cfg.progressPath)) {
    if (network === "local" && options.fresh) {
      const archived = archiveDeploymentEvidence(cfg);
      console.log(`archived existing local evidence: ${relative(archived ?? "")}`);
    } else if (exists(cfg.manifestPath)) {
      throw new Error(
        `existing_evidence: ${relative(cfg.manifestPath)} already exists; reconcile it or archive it before redeploying`,
      );
    } else {
      throw new Error(
        `existing_evidence: ${relative(cfg.progressPath)} exists; reconcile the pending hash before redeploying`,
      );
    }
  }

  const account = deployerAccount(cfg);
  const draft = baseManifest(cfg, "0");
  const { publicClient, wallet } = clients(draft);
  const walletClient = wallet(account);
  const deploymentBlock = (await publicClient.getBlockNumber()).toString();

  draft.deploymentBlock = deploymentBlock;

  const progress: Progress = {
    schemaVersion: "instifi.deploy-progress",
    network: cfg.manifest,
    chainId: cfg.chainId,
    state: "STARTED",
    startedAt: now(),
    updatedAt: now(),
    deploymentBlock,
    aliases: {},
  };

  const ctx: Ctx = {
    cfg,
    manifest: draft,
    publicClient,
    walletClient,
    account,
    progress,
  };

  // Preflight is read-only. A failed preflight must not leave a resume journal
  // behind, because no transaction was sent.
  const pre = await preflight(ctx);

  writeProgress(ctx);

  try {
    return await run(ctx, pre);
  } catch (error) {
    progress.state = "FAILED";
    progress.error = error instanceof Error ? error.message : String(error);
    try {
      writeProgress(ctx);
    } catch {
      // The original failure is more useful than a journal write failure.
    }
    throw error;
  }
}

export function deployLocal(options: { fresh?: boolean } = {}): Promise<DeployResult> {
  return deployInternal("local", options);
}

export function deployTestnet(): Promise<DeployResult> {
  return deployInternal("hedera-testnet");
}

function arg(name: string): string | undefined {
  const argv = process.argv.slice(2);
  const withEquals = argv.find((entry) => entry.startsWith(`--${name}=`));
  if (withEquals) return withEquals.slice(name.length + 3);
  const index = argv.indexOf(`--${name}`);
  return index >= 0 ? argv[index + 1] : undefined;
}

if (isMain(import.meta.url)) {
  Promise.resolve()
    .then(async () => {
      const network = parseNetworkArg(arg("network") ?? process.env.DEPLOY_NETWORK);
      const fresh = process.argv.includes("--fresh");
      if (fresh && network !== "local") {
        throw new Error("--fresh is only allowed for the local anvil-test network");
      }
      console.log(`deploy: network=${network} started=${timestampSlug()}`);
      await (network === "local" ? deployLocal({ fresh }) : deployTestnet());
    })
    .catch(fail);
}