import {
  encodeFunctionData, getAbiItem, isAddress, parseAbi, toFunctionSelector,
  type Account, type Hex, type PublicClient, type WalletClient,
} from "viem";
import { clients as chainClients, type Manifest } from "../../../packages/chain/src/index.ts";
import type { Address, AgentRecord, EngineDecision, OfferView, VaultAccounting } from "./types.ts";
import type { Logger } from "./log.ts";

export const registryAbi = parseAbi([
  "function runtimeDigest(address operator, address runtime, uint64 agentId, address vault, bytes32 metadataURIHash, uint256 nonce, uint64 deadline) view returns (bytes32)",
  "function consentNonce(address operator) view returns (uint256)",
  "function agentIdOfWallet(address wallet) view returns (uint64)",
  "function isEligible(uint64 agentId) view returns (bool)",
  "function getAgent(uint64 agentId) view returns ((address operator, address runtime, address vault, uint8 status, uint64 registeredAt, uint64 updatedAt, string metadataURI))",
]);

export const marketplaceAbi = parseAbi([
  "function submitOffer(uint64 requestId, uint16 aprBps, uint256 collateralAmount, uint64 expiresAt) returns (uint64 offerId)",
  "function replaceOffer(uint64 previousOfferId, uint16 aprBps, uint256 collateralAmount, uint64 expiresAt) returns (uint64 offerId)",
  "function cancelOffer(uint64 offerId)",
  "function activeOffer(uint64 requestId, uint64 agentId) view returns (uint64)",
  "function getOffer(uint64 offerId) view returns ((address vault, uint16 aprBps, uint8 installmentCount, uint8 status, uint8 reserved, uint64 requestId, uint64 agentId, uint64 expiresAt, uint64 createdAt, uint256 emiAmount, uint256 totalRepayment, uint256 collateralAmountRequired))",
]);

export const vaultAbi = parseAbi([
  "function availableLiquidity() view returns (uint256)",
  "function totalReserved() view returns (uint256)",
]);

export const oracleAbi = parseAbi([
  "function freshPrice() view returns (uint256)",
  "function updatedAt() view returns (uint256)",
  "function maxAge() view returns (uint256)",
]);

export const OFFER_FUNCTIONS = ["submitOffer", "replaceOffer", "cancelOffer"] as const;
export type OfferFunction = (typeof OFFER_FUNCTIONS)[number];

export type OfferAction =
  | { kind: "SUBMIT"; requestId: string; aprBps: number; collateral: bigint; expiresAt: number }
  | { kind: "REPLACE"; offerId: string; requestId?: string; aprBps: number; collateral: bigint; expiresAt: number }
  | { kind: "CANCEL"; offerId: string; requestId?: string };
export type OfferCall = { to: Address; data: Hex; functionName: OfferFunction };

export class ForbiddenMethodError extends Error {
  readonly code = "forbidden_method";
  constructor(message = "method is not allowed") {
    super(message);
    this.name = "ForbiddenMethodError";
  }
}

const OFFER_SELECTORS = new Set(
  OFFER_FUNCTIONS.map((name) => toFunctionSelector(getAbiItem({ abi: marketplaceAbi, name })).toLowerCase()),
);

/** Structural allowlist: only the marketplace and the three offer selectors may be signed. */
export function assertAllowed(marketplace: Address, to: string, data: string): void {
  if (!isAddress(to)) throw new ForbiddenMethodError("target is not an address");
  if (to.toLowerCase() !== marketplace.toLowerCase()) throw new ForbiddenMethodError("target is not the configured marketplace");
  if (!data.startsWith("0x") || data.length < 10) throw new ForbiddenMethodError("calldata is malformed");
  if (!OFFER_SELECTORS.has(data.slice(0, 10).toLowerCase())) throw new ForbiddenMethodError("selector is not an offer method");
}

export function buildOfferCall(marketplace: Address, action: OfferAction): OfferCall {
  const [functionName, args] =
    action.kind === "SUBMIT"
      ? (["submitOffer", [BigInt(action.requestId), action.aprBps, action.collateral, BigInt(action.expiresAt)]] as const)
      : action.kind === "REPLACE"
        ? (["replaceOffer", [BigInt(action.offerId), action.aprBps, action.collateral, BigInt(action.expiresAt)]] as const)
        : (["cancelOffer", [BigInt(action.offerId)]] as const);
  const data = encodeFunctionData({ abi: marketplaceAbi, functionName, args: args as never });
  assertAllowed(marketplace, marketplace, data);
  return { to: marketplace, data, functionName };
}

