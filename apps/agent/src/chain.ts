import { createPublicClient, defineChain, http, type PublicClient } from "viem";
import { marketplaceAbi, oracleAbi, registryAbi, vaultAbi } from "./abi.ts";
import type { Address, AgentRecord, Hex, OfferView, RequestTerms, VaultAccounting } from "./types.ts";

export type ChainReaderOptions = {
  rpcUrl: string;
  chainId: number;
  registry: Address;
  marketplace?: Address | null;
  oracle?: Address | null;
  publicClient?: PublicClient;
};

export type RuntimeDigestArgs = {
  operator: Address;
  runtime: Address;
  agentId: bigint;
  vault: Address;
  metadataURIHash: Hex;
  nonce: bigint;
  deadline: bigint;
};

export interface DigestReader {
  chainId(): Promise<number>;
  consentNonce(operator: Address): Promise<bigint>;
  runtimeDigest(args: RuntimeDigestArgs): Promise<Hex>;
}

export type ChainOffer = {
  offerId: string;
  requestId: string;
  agentId: string;
  vault: Address;
  aprBps: number;
  installmentCount: number;
  totalRepayment: string;
  collateral: string;
  expiresAt: number;
  status: number;
};

export class ChainError extends Error {
  readonly code: "rpc_unavailable" | "chain_id_mismatch" | "not_configured";
  constructor(code: "rpc_unavailable" | "chain_id_mismatch" | "not_configured", message: string) {
    super(message);
    this.name = "ChainError";
    this.code = code;
  }
}

const STATUS = ["NONE", "RESERVED", "ACCEPTED", "CANCELLED", "REJECTED", "EXPIRED", "REPLACED"] as const;
const AGENT_STATUS = ["NONE", "ACTIVE", "PAUSED", "RETIRED"] as const;

export class ChainReader implements DigestReader {
  readonly client: PublicClient;
  readonly chainIdValue: number;
  readonly registry: Address;
  readonly marketplace: Address | null;
  readonly oracle: Address | null;

