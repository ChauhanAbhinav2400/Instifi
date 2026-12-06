import { setTimeout as sleep } from "node:timers/promises";
import {
  AccountId,
  Client,
  PrivateKey,
  TokenMintTransaction,
  TransferTransaction,
} from "@hiero-ledger/sdk";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  parseAbi,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { AppError } from "./errors.ts";
import type { ApiConfig } from "./config.ts";

export interface FaucetAmounts {
  loan: string;
  collateral: string;
}

export interface FaucetTransfer {
  /** iUSDC delivery, a Hedera transaction id on testnet and an EVM hash on a local chain. */
  loanTransactionId: string;
  /** tWETH delivery, always an EVM transaction hash. */
  collateralTransactionId: Hex;
  /** Native gas sent by the local faucet; absent on Hedera Testnet. */
  nativeTransactionId?: Hex;
}

/** Local-only native gas; the anvil faucet key is pre-funded. */
export const LOCAL_NATIVE_AMOUNT = "1000000000000000000";

export interface Faucet {
  readonly kind: "hedera" | "local" | "test" | "unavailable";
  readonly available: boolean;
  /** Human-readable reason the faucet cannot serve claims. */
  readonly reason: string | null;
  readonly amounts: FaucetAmounts;
  /** `true`/`false` when the association state is known, `null` when it cannot be read. */
  association(address: Address): Promise<boolean | null>;
  /**
   * Deliver both assets. `collateralTransactionId` means an earlier attempt
   * already delivered the collateral: skip minting it again and return it.
   */
  fund(address: Address, options?: FundOptions): Promise<FaucetTransfer>;
}

export interface FundOptions {
  collateralTransactionId?: Hex | null;
}

const COLLATERAL_DELIVERED = Symbol("faucet.collateralDelivered");

/** Tag an error thrown after the collateral was already minted on chain. */
export function withCollateralDelivered<T>(error: T, collateralTransactionId: Hex): T {
  if (error !== null && typeof error === "object") {
    (error as Record<symbol, unknown>)[COLLATERAL_DELIVERED] = collateralTransactionId;
  }
  return error;
}

/** The collateral hash a failed `fund` already delivered, if any. */
export function collateralDeliveredBy(error: unknown): Hex | null {
  if (error === null || typeof error !== "object") return null;
  const value = (error as Record<symbol, unknown>)[COLLATERAL_DELIVERED];
  return typeof value === "string" ? (value as Hex) : null;
}

/** 10,000 iUSDC and 10 tWETH: enough to borrow, post collateral and repay once. */
const LOAN_AMOUNT = "10000000000";
const COLLATERAL_AMOUNT = "10000000000000000000";
/** Keep at least this much iUSDC in the treasury; mint the shortfall on demand. */
const TREASURY_FLOOR = 1_000_000n * 10n ** 6n;
const MIRROR_TIMEOUT_MS = 8_000;

const mockTokenAbi = parseAbi([
  "function mint(address to, uint256 amount)",
  "function balanceOf(address owner) view returns (uint256)",
]);

const parseHederaKey = (value: string): PrivateKey => {
  const trimmed = value.trim();
  const parsers = [
    () => PrivateKey.fromStringECDSA(trimmed),
    () => PrivateKey.fromStringED25519(trimmed),
    () => PrivateKey.fromStringDer(trimmed),
    () => PrivateKey.fromString(trimmed),
  ];
  for (const parse of parsers) {
    try {
      return parse();
    } catch {
      // Try the next encoding.
    }
  }
  throw new Error("invalid_env: could not parse a Hedera private key");
};

async function mirrorJson<T>(base: string, path: string): Promise<T | null> {
  const response = await fetch(`${base.replace(/\/+$/, "")}${path}`, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(MIRROR_TIMEOUT_MS),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`mirror_lookup_failed: HTTP ${response.status}`);
  return (await response.json()) as T;
}

