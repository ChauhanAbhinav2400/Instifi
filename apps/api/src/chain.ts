import {
  createPublicClient,
  decodeAbiParameters,
  defineChain,
  http,
  keccak256,
  toHex,
  type Address,
  type Hex,
  type Log,
  type PublicClient,
} from "viem";
import { AppError } from "./errors.ts";
import type { ApiConfig } from "./config.ts";

export interface TransactionReceiptView {
  status: "success" | "reverted";
  blockNumber: string;
  /** Raw logs, when the reader has them; the tx sync decodes them. */
  logs?: readonly Log[];
}

export interface OracleReading {
  price: string | null;
  updatedAt: number | null;
  maxAgeSeconds: number;
  fresh: boolean;
  blockNumber: string;
  error: string | null;
}

export interface ChainReads {
  readonly available: boolean;
  /**
   * The same reads without the read-through cache. Set by the caching wrapper;
   * a caller that must see the state right after a receipt reads through it.
   */
  readonly uncached?: ChainReads;
  blockNumber(): Promise<string>;
  chainId(): Promise<number | null>;
  getRequest(requestId: string): Promise<Record<string, unknown> | null>;
  getOffer(offerId: string): Promise<Record<string, unknown> | null>;
  getRequestOfferIds(requestId: string): Promise<string[]>;
  requestTermsHash(requestId: string): Promise<Hex | null>;
  offerTermsHash(offerId: string): Promise<Hex | null>;
  getLoan(loanId: string): Promise<Record<string, unknown> | null>;
  getSchedule(loanId: string): Promise<Array<Record<string, unknown>>>;
  nextDue(loanId: string): Promise<number | null>;
  amountDue(loanId: string): Promise<string | null>;
  outstanding(loanId: string): Promise<string | null>;
  loanHealth(loanId: string): Promise<{ collateralValue: string; obligation: string; liquidatable: boolean } | null>;
  getAgent(agentId: string): Promise<Record<string, unknown> | null>;
  isEligible(agentId: string): Promise<boolean | null>;
  agentIdOfWallet(wallet: Address): Promise<string | null>;
  runtimeDigest(input: {
    operator: Address;
    runtime: Address;
    agentId: string;
    vault: Address;
    metadataURIHash: Hex;
    nonce: string;
    deadline: number;
  }): Promise<Hex | null>;
  consentNonce(wallet: Address): Promise<string>;
  metadataHashes(agentId: string): Promise<{ metadataHash: Hex; policyHash: Hex } | null>;
  /** The hashes pinned by this transaction, or null when it pinned none. */
  metadataHashesFromTx(
    txHash: Hex,
    agentId: string,
  ): Promise<{ metadataHash: Hex; policyHash: Hex } | null>;
  vaultAccounting(vault: Address): Promise<{
    available: string;
    reserved: string;
    disbursed: string;
    principalRepaid: string;
    interestReceived: string;
  } | null>;
  poolLiquidity(): Promise<string | null>;
  poolHaircutBps(): Promise<number | null>;
  oracle(): Promise<OracleReading>;
  transactionReceipt(txHash: Hex): Promise<TransactionReceiptView | null>;
  maxLtvBps(): Promise<number | null>;
  minPrincipal(): Promise<string | null>;
  maxPrincipal(): Promise<string | null>;
  loanInterval(): Promise<number | null>;
  loanGrace(): Promise<number | null>;
  liquidationThresholdBps(): Promise<number | null>;
  balanceOf(token: Address, account: Address): Promise<string | null>;
  nativeBalance(account: Address): Promise<string | null>;
  /** Highest ids on chain, so a fresh database can hydrate from the deployment. */
  counts(): Promise<{ agents: number; requests: number; offers: number; loans: number } | null>;
  allowance(token: Address, owner: Address, spender: Address): Promise<string | null>;
  /** Whether bytecode is deployed at the address; null when it cannot be read. */
  hasCode(address: Address): Promise<boolean | null>;
}

const ERC20_ABI = [
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "allowance", stateMutability: "view", inputs: [{ type: "address" }, { type: "address" }], outputs: [{ type: "uint256" }] },
] as const;