export function actionFromDecision(decision: EngineDecision, requestId: string): OfferAction | null {
  if (decision.kind === "BID") {
    return { kind: "SUBMIT", requestId, aprBps: decision.aprBps, collateral: decision.collateral, expiresAt: decision.expiresAt };
  }
  if (decision.kind === "REPRICE") {
    return {
      kind: "REPLACE", offerId: decision.offerId, requestId,
      aprBps: decision.aprBps, collateral: decision.collateral, expiresAt: decision.expiresAt,
    };
  }
  return decision.kind === "CANCEL" ? { kind: "CANCEL", offerId: decision.offerId, requestId } : null;
}

export type ChainReaderOptions = {
  rpcUrl: string; chainId: number; registry: Address;
  marketplace?: Address | null; oracle?: Address | null; publicClient?: PublicClient;
};

export type RuntimeDigestArgs = {
  operator: Address; runtime: Address; agentId: bigint; vault: Address;
  metadataURIHash: Hex; nonce: bigint; deadline: bigint;
};

export interface DigestReader {
  chainId(): Promise<number>;
  consentNonce(operator: Address): Promise<bigint>;
  runtimeDigest(args: RuntimeDigestArgs): Promise<Hex>;
}

export class ChainError extends Error {
  readonly code: "rpc_unavailable" | "chain_id_mismatch" | "not_configured";
  constructor(code: ChainError["code"], message: string) {
    super(message);
    this.name = "ChainError";
    this.code = code;
  }
}

const OFFER_STATUS = ["NONE", "RESERVED", "ACCEPTED", "CANCELLED", "REJECTED", "EXPIRED", "REPLACED"] as const;
const AGENT_STATUS = ["NONE", "ACTIVE", "PAUSED", "RETIRED"] as const;
const ZERO = "0x0000000000000000000000000000000000000000";