/** Hedera Testnet: iUSDC moves from the HTS treasury, tWETH is minted on the EVM mock. */
class HederaFaucet implements Faucet {
  readonly kind = "hedera" as const;
  readonly available = true;
  readonly reason = null;
  readonly amounts: FaucetAmounts = { loan: LOAN_AMOUNT, collateral: COLLATERAL_AMOUNT };

  constructor(
    private readonly config: ApiConfig,
    private readonly options: {
      mirrorUrl: string;
      tokenId: string;
      operatorAccountId: string;
      operatorKey: string;
      evmKey: string;
      collateralToken: Address;
    },
  ) {}

  async association(address: Address): Promise<boolean | null> {
    try {
      const accountId = await this.resolveAccount(address);
      if (!accountId) return false;
      return await this.isAssociated(accountId);
    } catch {
      return null;
    }
  }

  async fund(address: Address, options?: FundOptions): Promise<FaucetTransfer> {
    // A just-funded wallet exists on chain before the mirror indexes it.
    const accountId = (await this.resolveAccount(address)) ?? (await this.recheckAccount(address));
    if (!accountId) {
      throw new AppError(
        "faucet_account_missing",
        "This address has no Hedera account yet. Send it HBAR from the Hedera faucet first, then claim again.",
        { address },
      );
    }
    // The token has infinite supply and the treasury holds the supply key, so
    // top it up instead of ever running dry. A mint we cannot sign is not fatal
    // here: the transfer below reports the real balance error.
    await this.topUpTreasury().catch(() => undefined);

    // Mint the collateral first: it cannot drain the treasury, so a failure here
    // leaves nothing behind except a retryable claim. A retry after a failed
    // loan transfer reuses the earlier mint instead of minting again.
    const collateralTransactionId =
      options?.collateralTransactionId ?? (await this.mintCollateral(address));

    // The transfer itself decides whether the account is associated. The mirror
    // node lags behind a fresh association, so asking it first would reject a
    // claim the chain would have accepted.
    try {
      const loanTransactionId = await this.transferLoan(accountId);
      return { loanTransactionId, collateralTransactionId };
    } catch (error) {
      // The collateral is already on chain: the route must keep the claim so
      // the cooldown applies and a retry does not mint it again.
      if (error instanceof AppError && error.code === "needs_association") {
        throw withCollateralDelivered(new AppError(
          "needs_association",
          `Associate ${this.config.loanAsset.symbol} with this account before claiming.`,
          {
            accountId,
            tokenId: this.options.tokenId,
            tokenAddress: this.config.loanAsset.address,
            symbol: this.config.loanAsset.symbol,
          },
        ), collateralTransactionId);
      }
      throw withCollateralDelivered(error, collateralTransactionId);
    }
  }

  private async treasuryBalance(): Promise<bigint> {
    const body = await mirrorJson<{ tokens?: Array<{ token_id?: string; balance?: number }> }>(
      this.options.mirrorUrl,
      `/api/v1/accounts/${this.options.operatorAccountId}/tokens?limit=100`,
    );
    const entry = (body?.tokens ?? []).find((token) => token.token_id === this.options.tokenId);
    return entry?.balance === undefined ? 0n : BigInt(entry.balance);
  }

  private async topUpTreasury(): Promise<void> {
    const held = await this.treasuryBalance();
    if (held >= TREASURY_FLOOR) return;

    const client = Client.forTestnet();
    try {
      client.setOperator(
        AccountId.fromString(this.options.operatorAccountId),
        parseHederaKey(this.options.operatorKey),
      );
      const response = await new TokenMintTransaction()
        .setTokenId(this.options.tokenId)
        .setAmount(TREASURY_FLOOR - held)
        .execute(client);
      await response.getReceipt(client);
    } finally {
      client.close();
    }
  }

  private async recheckAccount(address: Address): Promise<string | null> {
    await sleep(2_500);
    return this.resolveAccount(address).catch(() => null);
  }