const CONTRACT_ABIS: Record<string, readonly unknown[]> = {
  CreditMarketplace: [
    { type: "function", name: "requestCount", stateMutability: "view", inputs: [], outputs: [{ type: "uint64" }] },
    { type: "function", name: "offerCount", stateMutability: "view", inputs: [], outputs: [{ type: "uint64" }] },
    {
      type: "function",
      name: "getRequest",
      stateMutability: "view",
      inputs: [{ type: "uint64" }],
      outputs: [
        {
          type: "tuple",
          components: [
            { type: "address", name: "borrower" },
            { type: "uint32", name: "durationMonths" },
            { type: "uint16", name: "maxAprBps" },
            { type: "uint8", name: "status" },
            { type: "uint8", name: "reserved" },
            { type: "uint64", name: "createdAt" },
            { type: "uint64", name: "expiresAt" },
            { type: "uint64", name: "loanId" },
            { type: "uint256", name: "principal" },
            { type: "uint256", name: "maxMonthlyPayment" },
            { type: "uint256", name: "maxCollateralAmount" },
          ],
        },
      ],
    },
    {
      type: "function",
      name: "getOffer",
      stateMutability: "view",
      inputs: [{ type: "uint64" }],
      outputs: [
        {
          type: "tuple",
          components: [
            { type: "address", name: "vault" },
            { type: "uint16", name: "aprBps" },
            { type: "uint8", name: "installmentCount" },
            { type: "uint8", name: "status" },
            { type: "uint8", name: "reserved" },
            { type: "uint64", name: "requestId" },
            { type: "uint64", name: "agentId" },
            { type: "uint64", name: "expiresAt" },
            { type: "uint64", name: "createdAt" },
            { type: "uint256", name: "emiAmount" },
            { type: "uint256", name: "totalRepayment" },
            { type: "uint256", name: "collateralAmountRequired" },
          ],
        },
      ],
    },
    {
      type: "function",
      name: "getRequestOffers",
      stateMutability: "view",
      inputs: [{ type: "uint64" }],
      outputs: [{ type: "uint64[]" }],
    },
    {
      type: "function",
      name: "requestTermsHash",
      stateMutability: "view",
      inputs: [{ type: "uint64" }],
      outputs: [{ type: "bytes32" }],
    },
    {
      type: "function",
      name: "offerTermsHash",
      stateMutability: "view",
      inputs: [{ type: "uint64" }],
      outputs: [{ type: "bytes32" }],
    },
    { type: "function", name: "maxLtvBps", stateMutability: "view", inputs: [], outputs: [{ type: "uint16" }] },
    { type: "function", name: "MIN_PRINCIPAL", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
    { type: "function", name: "MAX_PRINCIPAL", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  ],
  InstallmentLoan: [
    { type: "function", name: "loanCount", stateMutability: "view", inputs: [], outputs: [{ type: "uint64" }] },
    {
      type: "function",
      name: "getLoan",
      stateMutability: "view",
      inputs: [{ type: "uint64" }],
      outputs: [
        {
          type: "tuple",
          components: [
            { type: "address", name: "borrower" },
            { type: "uint16", name: "aprBps" },
            { type: "uint8", name: "installmentCount" },
            { type: "uint8", name: "status" },
            { type: "uint64", name: "startedAt" },
            { type: "address", name: "vault" },
            { type: "uint32", name: "paidCount" },
            { type: "uint64", name: "requestId" },
            { type: "uint256", name: "principal" },
            { type: "uint256", name: "emiAmount" },
            { type: "uint256", name: "totalRepayment" },
            { type: "uint256", name: "collateralAmount" },
            { type: "uint256", name: "principalPaid" },
            { type: "uint256", name: "interestPaid" },
            { type: "uint256", name: "paid" },
            { type: "uint256", name: "recovery" },
            { type: "uint256", name: "badDebt" },
          ],
        },
      ],
    },
    {
      type: "function",
      name: "getSchedule",
      stateMutability: "view",
      inputs: [{ type: "uint64" }],
      outputs: [
        {
          type: "tuple[]",
          components: [
            { type: "uint256", name: "principal" },
            { type: "uint256", name: "interest" },
            { type: "uint64", name: "dueAt" },
            { type: "uint64", name: "paidAt" },
          ],
        },
      ],
    },
    { type: "function", name: "nextDue", stateMutability: "view", inputs: [{ type: "uint64" }], outputs: [{ type: "uint64" }] },
    { type: "function", name: "amountDue", stateMutability: "view", inputs: [{ type: "uint64" }], outputs: [{ type: "uint256" }] },
    { type: "function", name: "outstanding", stateMutability: "view", inputs: [{ type: "uint64" }], outputs: [{ type: "uint256" }] },
    {
      type: "function",
      name: "health",
      stateMutability: "view",
      inputs: [{ type: "uint64" }],
      outputs: [{ type: "uint256" }, { type: "uint256" }, { type: "bool" }],
    },
    { type: "function", name: "interval", stateMutability: "view", inputs: [], outputs: [{ type: "uint64" }] },
    { type: "function", name: "grace", stateMutability: "view", inputs: [], outputs: [{ type: "uint64" }] },
    {
      type: "function",
      name: "LIQUIDATION_THRESHOLD_BPS",
      stateMutability: "view",
      inputs: [],
      outputs: [{ type: "uint16" }],
    },
  ],
  LenderAgentRegistry: [
    { type: "function", name: "agentCount", stateMutability: "view", inputs: [], outputs: [{ type: "uint64" }] },
    {
      type: "function",
      name: "getAgent",
      stateMutability: "view",
      inputs: [{ type: "uint64" }],
      outputs: [
        {
          type: "tuple",
          components: [
            { type: "address", name: "operator" },
            { type: "address", name: "runtime" },
            { type: "address", name: "vault" },
            { type: "uint8", name: "status" },
            { type: "uint64", name: "registeredAt" },
            { type: "uint64", name: "updatedAt" },
            { type: "string", name: "metadataURI" },
          ],
        },
      ],
    },
    { type: "function", name: "isEligible", stateMutability: "view", inputs: [{ type: "uint64" }], outputs: [{ type: "bool" }] },
    {
      type: "function",
      name: "agentIdOfWallet",
      stateMutability: "view",
      inputs: [{ type: "address" }],
      outputs: [{ type: "uint64" }],
    },
    {
      type: "function",
      name: "runtimeDigest",
      stateMutability: "view",
      inputs: [
        { type: "address" },
        { type: "address" },
        { type: "uint64" },
        { type: "address" },
        { type: "bytes32" },
        { type: "uint256" },
        { type: "uint64" },
      ],
      outputs: [{ type: "bytes32" }],
    },
    {
      type: "function",
      name: "consentNonce",
      stateMutability: "view",
      inputs: [{ type: "address" }],
      outputs: [{ type: "uint256" }],
    },
  ],
  MetadataRegistry: [
    {
      type: "function",
      name: "hashesOf",
      stateMutability: "view",
      inputs: [{ type: "uint64" }],
      outputs: [
        {
          type: "tuple",
          components: [
            { type: "bytes32", name: "metadataHash" },
            { type: "bytes32", name: "policyHash" },
            { type: "uint64", name: "updatedAt" },
          ],
        },
      ],
    },
  ],
  LenderVault: [
    {
      type: "function",
      name: "accounting",
      stateMutability: "view",
      inputs: [],
      outputs: [
        { type: "uint256" },
        { type: "uint256" },
        { type: "uint256" },
        { type: "uint256" },
        { type: "uint256" },
      ],
    },
  ],
  LiquidationPool: [
    { type: "function", name: "availableLiquidity", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
    { type: "function", name: "haircutBps", stateMutability: "view", inputs: [], outputs: [{ type: "uint16" }] },
  ],
  ChainlinkOracleAdapter: [
    { type: "function", name: "freshPrice", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
    { type: "function", name: "price", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
    { type: "function", name: "updatedAt", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
    { type: "function", name: "maxAge", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
    { type: "function", name: "value", stateMutability: "view", inputs: [{ type: "uint256" }], outputs: [{ type: "uint256" }] },
  ],
  FixedPriceOracle: [
    { type: "function", name: "freshPrice", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
    { type: "function", name: "price", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
    { type: "function", name: "updatedAt", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
    { type: "function", name: "maxAge", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
    { type: "function", name: "value", stateMutability: "view", inputs: [{ type: "uint256" }], outputs: [{ type: "uint256" }] },
  ],
};

class UnavailableChain implements ChainReads {
  readonly available = false;
  private fail(): never {
    throw new AppError("unavailable", "Chain RPC is not configured for this deployment.");
  }
  async blockNumber(): Promise<string> { return "0"; }
  async chainId(): Promise<number | null> { return null; }
  async getRequest(): Promise<Record<string, unknown> | null> { this.fail(); }
  async getOffer(): Promise<Record<string, unknown> | null> { this.fail(); }
  async getRequestOfferIds(): Promise<string[]> { return []; }
  async requestTermsHash(): Promise<Hex | null> { return null; }
  async offerTermsHash(): Promise<Hex | null> { return null; }
  async getLoan(): Promise<Record<string, unknown> | null> { this.fail(); }
  async getSchedule(): Promise<Array<Record<string, unknown>>> { return []; }
  async nextDue(): Promise<number | null> { return null; }
  async amountDue(): Promise<string | null> { return null; }
  async outstanding(): Promise<string | null> { return null; }
  async loanHealth(): Promise<{ collateralValue: string; obligation: string; liquidatable: boolean } | null> { return null; }
  async getAgent(): Promise<Record<string, unknown> | null> { return null; }
  async isEligible(): Promise<boolean | null> { return null; }
  async agentIdOfWallet(): Promise<string | null> { return null; }
  async runtimeDigest(): Promise<Hex | null> { return null; }
  async consentNonce(): Promise<string> { return "0"; }
  async metadataHashes(): Promise<{ metadataHash: Hex; policyHash: Hex } | null> { return null; }
  async metadataHashesFromTx(): Promise<{ metadataHash: Hex; policyHash: Hex } | null> { return null; }
  async vaultAccounting(): Promise<{ available: string; reserved: string; disbursed: string; principalRepaid: string; interestReceived: string } | null> { return null; }
  async poolLiquidity(): Promise<string | null> { return null; }
  async poolHaircutBps(): Promise<number | null> { return null; }
  async oracle(): Promise<OracleReading> {
    return {
      price: null,
      updatedAt: null,
      maxAgeSeconds: 3_600,
      fresh: false,
      blockNumber: "0",
      error: "rpc_not_configured",
    };
  }
  async transactionReceipt(): Promise<TransactionReceiptView | null> { return null; }
  async maxLtvBps(): Promise<number | null> { return null; }
  async minPrincipal(): Promise<string | null> { return null; }
  async maxPrincipal(): Promise<string | null> { return null; }
  async loanInterval(): Promise<number | null> { return null; }
  async loanGrace(): Promise<number | null> { return null; }
  async liquidationThresholdBps(): Promise<number | null> { return null; }
  async balanceOf(): Promise<string | null> { return null; }
  async nativeBalance(): Promise<string | null> { return null; }
  async counts(): Promise<{ agents: number; requests: number; offers: number; loans: number } | null> {
    return null;
  }
  async allowance(): Promise<string | null> { return null; }
  async hasCode(): Promise<boolean | null> { return null; }
}

class ViemChain implements ChainReads {
  readonly available = true;

  constructor(
    private readonly client: PublicClient,
    private readonly contracts: Record<string, Address>,
    private readonly oracleConfig: ApiConfig["oracle"],
  ) {}

  private address(name: string): Address | null {
    return this.contracts[name] ?? null;
  }

  private async readContract(
    contract: string,
    fn: string,
    args: readonly unknown[] = [],
    addressOverride?: Address,
  ): Promise<unknown> {
    const address = addressOverride ?? this.address(contract);
    if (!address) {
      throw new AppError("not_configured", `Contract ${contract} is not present in the deployment manifest.`);
    }
    const abi = CONTRACT_ABIS[contract];
    if (!abi) throw new AppError("not_configured", `No ABI registered for ${contract}.`);
    try {
      return await this.client.readContract({
        address,
        abi: abi as never,
        functionName: fn,
        args: args as never,
      });
    } catch (error) {
      throw mapChainError(error);
    }
  }

  async blockNumber(): Promise<string> {
    return (await this.client.getBlockNumber()).toString();
  }

  async chainId(): Promise<number | null> {
    try {
      return await this.client.getChainId();
    } catch {
      return null;
    }
  }

  async getRequest(requestId: string): Promise<Record<string, unknown> | null> {
    const value = (await this.readContract("CreditMarketplace", "getRequest", [BigInt(requestId)])) as
      | Record<string, unknown>
      | null;
    if (!value || isEmptyStruct(value, "borrower", "createdAt")) return null;
    return normalizeTuple(value);
  }

  async getOffer(offerId: string): Promise<Record<string, unknown> | null> {
    const value = (await this.readContract("CreditMarketplace", "getOffer", [BigInt(offerId)])) as
      | Record<string, unknown>
      | null;
    if (!value || isEmptyStruct(value, "vault", "createdAt")) return null;
    return normalizeTuple(value);
  }

  async getRequestOfferIds(requestId: string): Promise<string[]> {
    const ids = (await this.readContract("CreditMarketplace", "getRequestOffers", [
      BigInt(requestId),
    ])) as bigint[];
    return ids.map((id) => id.toString());
  }

  async requestTermsHash(requestId: string): Promise<Hex | null> {
    return (await this.readContract("CreditMarketplace", "requestTermsHash", [
      BigInt(requestId),
    ])) as Hex;
  }

  async offerTermsHash(offerId: string): Promise<Hex | null> {
    return (await this.readContract("CreditMarketplace", "offerTermsHash", [BigInt(offerId)])) as Hex;
  }

  async getLoan(loanId: string): Promise<Record<string, unknown> | null> {
    const value = (await this.readContract("InstallmentLoan", "getLoan", [BigInt(loanId)])) as
      | Record<string, unknown>
      | null;
    if (!value || isEmptyStruct(value, "borrower", "startedAt")) return null;
    return normalizeTuple(value);
  }

  async getSchedule(loanId: string): Promise<Array<Record<string, unknown>>> {
    const rows = (await this.readContract("InstallmentLoan", "getSchedule", [BigInt(loanId)])) as Array<
      Record<string, unknown>
    >;
    return rows.map(normalizeTuple);
  }

  async nextDue(loanId: string): Promise<number | null> {
    return Number(await this.readContract("InstallmentLoan", "nextDue", [BigInt(loanId)]));
  }

  async amountDue(loanId: string): Promise<string | null> {
    return String(await this.readContract("InstallmentLoan", "amountDue", [BigInt(loanId)]));
  }

  async outstanding(loanId: string): Promise<string | null> {
    return String(await this.readContract("InstallmentLoan", "outstanding", [BigInt(loanId)]));
  }

  async loanHealth(
    loanId: string,
  ): Promise<{ collateralValue: string; obligation: string; liquidatable: boolean } | null> {
    const [collateralValue, obligation, liquidatable] = (await this.readContract(
      "InstallmentLoan",
      "health",
      [BigInt(loanId)],
    )) as [bigint, bigint, boolean];
    return {
      collateralValue: collateralValue.toString(),
      obligation: obligation.toString(),
      liquidatable,
    };
  }

  async getAgent(agentId: string): Promise<Record<string, unknown> | null> {
    const value = (await this.readContract("LenderAgentRegistry", "getAgent", [BigInt(agentId)])) as
      | Record<string, unknown>
      | null;
    if (!value || isEmptyStruct(value, "operator", "registeredAt")) return null;
    return normalizeTuple(value);
  }

  async isEligible(agentId: string): Promise<boolean | null> {
    return Boolean(await this.readContract("LenderAgentRegistry", "isEligible", [BigInt(agentId)]));
  }

  async agentIdOfWallet(wallet: Address): Promise<string | null> {
    const id = (await this.readContract("LenderAgentRegistry", "agentIdOfWallet", [wallet])) as bigint;
    return id === 0n ? null : id.toString();
  }

  async runtimeDigest(input: {
    operator: Address;
    runtime: Address;
    agentId: string;
    vault: Address;
    metadataURIHash: Hex;
    nonce: string;
    deadline: number;
  }): Promise<Hex | null> {
    return (await this.readContract("LenderAgentRegistry", "runtimeDigest", [
      input.operator,
      input.runtime,
      BigInt(input.agentId),
      input.vault,
      input.metadataURIHash,
      BigInt(input.nonce),
      BigInt(input.deadline),
    ])) as Hex;
  }

  async consentNonce(wallet: Address): Promise<string> {
    return String(await this.readContract("LenderAgentRegistry", "consentNonce", [wallet]));
  }

  async metadataHashesFromTx(
    txHash: Hex,
    agentId: string,
  ): Promise<{ metadataHash: Hex; policyHash: Hex } | null> {
    const registry = this.address("MetadataRegistry");
    if (!registry) return null;
    try {
      const receipt = await this.client.getTransactionReceipt({ hash: txHash });
      if (receipt.status !== "success") return null;
      return metadataHashesFromLogs(receipt.logs as never, registry, agentId);
    } catch {
      return null;
    }
  }

  async metadataHashes(agentId: string): Promise<{ metadataHash: Hex; policyHash: Hex } | null> {
    if (!this.address("MetadataRegistry")) return null;
    const value = (await this.readContract("MetadataRegistry", "hashesOf", [BigInt(agentId)])) as
      | { metadataHash: Hex; policyHash: Hex }
      | null;
    if (!value) return null;
    return { metadataHash: value.metadataHash, policyHash: value.policyHash };
  }

  async vaultAccounting(vault: Address): Promise<{
    available: string;
    reserved: string;
    disbursed: string;
    principalRepaid: string;
    interestReceived: string;
  } | null> {
    const [available, reserved, disbursed, principalRepaid, interestReceived] = (await this.readContract(
      "LenderVault",
      "accounting",
      [],
      vault,
    )) as [bigint, bigint, bigint, bigint, bigint];
    return {
      available: available.toString(),
      reserved: reserved.toString(),
      disbursed: disbursed.toString(),
      principalRepaid: principalRepaid.toString(),
      interestReceived: interestReceived.toString(),
    };
  }

  async poolLiquidity(): Promise<string | null> {
    if (!this.address("LiquidationPool")) return null;
    return String(await this.readContract("LiquidationPool", "availableLiquidity"));
  }

  async poolHaircutBps(): Promise<number | null> {
    if (!this.address("LiquidationPool")) return null;
    return Number(await this.readContract("LiquidationPool", "haircutBps"));
  }

  async oracle(): Promise<OracleReading> {
    const blockNumber = await this.blockNumber();
    if (!this.oracleConfig.address || this.oracleConfig.address === "0x0000000000000000000000000000000000000000") {
      return {
        price: null,
        updatedAt: null,
        maxAgeSeconds: this.oracleConfig.maxAgeSeconds,
        fresh: false,
        blockNumber,
        error: "oracle_not_configured",
      };
    }
    try {
      const [price, updatedAt, maxAge] = await Promise.all([
        this.readContract(this.oracleConfig.contractName, "price", [], this.oracleConfig.address),
        this.readContract(this.oracleConfig.contractName, "updatedAt", [], this.oracleConfig.address),
        this.readContract(this.oracleConfig.contractName, "maxAge", [], this.oracleConfig.address),
      ]);
      const priceValue = String(price);
      const updated = Number(updatedAt);
      const maxAgeSeconds = Number(maxAge);
      const now = Math.floor(Date.now() / 1000);
      const age = updated > 0 ? Math.max(0, now - updated) : null;
      const fresh = priceValue !== "0" && age !== null && age <= maxAgeSeconds;
      return {
        price: priceValue,
        updatedAt: updated > 0 ? updated : null,
        maxAgeSeconds,
        fresh,
        blockNumber,
        error: fresh ? null : "oracle_stale",
      };
    } catch (error) {
      return {
        price: null,
        updatedAt: null,
        maxAgeSeconds: this.oracleConfig.maxAgeSeconds,
        fresh: false,
        blockNumber,
        error: (error as Error).message,
      };
    }
  }

  async transactionReceipt(txHash: Hex): Promise<TransactionReceiptView | null> {
    try {
      const receipt = await this.client.getTransactionReceipt({ hash: txHash });
      return {
        status: receipt.status === "success" ? "success" : "reverted",
        blockNumber: receipt.blockNumber.toString(),
        logs: receipt.logs,
      };
    } catch {
      return null;
    }
  }

  async maxLtvBps(): Promise<number | null> {
    return Number(await this.readContract("CreditMarketplace", "maxLtvBps"));
  }

  async minPrincipal(): Promise<string | null> {
    return String(await this.readContract("CreditMarketplace", "MIN_PRINCIPAL"));
  }

  async maxPrincipal(): Promise<string | null> {
    return String(await this.readContract("CreditMarketplace", "MAX_PRINCIPAL"));
  }

  async loanInterval(): Promise<number | null> {
    return Number(await this.readContract("InstallmentLoan", "interval"));
  }

  async loanGrace(): Promise<number | null> {
    return Number(await this.readContract("InstallmentLoan", "grace"));
  }

  async liquidationThresholdBps(): Promise<number | null> {
    return Number(await this.readContract("InstallmentLoan", "LIQUIDATION_THRESHOLD_BPS"));
  }

  async balanceOf(token: Address, account: Address): Promise<string | null> {
    try {
      return String(
        await this.client.readContract({
          address: token,
          abi: ERC20_ABI,
          functionName: "balanceOf",
          args: [account],
        }),
      );
    } catch {
      return null;
    }
  }

  async nativeBalance(account: Address): Promise<string | null> {
    try {
      return String(await this.client.getBalance({ address: account }));
    } catch {
      return null;
    }
  }

  async hasCode(address: Address): Promise<boolean | null> {
    try {
      const code = await this.client.getCode({ address });
      return code !== undefined && code !== "0x";
    } catch {
      return null;
    }
  }

  async counts(): Promise<{ agents: number; requests: number; offers: number; loans: number } | null> {
    try {
      const [agents, requests, offers, loans] = await Promise.all([
        this.readContract("LenderAgentRegistry", "agentCount"),
        this.readContract("CreditMarketplace", "requestCount"),
        this.readContract("CreditMarketplace", "offerCount"),
        this.readContract("InstallmentLoan", "loanCount"),
      ]);
      return {
        agents: Number(agents),
        requests: Number(requests),
        offers: Number(offers),
        loans: Number(loans),
      };
    } catch {
      return null;
    }
  }

  async allowance(token: Address, owner: Address, spender: Address): Promise<string | null> {
    try {
      return String(
        await this.client.readContract({
          address: token,
          abi: ERC20_ABI,
          functionName: "allowance",
          args: [owner, spender],
        }),
      );
    } catch {
      return null;
    }
  }
}

/**
 * Read-through cache in front of the chain.
 *
 * The console polls agents, oracle, balances and health every few seconds, and
 * each of those reads several contracts. A public Hedera RPC answers 429 long
 * before that is sustainable, and a throttled read used to hold the request for
 * its whole timeout. Entries stay fresh for 10 seconds; after that the expired
 * value is returned immediately and refreshed in the background, so a poll never
 * waits on the RPC and concurrent callers share one in-flight request per key.
 */
const CACHED_READS = new Set<string>([
  "blockNumber", "chainId", "counts", "oracle", "getAgent", "getRequest", "getOffer",
  "getLoan", "getSchedule", "requestTermsHash", "offerTermsHash", "loanHealth",
  "nextDue", "amountDue", "outstanding", "isEligible", "agentIdOfWallet",
  "vaultAccounting", "balanceOf", "allowance", "maxLtvBps", "minPrincipal",
  "maxPrincipal", "loanInterval", "loanGrace", "liquidationThresholdBps",
]);

/**
 * Reads whose answer only changes on redeploy. They are refreshed rarely so the
 * per-poll budget goes to balances, agents and the oracle instead.
 */
const STATIC_READS = new Set<string>([
  "chainId", "maxLtvBps", "minPrincipal", "maxPrincipal", "loanInterval",
  "loanGrace", "liquidationThresholdBps", "counts",
]);

/**
 * Reads a user watches right after a transaction. They keep a much shorter
 * freshness window so invalidating `/api/balances` does not answer with the
 * pre-transaction value from the cache.
 */
const SHORT_READS = new Set<string>([
  "balanceOf", "allowance", "nativeBalance", "vaultAccounting", "poolLiquidity",
]);

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

const HASHES_SET_TOPIC = keccak256(
  toHex("HashesSet(uint64,bytes32,bytes32,uint64)"),
) as Hex;

/**
 * Read the pinned hashes out of a receipt's logs. A registration transaction
 * hash alone proves nothing: the operator can pass any successful hash, so the
 * confirm step must see the MetadataRegistry event for this agent and these
 * hashes before it records the hash.
 */
export function metadataHashesFromLogs(
  logs: Array<{ address: string; topics: readonly string[]; data: string }>,
  registry: string,
  agentId: string,
): { metadataHash: Hex; policyHash: Hex } | null {
  for (const log of logs) {
    if (log.address.toLowerCase() !== registry.toLowerCase()) continue;
    if ((log.topics[0] ?? "").toLowerCase() !== HASHES_SET_TOPIC.toLowerCase()) continue;
    const topicAgent = log.topics[1];
    if (!topicAgent) continue;
    try {
      if (BigInt(topicAgent) !== BigInt(agentId)) continue;
      const [metadataHash, policyHash] = decodeAbiParameters(
        [{ type: "bytes32" }, { type: "bytes32" }, { type: "uint64" }],
        log.data as Hex,
      ) as [Hex, Hex, bigint];
      return { metadataHash, policyHash };
    } catch {
      continue;
    }
  }
  return null;
}

/**
 * The contract returns a zero-filled struct for an id it never saw instead of
 * reverting. Treating that as "found" hands the console a fabricated record
 * with a zero borrower, zero principal and status NONE.
 */
export function isEmptyStruct(raw: Record<string, unknown>, addressField: string, stampField: string): boolean {
  const address = String(raw[addressField] ?? "").toLowerCase();
  return address === ZERO_ADDRESS || address === "" || Number(raw[stampField] ?? 0) === 0;
}

export function cachedChain(inner: ChainReads, ttlMs: number): ChainReads {
  const cache = new Map<string, { value: Promise<unknown>; at: number }>();
  const lastGood = new Map<string, unknown>();
  const refreshing = new Map<string, Promise<unknown>>();
  let blockedUntil = 0;
  let cooldownMs = 30_000;

  const isRateLimit = (error: unknown) =>
    /429|too many requests|rate limit/i.test(String((error as Error)?.message ?? error));

  return new Proxy(inner, {
    get(target, property, receiver) {
      if (property === "uncached") return target;
      const value = Reflect.get(target, property, receiver);
      if (typeof property !== "string" || !CACHED_READS.has(property) || typeof value !== "function") {
        return typeof value === "function" ? value.bind(target) : value;
      }
      return (...args: unknown[]) => {
        const key = `${property}:${JSON.stringify(args)}`;
        const now = Date.now();

        // A public RPC that said 429 needs silence, not retries. Keep serving the
        // last known value so the console stays readable while the window resets.
        if (now < blockedUntil) {
          if (lastGood.has(key)) return Promise.resolve(lastGood.get(key));
          return Promise.reject(new Error("rpc_rate_limited"));
        }

        const readName = property;
        const ttl = STATIC_READS.has(readName) ? 60_000 : SHORT_READS.has(readName) ? 3_000 : ttlMs;

        const hit = cache.get(key);
        if (hit && now - hit.at < ttl) return hit.value;

        // One refresh per key at a time: a burst of pollers shares one RPC call
        // instead of queueing a request each.
        const refresh = () => {
          const pending = refreshing.get(key);
          if (pending) return pending;
          const call = (async () => {
            try {
              const result = await (value as (...inner: unknown[]) => Promise<unknown>).apply(target, args);
              lastGood.set(key, result);
              cooldownMs = 30_000;
              cache.set(key, { value: Promise.resolve(result), at: Date.now() });
              return result;
            } catch (error) {
              cache.delete(key);
              if (isRateLimit(error)) {
                blockedUntil = Date.now() + cooldownMs;
                cooldownMs = Math.min(cooldownMs * 2, 120_000);
              }
              throw error;
            } finally {
              refreshing.delete(key);
            }
          })();
          refreshing.set(key, call);
          return call;
        };

        // Stale-while-revalidate: an expired entry is answered immediately and
        // refreshed behind the response. A five-second poll used to block for the
        // whole RPC round-trip every single time, which is what felt slow.
        // Short reads are the ones a user re-reads right after a write (the
        // faucet, a deposit): answering those stale kept the balance strip on
        // the pre-transaction value for a whole poll cycle, so they wait.
        if (lastGood.has(key) && !SHORT_READS.has(readName)) {
          void refresh().catch(() => undefined);
          return Promise.resolve(lastGood.get(key));
        }

        return refresh();
      };
    },
  }) as ChainReads;
}

function normalizeTuple(value: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    out[key] = typeof item === "bigint" ? item.toString() : item;
  }
  return out;
}

function mapChainError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  const message = (error as Error)?.message ?? "Chain read failed.";
  if (/revert|execution reverted/i.test(message)) {
    return new AppError("simulation_reverted", message.slice(0, 300));
  }
  if (/timeout|ETIMEDOUT|ECONNREFUSED|fetch failed/i.test(message)) {
    return new AppError("unavailable", "Chain RPC is unavailable.");
  }
  return new AppError("unavailable", message.slice(0, 300));
}

export function createChain(config: ApiConfig): ChainReads {
  if (!config.rpcUrl) return new UnavailableChain();
  const chain = defineChain({
    id: config.chainId,
    name: config.network === "hedera-testnet" ? "Hedera Testnet" : "Anvil Test",
    nativeCurrency:
      config.chainId === 296
        ? { name: "HBAR", symbol: "HBAR", decimals: 18 }
        : { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [config.rpcUrl] } },
  });
  const client = createPublicClient({
    chain,
    // Fail fast: a public RPC that answers 429 must not hold a request for 15s.
    transport: http(config.rpcUrl, { timeout: 5_000, retryCount: 0 }),
  }) as PublicClient;
  return cachedChain(new ViemChain(client, config.contracts, config.oracle), 10_000);
}