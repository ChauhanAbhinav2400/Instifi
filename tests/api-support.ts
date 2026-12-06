import { MemoryStore } from "../apps/api/src/store.ts";
import type { ApiConfig } from "../apps/api/src/config.ts";
import type { ChainReads, OracleReading, TransactionReceiptView } from "../apps/api/src/chain.ts";
import type {
  AgentRecord,
  LoanRecord,
  OfferRecord,
  OnchainAgent,
  OnchainMetadata,
  RequestRecord,
} from "../apps/api/src/types.ts";
import { encodeDigest } from "../apps/api/src/hashing.ts";

export const ADDR = (value: number): `0x${string}` =>
  `0x${value.toString(16).padStart(40, "0")}` as `0x${string}`;
export const HASH = (value: number): `0x${string}` =>
  `0x${value.toString(16).padStart(64, "0")}` as `0x${string}`;

export const CLOCK = 1_800_000_000;

export const OPERATOR_KEY =
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as const;
export const RUNTIME_KEY =
  "0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba" as const;

export interface TestConfig extends ApiConfig {}

export function testConfig(overrides: Partial<ApiConfig> = {}): ApiConfig {
  const contracts = {
    CreditMarketplace: ADDR(1),
    InstallmentLoan: ADDR(2),
    LenderAgentRegistry: ADDR(3),
    CollateralToken: ADDR(4),
    CollateralEscrow: ADDR(5),
    LiquidationPool: ADDR(6),
    LoanToken: ADDR(7),
    ...(overrides.contracts ?? {}),
  };
  const capabilities = {
    hts: false,
    hcs: false,
    ens: false,
    x402: false,
    chainlink: false,
    postgres: false,
    model: false,
    ...(overrides.capabilities ?? {}),
  };
  return {
    network: "anvil-test",
    chainId: 31337,
    rpcUrl: null,
    manifestPath: "test",
    manifestError: null,
    deploymentBlock: null,
    contracts,
    loanAsset: { symbol: "iUSDC", decimals: 6, kind: "local-mock", tokenId: null, address: ADDR(7) },
    collateralAsset: { symbol: "tWETH", decimals: 18, address: ADDR(4) },
    oracle: {
      kind: "simulation",
      source: "test-oracle",
      maxAgeSeconds: 3_600,
      address: ADDR(8),
      contractName: "FixedPriceOracle",
    },
    topics: null,
    schedule: {
      intervalSeconds: 2_592_000,
      graceSeconds: 259_200,
      liquidationThresholdBps: 8_500,
      maxInstallments: 36,
    },
    publicOrigin: "http://127.0.0.1:5173",
    apiBase: "http://127.0.0.1:4000",
    corsOrigins: ["http://127.0.0.1:5173"],
    capabilities,
    missingCapabilities: Object.entries(capabilities)
      .filter(([, enabled]) => !enabled)
      .map(([name]) => name),
    ensEnabled: false,
    ...overrides,
  };
}

export class FakeChain implements ChainReads {
  readonly available = true;
  block = "1234601";
  price = "3200000000000000000000";
  priceUpdatedAt: number;
  maxAge = 3_600;
  agents = new Map<string, OnchainAgent>();
  receipts = new Map<string, TransactionReceiptView>();
  metadata = new Map<string, OnchainMetadata>();
  accounting = new Map<
    string,
    { available: string; reserved: string; disbursed: string; principalRepaid: string; interestReceived: string }
  >();
  requests = new Map<string, Record<string, unknown>>();
  offers = new Map<string, Record<string, unknown>>();
  loans = new Map<string, Record<string, unknown>>();
  schedules = new Map<string, Array<Record<string, unknown>>>();
  metadataTx = new Map<string, OnchainMetadata>();
  poolLiquidityValue = "100000000000";
  poolHaircut = 1_000;

  constructor(private readonly now: () => number) {
    this.priceUpdatedAt = now() - 30;
  }