  private async resolveAccount(address: Address): Promise<string | null> {
    const body = await mirrorJson<{ account?: string }>(
      this.options.mirrorUrl,
      `/api/v1/accounts/${address}`,
    );
    return body?.account ?? null;
  }

  private async isAssociated(accountId: string): Promise<boolean> {
    const body = await mirrorJson<{ tokens?: Array<{ token_id?: string }> }>(
      this.options.mirrorUrl,
      `/api/v1/accounts/${accountId}/tokens?limit=100`,
    );
    return (body?.tokens ?? []).some((entry) => entry.token_id === this.options.tokenId);
  }

  private async transferLoan(toAccountId: string): Promise<string> {
    const client = Client.forTestnet();
    try {
      client.setOperator(
        AccountId.fromString(this.options.operatorAccountId),
        parseHederaKey(this.options.operatorKey),
      );
      const response = await new TransferTransaction()
        .addTokenTransfer(
          this.options.tokenId,
          AccountId.fromString(this.options.operatorAccountId),
          -BigInt(LOAN_AMOUNT),
        )
        .addTokenTransfer(this.options.tokenId, AccountId.fromString(toAccountId), BigInt(LOAN_AMOUNT))
        .execute(client);
      await response.getReceipt(client);
      return response.transactionId.toString();
    } catch (error) {
      throw mapHederaError(error);
    } finally {
      client.close();
    }
  }

  private async mintCollateral(to: Address): Promise<Hex> {
    try {
      const account = privateKeyToAccount(normalizeEvmKey(this.options.evmKey));
      const chain = defineChain({
        id: this.config.chainId,
        name: "Hedera Testnet",
        nativeCurrency: { name: "HBAR", symbol: "HBAR", decimals: 18 },
        rpcUrls: { default: { http: [this.config.rpcUrl!] } },
      });
      const transport = http(this.config.rpcUrl!, { timeout: 20_000, retryCount: 1 });
      const publicClient = createPublicClient({ chain, transport });
      const wallet = createWalletClient({ chain, account, transport });
      const hash = await wallet.writeContract({
        account,
        chain,
        address: this.options.collateralToken,
        abi: mockTokenAbi,
        functionName: "mint",
        args: [to, BigInt(COLLATERAL_AMOUNT)],
      });
      const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 120_000 });
      if (receipt.status !== "success") {
        throw new AppError("faucet_failed", "The tWETH mint reverted on chain.");
      }
      return hash;
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError("faucet_failed", `tWETH mint failed: ${(error as Error).message.slice(0, 240)}`);
    }
  }
}

/** Anvil: both assets are open-mint mocks, so one funded key can serve claims. */
class LocalFaucet implements Faucet {
  readonly kind = "local" as const;
  readonly available = true;
  readonly reason = null;
  readonly amounts: FaucetAmounts = { loan: LOAN_AMOUNT, collateral: COLLATERAL_AMOUNT };

  constructor(
    private readonly config: ApiConfig,
    private readonly privateKey: string,
  ) {}

  async association(): Promise<boolean | null> {
    return true;
  }

  async fund(address: Address, options?: FundOptions): Promise<FaucetTransfer> {
    const loan = await this.mint(this.config.loanAsset.address, address, LOAN_AMOUNT);
    const collateral =
      options?.collateralTransactionId ??
      (await this.mint(this.config.collateralAsset.address, address, COLLATERAL_AMOUNT));
    const native = await this.sendNative(address);
    return {
      loanTransactionId: loan,
      collateralTransactionId: collateral,
      nativeTransactionId: native,
    };
  }