  constructor(options: ChainReaderOptions) {
    this.client =
      options.publicClient ??
      createPublicClient({
        chain: defineChain({
          id: options.chainId,
          name: `instifi-${options.chainId}`,
          nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
          rpcUrls: { default: { http: [options.rpcUrl] } },
        }),
        transport: http(options.rpcUrl),
        pollingInterval: 500,
      });
    this.chainIdValue = options.chainId;
    this.registry = options.registry;
    this.marketplace = options.marketplace ?? null;
    this.oracle = options.oracle ?? null;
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
      const block = await this.client.getBlock({ blockTag: "latest" });
      return Number(block.timestamp);
    } catch {
      throw new ChainError("rpc_unavailable", "latest block could not be read");
    }
  }

  async consentNonce(operator: Address): Promise<bigint> {
    try {
      return (await this.client.readContract({
        address: this.registry,
        abi: registryAbi,
        functionName: "consentNonce",
        args: [operator],
      })) as bigint;
    } catch {
      throw new ChainError("rpc_unavailable", "consent nonce could not be read");
    }
  }

  async runtimeDigest(args: RuntimeDigestArgs): Promise<Hex> {
    try {
      return (await this.client.readContract({
        address: this.registry,
        abi: registryAbi,
        functionName: "runtimeDigest",
        args: [
          args.operator,
          args.runtime,
          args.agentId,
          args.vault,
          args.metadataURIHash,
          args.nonce,
          args.deadline,
        ],
      })) as Hex;
    } catch {
      throw new ChainError("rpc_unavailable", "runtime digest could not be read");
    }
  }

  async agentIdOfWallet(wallet: Address): Promise<string> {
    try {
      const id = (await this.client.readContract({
        address: this.registry,
        abi: registryAbi,
        functionName: "agentIdOfWallet",
        args: [wallet],
      })) as bigint;
      return id.toString();
    } catch {
      throw new ChainError("rpc_unavailable", "agent id could not be read");
    }
  }

  async getAgent(agentId: string): Promise<AgentRecord | null> {
    try {
      const agent = (await this.client.readContract({
        address: this.registry,
        abi: registryAbi,
        functionName: "getAgent",
        args: [BigInt(agentId)],
      })) as {
        operator: Address;
        runtime: Address;
        vault: Address;
        status: number;
        registeredAt: bigint;
        updatedAt: bigint;
        metadataURI: string;
      };
      if (agent.operator.toLowerCase() === "0x0000000000000000000000000000000000000000") return null;
      return {
        agentId,
        operator: agent.operator.toLowerCase() as Address,
        runtime: agent.runtime.toLowerCase() as Address,
        vault: agent.vault.toLowerCase() as Address,
        status: AGENT_STATUS[agent.status] ?? "NONE",
        metadataURI: agent.metadataURI,
        eligible: agent.status === 1,
      };
    } catch {
      throw new ChainError("rpc_unavailable", "agent could not be read");
    }
  }

  async isEligible(agentId: string): Promise<boolean> {
    try {
      return (await this.client.readContract({
        address: this.registry,
        abi: registryAbi,
        functionName: "isEligible",
        args: [BigInt(agentId)],
      })) as boolean;
    } catch {
      throw new ChainError("rpc_unavailable", "agent eligibility could not be read");
    }
  }

  async activeOffer(requestId: string, agentId: string): Promise<string | null> {
    if (!this.marketplace) throw new ChainError("not_configured", "marketplace address is not configured");
    try {
      const offerId = (await this.client.readContract({
        address: this.marketplace,
        abi: marketplaceAbi,
        functionName: "activeOffer",
        args: [BigInt(requestId), BigInt(agentId)],
      })) as bigint;
      return offerId === 0n ? null : offerId.toString();
    } catch {
      throw new ChainError("rpc_unavailable", "active offer could not be read");
    }
  }

  async getOffer(offerId: string): Promise<ChainOffer | null> {
    if (!this.marketplace) throw new ChainError("not_configured", "marketplace address is not configured");
    try {
      const offer = (await this.client.readContract({
        address: this.marketplace,
        abi: marketplaceAbi,
        functionName: "getOffer",
        args: [BigInt(offerId)],
      })) as {
        vault: Address;
        aprBps: number;
        installmentCount: number;
        status: number;
        reserved: number;
        requestId: bigint;
        agentId: bigint;
        expiresAt: bigint;
        createdAt: bigint;
        emiAmount: bigint;
        totalRepayment: bigint;
        collateralAmountRequired: bigint;
      };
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
        status: offer.status,
      };
    } catch {
      throw new ChainError("rpc_unavailable", "offer could not be read");
    }
  }

  async getRequest(requestId: string): Promise<RequestTerms | null> {
    if (!this.marketplace) throw new ChainError("not_configured", "marketplace address is not configured");
    try {
      const request = (await this.client.readContract({
        address: this.marketplace,
        abi: marketplaceAbi,
        functionName: "getRequest",
        args: [BigInt(requestId)],
      })) as {
        borrower: Address;
        durationMonths: number;
        maxAprBps: number;
        status: number;
        reserved: number;
        createdAt: bigint;
        expiresAt: bigint;
        loanId: bigint;
        principal: bigint;
        maxMonthlyPayment: bigint;
        maxCollateralAmount: bigint;
      };
      if (request.borrower.toLowerCase() === "0x0000000000000000000000000000000000000000") return null;
      return {
        requestId,
        chainId: this.chainIdValue,
        marketplace: this.marketplace,
        borrower: request.borrower.toLowerCase() as Address,
        principal: request.principal.toString(),
        durationMonths: Number(request.durationMonths),
        maxAprBps: Number(request.maxAprBps),
        maxInstallment: request.maxMonthlyPayment.toString(),
        maxCollateral: request.maxCollateralAmount.toString(),
        createdAt: Number(request.createdAt),
        expiresAt: Number(request.expiresAt),
        status: ["NONE", "OPEN", "FUNDED", "CANCELLED", "EXPIRED"][request.status] ?? "NONE",
        loanId: request.loanId === 0n ? null : request.loanId.toString(),
      };
    } catch {
      throw new ChainError("rpc_unavailable", "request could not be read");
    }
  }

  async vaultAccounting(vault: Address): Promise<VaultAccounting> {
    try {
      const [available, reserved, disbursed, principalRepaid, interestReceived] = await Promise.all([
        this.client.readContract({ address: vault, abi: vaultAbi, functionName: "availableLiquidity" }),
        this.client.readContract({ address: vault, abi: vaultAbi, functionName: "totalReserved" }),
        this.client.readContract({ address: vault, abi: vaultAbi, functionName: "totalDisbursed" }),
        this.client.readContract({ address: vault, abi: vaultAbi, functionName: "principalRepaid" }),
        this.client.readContract({ address: vault, abi: vaultAbi, functionName: "interestReceived" }),
      ]);
      return {
        availableLiquidity: (available as bigint).toString(),
        totalReserved: (reserved as bigint).toString(),
        totalDisbursed: (disbursed as bigint).toString(),
        principalRepaid: (principalRepaid as bigint).toString(),
        interestReceived: (interestReceived as bigint).toString(),
      };
    } catch {
      throw new ChainError("rpc_unavailable", "vault accounting could not be read");
    }
  }

  async oraclePrice(): Promise<{ price: bigint; updatedAt: number; maxAgeSeconds: number }> {
    if (!this.oracle) throw new ChainError("not_configured", "oracle address is not configured");
    try {
      const [price, updatedAt, maxAge] = await Promise.all([
        this.client.readContract({ address: this.oracle, abi: oracleAbi, functionName: "freshPrice" }),
        this.client.readContract({ address: this.oracle, abi: oracleAbi, functionName: "updatedAt" }),
        this.client.readContract({ address: this.oracle, abi: oracleAbi, functionName: "maxAge" }),
      ]);
      return {
        price: price as bigint,
        updatedAt: Number(updatedAt as bigint),
        maxAgeSeconds: Number(maxAge as bigint),
      };
    } catch {
      throw new ChainError("rpc_unavailable", "oracle could not be read");
    }
  }

  async waitForReceipt(hash: Hex, timeoutMs = 90_000) {
    try {
      return await this.client.waitForTransactionReceipt({ hash, timeout: timeoutMs });
    } catch {
      throw new ChainError("rpc_unavailable", "transaction receipt timed out");
    }
  }

  async getTransactionReceipt(hash: Hex) {
    try {
      return await this.client.getTransactionReceipt({ hash });
    } catch {
      return null;
    }
  }
}

export function toOfferView(offer: ChainOffer): OfferView {
  return {
    offerId: offer.offerId,
    requestId: offer.requestId,
    agentId: offer.agentId,
    vault: offer.vault,
    aprBps: offer.aprBps,
    installmentCount: offer.installmentCount,
    totalRepayment: offer.totalRepayment,
    collateral: offer.collateral,
    expiresAt: offer.expiresAt,
    status: STATUS[offer.status] ?? "NONE",
  };
}