  async blockNumber(): Promise<string> {
    return this.block;
  }
  async chainId(): Promise<number | null> {
    return 31337;
  }
  async nativeBalance(account: `0x${string}`): Promise<string | null> {
    return "1000000000000000000";
  }
  async counts(): Promise<{ agents: number; requests: number; offers: number; loans: number } | null> {
    return {
      agents: this.agents.size,
      requests: this.requests.size,
      offers: this.offers.size,
      loans: this.loans.size,
    };
  }
  async getRequest(requestId: string): Promise<Record<string, unknown> | null> {
    return this.requests.get(requestId) ?? null;
  }
  async getOffer(offerId: string): Promise<Record<string, unknown> | null> {
    return this.offers.get(offerId) ?? null;
  }
  async getRequestOfferIds(): Promise<string[]> {
    return [];
  }
  async requestTermsHash(): Promise<`0x${string}` | null> {
    return null;
  }
  async offerTermsHash(): Promise<`0x${string}` | null> {
    return null;
  }
  async getLoan(loanId: string): Promise<Record<string, unknown> | null> {
    return this.loans.get(loanId) ?? null;
  }
  async getSchedule(loanId: string): Promise<Array<Record<string, unknown>>> {
    return this.schedules.get(loanId) ?? [];
  }
  async nextDue(): Promise<number | null> {
    return null;
  }
  async amountDue(): Promise<string | null> {
    return null;
  }
  async outstanding(): Promise<string | null> {
    return null;
  }
  async loanHealth(): Promise<{ collateralValue: string; obligation: string; liquidatable: boolean } | null> {
    return null;
  }
  async getAgent(agentId: string): Promise<Record<string, unknown> | null> {
    const agent = this.agents.get(agentId);
    return agent ? ({ ...agent } as unknown as Record<string, unknown>) : null;
  }
  async isEligible(agentId: string): Promise<boolean | null> {
    const agent = this.agents.get(agentId);
    return agent ? agent.status === "ACTIVE" : null;
  }
  async agentIdOfWallet(): Promise<string | null> {
    return null;
  }
  async runtimeDigest(input: {
    operator: `0x${string}`;
    runtime: `0x${string}`;
    agentId: string;
    vault: `0x${string}`;
    metadataURIHash: `0x${string}`;
    nonce: string;
    deadline: number;
  }): Promise<`0x${string}` | null> {
    return encodeDigest({
      operator: input.operator,
      runtime: input.runtime,
      agentId: BigInt(input.agentId),
      vault: input.vault,
      metadataURIHash: input.metadataURIHash,
      nonce: BigInt(input.nonce),
      deadline: BigInt(input.deadline),
    });
  }
  async consentNonce(): Promise<string> {
    return "0";
  }
  async metadataHashes(agentId: string): Promise<OnchainMetadata | null> {
    return this.metadata.get(agentId) ?? null;
  }
  async metadataHashesFromTx(txHash: string, agentId: string): Promise<OnchainMetadata | null> {
    return this.metadataTx.get(`${txHash.toLowerCase()}:${agentId}`) ?? null;
  }
  async vaultAccounting(vault: string): Promise<{
    available: string;
    reserved: string;
    disbursed: string;
    principalRepaid: string;
    interestReceived: string;
  } | null> {
    const existing = this.accounting.get(vault.toLowerCase());
    if (existing) return existing;
    return {
      available: "25000000000",
      reserved: "0",
      disbursed: "0",
      principalRepaid: "0",
      interestReceived: "0",
    };
  }
  async poolLiquidity(): Promise<string | null> {
    return this.poolLiquidityValue;
  }
  async poolHaircutBps(): Promise<number | null> {
    return this.poolHaircut;
  }
  async oracle(): Promise<OracleReading> {
    const age = Math.max(0, this.now() - this.priceUpdatedAt);
    return {
      price: this.price,
      updatedAt: this.priceUpdatedAt,
      maxAgeSeconds: this.maxAge,
      fresh: age <= this.maxAge,
      blockNumber: this.block,
      error: null,
    };
  }
  async transactionReceipt(txHash: `0x${string}`): Promise<TransactionReceiptView | null> {
    return this.receipts.get(txHash.toLowerCase()) ?? null;
  }
  async maxLtvBps(): Promise<number | null> {
    return 8_000;
  }
  async minPrincipal(): Promise<string | null> {
    return "1000000";
  }
  async maxPrincipal(): Promise<string | null> {
    return "1000000000000000";
  }
  async loanInterval(): Promise<number | null> {
    return 2_592_000;
  }
  async loanGrace(): Promise<number | null> {
    return 259_200;
  }
  async liquidationThresholdBps(): Promise<number | null> {
    return 8_500;
  }
  async balanceOf(): Promise<string | null> {
    return "1000000000000";
  }
  async allowance(): Promise<string | null> {
    return "0";
  }
  async hasCode(): Promise<boolean | null> {
    return true;
  }

  registerMetadataTx(txHash: string, agentId: string, hashes: OnchainMetadata): void {
    this.metadataTx.set(`${txHash.toLowerCase()}:${agentId}`, hashes);
  }

  registerAgent(input: {
    agentId: string;
    txHash: `0x${string}`;
    operator: `0x${string}`;
    runtime: `0x${string}`;
    vault: `0x${string}`;
    metadataURI: string;
    metadataHash?: `0x${string}`;
    policyHash?: `0x${string}`;
    status?: "ACTIVE" | "PAUSED" | "RETIRED" | number;
    now: number;
  }): void {
    this.agents.set(input.agentId, {
      agentId: input.agentId,
      operator: input.operator,
      runtime: input.runtime,
      vault: input.vault,
      status: input.status ?? "ACTIVE",
      metadataURI: input.metadataURI,
      registeredAt: input.now,
      updatedAt: input.now,
    });
    this.receipts.set(input.txHash.toLowerCase(), { status: "success", blockNumber: this.block });
    if (input.metadataHash && input.policyHash) {
      this.metadata.set(input.agentId, {
        metadataHash: input.metadataHash,
        policyHash: input.policyHash,
      });
    }
  }
}