  /** Anvil keys are funded, so the faucet can pay gas for a fresh wallet. */
  private async sendNative(to: Address): Promise<Hex> {
    try {
      const account = privateKeyToAccount(normalizeEvmKey(this.privateKey));
      const chain = defineChain({
        id: this.config.chainId,
        name: "Anvil Test",
        nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
        rpcUrls: { default: { http: [this.config.rpcUrl!] } },
      });
      const transport = http(this.config.rpcUrl!, { timeout: 20_000, retryCount: 1 });
      const publicClient = createPublicClient({ chain, transport });
      const wallet = createWalletClient({ chain, account, transport });
      const hash = await wallet.sendTransaction({
        account,
        chain,
        to,
        value: BigInt(LOCAL_NATIVE_AMOUNT),
      });
      const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 60_000 });
      if (receipt.status !== "success") {
        throw new AppError("faucet_failed", "The native gas transfer reverted on chain.");
      }
      return hash;
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError("faucet_failed", `Faucet gas transfer failed: ${(error as Error).message.slice(0, 240)}`);
    }
  }

  private async mint(token: Address, to: Address, amount: string): Promise<Hex> {
    try {
      const account = privateKeyToAccount(normalizeEvmKey(this.privateKey));
      const chain = defineChain({
        id: this.config.chainId,
        name: "Anvil Test",
        nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
        rpcUrls: { default: { http: [this.config.rpcUrl!] } },
      });
      const transport = http(this.config.rpcUrl!, { timeout: 20_000, retryCount: 1 });
      const publicClient = createPublicClient({ chain, transport });
      const wallet = createWalletClient({ chain, account, transport });
      const hash = await wallet.writeContract({
        account,
        chain,
        address: token,
        abi: mockTokenAbi,
        functionName: "mint",
        args: [to, BigInt(amount)],
      });
      const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 60_000 });
      if (receipt.status !== "success") {
        throw new AppError("faucet_failed", "The faucet mint reverted on chain.");
      }
      return hash;
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError("faucet_failed", `Faucet mint failed: ${(error as Error).message.slice(0, 240)}`);
    }
  }
}

/**
 * Unit-test double. It keeps the route deterministic without touching a chain;
 * `NODE_ENV=test` never reaches a real network, exactly like the memory store.
 */
class TestFaucet implements Faucet {
  readonly kind = "test" as const;
  readonly available = true;
  readonly reason = null;
  readonly amounts: FaucetAmounts = { loan: LOAN_AMOUNT, collateral: COLLATERAL_AMOUNT };
  private claims = 0;

  async association(): Promise<boolean | null> {
    return true;
  }

  async fund(address: Address, options?: FundOptions): Promise<FaucetTransfer> {
    this.claims += 1;
    return {
      loanTransactionId: `test-loan-${address.slice(2, 10)}-${this.claims}`,
      collateralTransactionId: options?.collateralTransactionId ?? (`0x${"0".repeat(64)}` as Hex),
    };
  }
}

class UnavailableFaucet implements Faucet {
  readonly kind = "unavailable" as const;
  readonly available = false;
  readonly amounts: FaucetAmounts = { loan: LOAN_AMOUNT, collateral: COLLATERAL_AMOUNT };

  constructor(readonly reason: string) {}

  async association(): Promise<boolean | null> {
    return null;
  }

  async fund(): Promise<FaucetTransfer> {
    throw new AppError("faucet_not_configured", this.reason);
  }
}

function normalizeEvmKey(value: string): Hex {
  const trimmed = value.trim();
  return (trimmed.startsWith("0x") ? trimmed : `0x${trimmed}`) as Hex;
}

function mapHederaError(error: unknown): AppError {
  const status = String((error as { status?: unknown }).status ?? "");
  const message = (error as Error)?.message ?? "Hedera transfer failed.";
  if (/TOKEN_NOT_ASSOCIATED_TO_ACCOUNT|TOKEN_NOT_ASSOCIATED/.test(status + message)) {
    return new AppError("needs_association", "Associate iUSDC with this account before claiming.");
  }
  if (/INSUFFICIENT_TOKEN_BALANCE/.test(status + message)) {
    return new AppError("faucet_failed", "The faucet treasury is out of iUSDC.");
  }
  if (/INVALID_SIGNATURE|UNAUTHORIZED/.test(status + message)) {
    return new AppError("faucet_failed", "The faucet key is not authorized for the iUSDC treasury.");
  }
  if (/TIMEOUT|ETIMEDOUT|ECONNREFUSED|fetch failed/i.test(message)) {
    return new AppError("upstream_timeout", "Hedera did not answer the faucet transfer in time.");
  }
  return new AppError("faucet_failed", message.slice(0, 280));
}

