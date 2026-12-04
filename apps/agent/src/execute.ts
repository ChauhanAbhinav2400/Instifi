import {
  createPublicClient,
  createWalletClient,
  defineChain,
  encodeFunctionData,
  getAbiItem,
  http,
  isAddress,
  toFunctionSelector,
  type Account,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem";
import { marketplaceAbi, OFFER_FUNCTIONS } from "./abi.ts";
import type { Address, EngineDecision } from "./types.ts";
import type { Logger } from "./log.ts";

export type OfferAction =
  | {
      kind: "SUBMIT";
      requestId: string;
      aprBps: number;
      collateral: bigint;
      expiresAt: number;
    }
  | {
      kind: "REPLACE";
      offerId: string;
      requestId?: string;
      aprBps: number;
      collateral: bigint;
      expiresAt: number;
    }
  | { kind: "CANCEL"; offerId: string; requestId?: string };

export type OfferCall = {
  to: Address;
  data: Hex;
  functionName: (typeof OFFER_FUNCTIONS)[number];
};

export class ForbiddenMethodError extends Error {
  readonly code = "forbidden_method";
  constructor(message = "method is not allowed") {
    super(message);
    this.name = "ForbiddenMethodError";
  }
}

export class ExecuteError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "ExecuteError";
    this.code = code;
  }
}

export class Mutex {
  private tail: Promise<void> = Promise.resolve();
  private held = false;

  async acquire(): Promise<() => void> {
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const previous = this.tail;
    this.tail = previous.then(() => next);
    await previous;
    this.held = true;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.held = false;
      release();
    };
  }

  isHeld(): boolean {
    return this.held;
  }
}

const OFFER_SELECTORS = new Set(
  OFFER_FUNCTIONS.map((name) =>
    toFunctionSelector(getAbiItem({ abi: marketplaceAbi, name })).toLowerCase(),
  ),
);

/**
 * Structural allowlist: only the marketplace, and only the three offer
 * selectors, may be signed. There is no generic calldata entry point.
 */
export function assertAllowed(marketplace: Address, to: string, data: string): void {
  if (!isAddress(to)) throw new ForbiddenMethodError("target is not an address");
  if (to.toLowerCase() !== marketplace.toLowerCase()) {
    throw new ForbiddenMethodError("target is not the configured marketplace");
  }
  if (!data.startsWith("0x") || data.length < 10) {
    throw new ForbiddenMethodError("calldata is malformed");
  }
  const selector = data.slice(0, 10).toLowerCase();
  if (!OFFER_SELECTORS.has(selector)) {
    throw new ForbiddenMethodError("selector is not an offer method");
  }
}

export function buildOfferCall(marketplace: Address, action: OfferAction): OfferCall {
  if (action.kind === "SUBMIT") {
    const data = encodeFunctionData({
      abi: marketplaceAbi,
      functionName: "submitOffer",
      args: [BigInt(action.requestId), action.aprBps, action.collateral, BigInt(action.expiresAt)],
    });
    assertAllowed(marketplace, marketplace, data);
    return { to: marketplace, data, functionName: "submitOffer" };
  }
  if (action.kind === "REPLACE") {
    const data = encodeFunctionData({
      abi: marketplaceAbi,
      functionName: "replaceOffer",
      args: [BigInt(action.offerId), action.aprBps, action.collateral, BigInt(action.expiresAt)],
    });
    assertAllowed(marketplace, marketplace, data);
    return { to: marketplace, data, functionName: "replaceOffer" };
  }
  const data = encodeFunctionData({
    abi: marketplaceAbi,
    functionName: "cancelOffer",
    args: [BigInt(action.offerId)],
  });
  assertAllowed(marketplace, marketplace, data);
  return { to: marketplace, data, functionName: "cancelOffer" };
}

export function actionFromDecision(decision: EngineDecision, requestId: string): OfferAction | null {
  if (decision.kind === "BID") {
    return {
      kind: "SUBMIT",
      requestId,
      aprBps: decision.aprBps,
      collateral: decision.collateral,
      expiresAt: decision.expiresAt,
    };
  }
  if (decision.kind === "REPRICE") {
    return {
      kind: "REPLACE",
      offerId: decision.offerId,
      requestId,
      aprBps: decision.aprBps,
      collateral: decision.collateral,
      expiresAt: decision.expiresAt,
    };
  }
  if (decision.kind === "CANCEL") {
    return { kind: "CANCEL", offerId: decision.offerId, requestId };
  }
  return null;
}

export type OffersClientOptions = {
  account: Account;
  marketplace: Address;
  rpcUrl: string;
  chainId: number;
  publicClient?: PublicClient;
  walletClient?: WalletClient;
  logger?: Logger;
};

export class OffersClient {
  readonly marketplace: Address;
  readonly account: Account;
  readonly publicClient: PublicClient;
  readonly walletClient: WalletClient;
  private readonly mutex = new Mutex();
  private readonly logger?: Logger;

  constructor(options: OffersClientOptions) {
    this.marketplace = options.marketplace;
    this.account = options.account;
    const chain = defineChain({
      id: options.chainId,
      name: `instifi-${options.chainId}`,
      nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
      rpcUrls: { default: { http: [options.rpcUrl] } },
    });
    this.publicClient =
      options.publicClient ??
      createPublicClient({ chain, transport: http(options.rpcUrl), pollingInterval: 500 });
    this.walletClient =
      options.walletClient ??
      createWalletClient({ account: options.account, chain, transport: http(options.rpcUrl) });
    this.logger = options.logger;
  }

  async send(action: OfferAction): Promise<Hex> {
    const call = buildOfferCall(this.marketplace, action);
    const release = await this.mutex.acquire();
    try {
      const { request } = await this.publicClient.simulateContract({
        account: this.account,
        address: call.to,
        abi: marketplaceAbi,
        functionName: call.functionName,
        args: argsFor(action),
      } as never);
      const hash = await this.walletClient.writeContract(request as never);
      this.logger?.info("offer.broadcast", {
        action: action.kind,
        requestId: action.requestId,
        offerId: "offerId" in action ? action.offerId : undefined,
        txHash: hash,
      });
      return hash;
    } catch (error) {
      if (error instanceof ForbiddenMethodError) throw error;
      throw new ExecuteError(
        "simulation_reverted",
        error instanceof Error ? error.message : "offer transaction failed",
      );
    } finally {
      release();
    }
  }

  async waitForReceipt(hash: Hex, timeoutMs = 90_000) {
    return this.publicClient.waitForTransactionReceipt({ hash, timeout: timeoutMs });
  }
}

function argsFor(action: OfferAction): readonly unknown[] {
  if (action.kind === "SUBMIT") {
    return [BigInt(action.requestId), action.aprBps, action.collateral, BigInt(action.expiresAt)];
  }
  if (action.kind === "REPLACE") {
    return [BigInt(action.offerId), action.aprBps, action.collateral, BigInt(action.expiresAt)];
  }
  return [BigInt(action.offerId)];
}