export function agentRecord(overrides: Partial<AgentRecord> = {}): AgentRecord {
  return {
    agentId: "7",
    chainId: 31337,
    operator: ADDR(0xa1),
    runtime: ADDR(0xa2),
    vault: ADDR(0xa3),
    status: "ACTIVE",
    name: "Northwind Credit",
    description: "Fixed-rate testnet lender",
    metadataURI: "http://127.0.0.1:4000/api/agents/onboard/registration.json",
    metadataHash: HASH(0x11),
    policyHash: HASH(0x22),
    registeredAt: CLOCK - 86_400,
    onboardingId: "0".repeat(32),
    consentDeadline: CLOCK + 86_400,
    registrationTxHash: HASH(0x33),
    lastDecision: null,
    accounting: null,
    ...overrides,
  };
}

export function requestRecord(overrides: Partial<RequestRecord> = {}): RequestRecord {
  return {
    requestId: "42",
    chainId: 31337,
    marketplace: ADDR(1),
    borrower: ADDR(0xb1),
    principal: "5000000000",
    loanToken: ADDR(7),
    collateralToken: ADDR(4),
    durationMonths: 12,
    maxAprBps: 1_800,
    maxInstallment: "470000000",
    maxCollateral: "3000000000000000000",
    createdAt: CLOCK - 3_600,
    expiresAt: CLOCK + 86_400,
    termsHash: HASH(0x44),
    status: "OPEN",
    loanId: null,
    createdTxHash: null,
    ...overrides,
  };
}

export function offerRecord(overrides: Partial<OfferRecord> = {}): OfferRecord {
  return {
    offerId: "17",
    requestId: "42",
    agentId: "7",
    agentAddress: ADDR(0xa2),
    vault: ADDR(0xa3),
    aprBps: 950,
    installmentCount: 12,
    installment: "438417559",
    finalInstallment: "438417563",
    totalRepayment: "5261010712",
    collateral: "2200000000000000000",
    reservedAmount: "5000000000",
    expiresAt: CLOCK + 3_600,
    status: "RESERVED",
    termsHash: HASH(0x55),
    createdAt: CLOCK - 600,
    txHash: null,
    ...overrides,
  };
}

export function loanRecord(overrides: Partial<LoanRecord> = {}): LoanRecord {
  const interval = 2_592_000;
  const grace = 259_200;
  const startedAt = CLOCK - 3 * interval + 1_000;
  const schedule = Array.from({ length: 12 }, (_, index) => {
    const amount = BigInt(index === 11 ? "438417563" : "438417559");
    const basePrincipal = 416_666_666n;
    const principal = index === 11 ? 5_000_000_000n - basePrincipal * 11n : basePrincipal;
    const interest = amount - principal;
    const dueAt = startedAt + (index + 1) * interval;
    return {
      index: index + 1,
      principal: principal.toString(),
      interest: interest.toString(),
      amount: amount.toString(),
      dueAt,
      graceEndsAt: dueAt + grace,
      paidAt: index < 3 ? dueAt - 600 : null,
      status: "UPCOMING" as const,
      txHash: null,
    };
  });
  return {
    loanId: "11",
    requestId: "42",
    offerId: "17",
    agentId: "7",
    chainId: 31337,
    borrower: ADDR(0xb1),
    vault: ADDR(0xa3),
    loanToken: ADDR(7),
    collateralToken: ADDR(4),
    principal: "5000000000",
    aprBps: 950,
    installmentCount: 12,
    installment: "438417559",
    finalInstallment: "438417563",
    total: "5261010712",
    collateral: "2200000000000000000",
    paidCount: 3,
    paid: "1315252677",
    principalPaid: "1205999985",
    interestPaid: "109252692",
    outstandingPrincipal: "3794000015",
    outstandingObligation: "3945758035",
    startedAt,
    nextDue: startedAt + 4 * interval,
    amountDue: "438417559",
    graceSeconds: grace,
    status: "ACTIVE",
    recovery: null,
    badDebt: null,
    recoveredPrincipal: null,
    recoveredInterest: null,
    liquidatedAt: null,
    liquidationTxHash: null,
    schedule,
    payments: schedule
      .filter((row) => row.paidAt !== null)
      .map((row) => ({
        installmentIndex: row.index,
        amount: row.amount,
        principal: row.principal,
        interest: row.interest,
        paidAt: row.paidAt!,
        txHash: HASH(0x66 + row.index),
        blockNumber: "1234500",
        logIndex: row.index,
      })),
    ...overrides,
  };
}

export function seededStore(input: {
  agents?: AgentRecord[];
  requests?: RequestRecord[];
  offers?: OfferRecord[];
  loans?: LoanRecord[];
} = {}): MemoryStore {
  const store = new MemoryStore();
  store.seed(input);
  return store;
}