/**
 * First env value that is set and not blank. `.env.example` ships keys as
 * `NAME=`, and `??` would keep that empty string and skip the fallbacks.
 */
export function firstSet(...values: Array<string | undefined>): string | undefined {
  for (const value of values) {
    const trimmed = value?.trim();
    if (trimmed) return trimmed;
  }
  return undefined;
}

/**
 * Build the faucet for the configured network. Testnet needs the HTS treasury
 * key for iUSDC and an EVM key for the tWETH mock; a local chain needs one
 * funded key because both assets are open-mint mocks.
 */
export function createFaucet(
  config: ApiConfig,
  env: NodeJS.ProcessEnv = process.env,
): Faucet {
  if (env.NODE_ENV === "test") return new TestFaucet();

  // Raw keys are convenient locally but are exactly what leaks into a
  // deployment. The documented flag now decides: in production the faucet
  // refuses to sign unless the operator opted in.
  const allowsRawKeys =
    env.NODE_ENV !== "production" || env.ALLOW_RAW_KEYS === "1" || env.ALLOW_RAW_KEYS === "true";
  if (!allowsRawKeys) {
    return new UnavailableFaucet(
      "Raw private keys are disabled in production. Set ALLOW_RAW_KEYS=1 to allow the faucet to sign with them.",
    );
  }

  if (config.network === "hedera-testnet") {
    if (!config.rpcUrl) return new UnavailableFaucet("The faucet needs HEDERA_RPC_URL.");
    if (config.loanAsset.kind !== "hts" || !config.loanAsset.tokenId) {
      return new UnavailableFaucet("The faucet needs a manifest with an HTS iUSDC token.");
    }
    if (config.collateralAsset.address === "0x0000000000000000000000000000000000000000") {
      return new UnavailableFaucet("The manifest is missing the tWETH contract address.");
    }
    const operatorAccountId = env.HTS_OPERATOR_ACCOUNT_ID;
    const operatorKey = env.HTS_OPERATOR_PRIVATE_KEY;
    if (!operatorAccountId || !operatorKey) {
      return new UnavailableFaucet("Set HTS_OPERATOR_ACCOUNT_ID and HTS_OPERATOR_PRIVATE_KEY.");
    }
    const evmKey = firstSet(
      env.FAUCET_PRIVATE_KEY,
      env.HEDERA_DEPLOYER_PRIVATE_KEY,
      env.HTS_OPERATOR_PRIVATE_KEY,
    );
    if (!evmKey) {
      return new UnavailableFaucet("Set FAUCET_PRIVATE_KEY or HEDERA_DEPLOYER_PRIVATE_KEY.");
    }
    const tokenId = config.loanAsset.tokenId;
    return new HederaFaucet(config, {
        mirrorUrl: env.HEDERA_MIRROR_URL ?? "https://testnet.mirrornode.hedera.com",
        tokenId,
        operatorAccountId,
        operatorKey,
        evmKey,
        collateralToken: config.collateralAsset.address,
    });
  }

  if (!config.rpcUrl) return new UnavailableFaucet("The faucet needs an RPC URL.");
  const key = firstSet(env.FAUCET_PRIVATE_KEY, env.KEEPER_PRIVATE_KEY, env.HEDERA_DEPLOYER_PRIVATE_KEY);
  if (!key) return new UnavailableFaucet("Set FAUCET_PRIVATE_KEY to a funded local account.");
  return new LocalFaucet(config, key);
}