export class ChainReader implements DigestReader {
  readonly client: PublicClient;
  readonly chainIdValue: number;
  readonly registry: Address;
  readonly marketplace: Address | null;
  readonly oracle: Address | null;
  constructor(options: ChainReaderOptions) {
    this.client = options.publicClient ?? chainClients(manifestFor(options.rpcUrl, options.chainId)).publicClient;
    this.chainIdValue = options.chainId;
    this.registry = options.registry;
    this.marketplace = options.marketplace ?? null;
    this.oracle = options.oracle ?? null;
  }
  private async read<T>(address: Address, abi: readonly unknown[], functionName: string, args: readonly unknown[] = []): Promise<T> {
    try {
      return (await this.client.readContract({ address, abi, functionName, args } as never)) as T;
    } catch {
      throw new ChainError("rpc_unavailable", `${functionName} could not be read`);
    }
  }
  async chainId(): Promise<number> {
    try {
      return await this.client.getChainId();
    } catch {
      throw new ChainError("rpc_unavailable", "RPC chain id could not be read");
    }
  }
  async assertChainId(): Promise<void> {
    const actual = await this.chainId();
    if (actual !== this.chainIdValue) {
      throw new ChainError("chain_id_mismatch", `RPC chain id ${actual} does not match ${this.chainIdValue}`);
    }
  }
  async chainTime(): Promise<number> {
    try {
      return Number((await this.client.getBlock({ blockTag: "latest" })).timestamp);
    } catch {
      throw new ChainError("rpc_unavailable", "latest block could not be read");
    }
  }
  consentNonce(operator: Address): Promise<bigint> {
    return this.read<bigint>(this.registry, registryAbi, "consentNonce", [operator]);
  }
  runtimeDigest(args: RuntimeDigestArgs): Promise<Hex> {
    return this.read<Hex>(this.registry, registryAbi, "runtimeDigest", [
      args.operator, args.runtime, args.agentId, args.vault, args.metadataURIHash, args.nonce, args.deadline,
    ]);
  }
  async agentIdOfWallet(wallet: Address): Promise<string> {
    return (await this.read<bigint>(this.registry, registryAbi, "agentIdOfWallet", [wallet])).toString();
  }
  async getAgent(agentId: string): Promise<AgentRecord | null> {
    const agent = await this.read<{
      operator: Address; runtime: Address; vault: Address; status: number;
    }>(this.registry, registryAbi, "getAgent", [BigInt(agentId)]);
    if (agent.operator.toLowerCase() === ZERO) return null;
    return {
      agentId,
      operator: agent.operator.toLowerCase() as Address,
      runtime: agent.runtime.toLowerCase() as Address,
      vault: agent.vault.toLowerCase() as Address,
      status: AGENT_STATUS[agent.status] ?? "NONE",
      eligible: agent.status === 1,
    };
  }
  async activeOffer(requestId: string, agentId: string): Promise<string | null> {
    if (!this.marketplace) throw new ChainError("not_configured", "marketplace address is not configured");
    const offerId = await this.read<bigint>(this.marketplace, marketplaceAbi, "activeOffer", [BigInt(requestId), BigInt(agentId)]);
    return offerId === 0n ? null : offerId.toString();
  }
  async getOffer(offerId: string): Promise<OfferView | null> {
    if (!this.marketplace) throw new ChainError("not_configured", "marketplace address is not configured");
    const offer = await this.read<{
      vault: Address; aprBps: number; installmentCount: number; status: number;
      requestId: bigint; agentId: bigint; expiresAt: bigint;
      totalRepayment: bigint; collateralAmountRequired: bigint;
    }>(this.marketplace, marketplaceAbi, "getOffer", [BigInt(offerId)]);
    if (offer.status === 0) return null;
    return {
      offerId,
      requestId: offer.requestId.toString(),
      agentId: offer.agentId.toString(),
      vault: offer.vault.toLowerCase() as Address,
      aprBps: Number(offer.aprBps),
      installmentCount: Number(offer.installmentCount),
      totalRepayment: offer.totalRepayment.toString(),
      collateral: offer.collateralAmountRequired.toString(),
      expiresAt: Number(offer.expiresAt),
      status: OFFER_STATUS[offer.status] ?? "NONE",
    };
  }
  async vaultAccounting(vault: Address): Promise<VaultAccounting> {
    const [available, reserved] = await Promise.all([
      this.read<bigint>(vault, vaultAbi, "availableLiquidity"),
      this.read<bigint>(vault, vaultAbi, "totalReserved"),
    ]);
    return { availableLiquidity: available.toString(), totalReserved: reserved.toString() };
  }
  async oraclePrice(): Promise<{ price: bigint; updatedAt: number; maxAgeSeconds: number }> {
    if (!this.oracle) throw new ChainError("not_configured", "oracle address is not configured");
    const [price, updatedAt, maxAge] = await Promise.all([
      this.read<bigint>(this.oracle, oracleAbi, "freshPrice"),
      this.read<bigint>(this.oracle, oracleAbi, "updatedAt"),
      this.read<bigint>(this.oracle, oracleAbi, "maxAge"),
    ]);
    return { price, updatedAt: Number(updatedAt), maxAgeSeconds: Number(maxAge) };
  }
  async getTransactionReceipt(hash: Hex) {
    try {
      return await this.client.getTransactionReceipt({ hash });
    } catch {
      return null;
    }
  }
}

class Mutex {
  private tail: Promise<void> = Promise.resolve();
  async acquire(): Promise<() => void> {
    let release!: () => void;
    const next = new Promise<void>((resolve) => { release = resolve; });
    const previous = this.tail;
    this.tail = previous.then(() => next);
    await previous;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      release();
    };
  }
}

export type OffersClientOptions = {
  account: Account; marketplace: Address; rpcUrl: string; chainId: number;
  publicClient?: PublicClient; walletClient?: WalletClient; logger?: Logger;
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
    const viem = chainClients(manifestFor(options.rpcUrl, options.chainId));
    this.publicClient = options.publicClient ?? viem.publicClient;
    this.walletClient = options.walletClient ?? viem.wallet(options.account);
    this.logger = options.logger;
  }
  async send(action: OfferAction): Promise<Hex> {
    const call = buildOfferCall(this.marketplace, action);
    const release = await this.mutex.acquire();
    try {
      const { request } = await this.publicClient.simulateContract({
        account: this.account, address: call.to, abi: marketplaceAbi,
        functionName: call.functionName, args: argsFor(action),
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
      throw new Error(error instanceof Error ? error.message : "offer transaction failed");
    } finally {
      release();
    }
  }
}

const manifestFor = (rpcUrl: string, chainId: number) =>
  ({ rpcUrl, chainId, network: chainId === 296 ? "hedera-testnet" : "anvil-test" }) as Manifest;
function argsFor(action: OfferAction): readonly unknown[] {
  if (action.kind === "SUBMIT") return [BigInt(action.requestId), action.aprBps, action.collateral, BigInt(action.expiresAt)];
  if (action.kind === "REPLACE") return [BigInt(action.offerId), action.aprBps, action.collateral, BigInt(action.expiresAt)];
  return [BigInt(action.offerId)];
}
