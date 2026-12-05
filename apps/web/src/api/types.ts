/**
 * API contract for the InstiFi web client.
 *
 * The plan (`40-web.md`) defines these shapes. Timestamps are typed as
 * `Timestamp` because the API has served both ISO strings and Unix seconds;
 * every formatter accepts either and never guesses.
 */

export type Address = `0x${string}`;
export type Timestamp = string | number;
export type Atomic = string;

export type ApiErrorCode =
  | "validation_failed"
  | "not_found"
  | "conflict"
  | "duplicate"
  | "needs_association"
  | "unauthorized"
  | "rate_limited"
  | "idempotency_key_required"
  | "not_configured"
  | "capability_unavailable"
  | "oracle_stale"
  | "manifest_invalid"
  | "upstream_unavailable"
  | "internal";

export type Capabilities = {
  hts: boolean;
  hcs: boolean;
  ens: boolean;
  x402: boolean;
  chainlink: boolean;
  postgres: boolean;
  model: boolean;
};

export type AppConfig = {
  schemaVersion: "instifi.api";
  name: "InstiFi";
  network: "hedera-testnet" | "hedera-local" | "anvil-test";
  networkLabel: string;
  chainId: number;
  rpcUrl: string;
  explorerUrl?: string;
  nativeCurrency: { name: string; symbol: string; decimals: 18 };
  loanAsset: { symbol: "iUSDC"; decimals: 6; kind: "hts" | "local-mock"; tokenId?: string };
  collateralAsset: { symbol: "tWETH"; decimals: 18; address: Address };
  contracts: {
    CreditMarketplace: Address;
    InstallmentLoan: Address;
    LenderAgentRegistry: Address;
    LenderVaultFactory?: Address;
    MetadataRegistry?: Address;
    CollateralEscrow: Address;
    LoanToken: Address;
    CollateralToken: Address;
    LiquidationPool?: Address;
  };
  schedule: { graceSeconds: number; liquidationThresholdBps: number };
  requestLimits: {
    minPrincipal: Atomic;
    maxPrincipal: Atomic;
    minMonths: number;
    maxMonths: number;
    maxAprBps: number;
  };
  capabilities: Capabilities;
  topics?: { market: string; decisions: string; economics: string };
  protocolVersion?: string;
  oracle?: { kind: string; source: string; maxAgeSeconds: number };
  indexer?: { cursor: string; lagBlocks: number; healthy: boolean };
};

export type Health = {
  status: "ok" | "degraded" | "down";
  checkedAt: Timestamp;
  capabilities: Capabilities;
  reasons: Array<{ code: string; message: string }>;
};

export type IdentityStatus = "VERIFIED" | "UNVERIFIED" | "FAILED" | "NOT_CONFIGURED" | "PENDING" | "STALE" | "MISMATCH" | "REVOKED" | "RESOLUTION_ERROR";
export type AgentStatus = "ACTIVE" | "PAUSED" | "RETIRED";

export type VaultAccounting = {
  availableLiquidity: Atomic;
  totalReserved: Atomic;
  totalDisbursed: Atomic;
  principalRepaid: Atomic;
  interestReceived: Atomic;
  outstandingPrincipal: Atomic;
  badDebt: Atomic;
};

export type AgentProfile = {
  name: string;
  description: string;
  services: Array<{ name: string; description: string }>;
};

export type Decision = {
  decisionId: string;
  agentId: string;
  requestId: string;
  action: "BID" | "ABSTAIN" | "REPRICE" | "CANCEL" | "BUY_REPORT";
  stage: string;
  rationale: string;
  policyHash: Address;
  model: string;
  revision: number;
  oraclePrice: string;
  oracleAgeSeconds: number;
  liquidity: string;
  competitors: number;
  aprBps?: number;
  guardrail?: string;
  error?: string;
  txHash?: Address;
  paymentTx?: Address;
  reportHash?: Address;
  timestamp: Timestamp;
  evidence: { verified: boolean; source: string; sequence?: number; consensusTimestamp?: Timestamp };
};

export type AgentSummary = {
  agentId: string;
  operator: Address;
  runtime: Address;
  vault: Address;
  status: AgentStatus;
  profile: AgentProfile | null;
  identity: { status: IdentityStatus; ensName: string | null; reason: string | null };
  vaultAccounting: VaultAccounting;
  lastDecision: {
    decisionId: string;
    action: string;
    requestId?: string;
    createdAt: Timestamp;
    rationale?: string;
    txHash?: Address;
  } | null;
  registeredAt: Timestamp | null;
  /** Last signed heartbeat, and whether it is inside the liveness window. */
  lastSeenAt?: Timestamp | null;
  online?: boolean;
};

export type AgentDetail = AgentSummary & { recentDecisions: Decision[] };

export type RequestStatus = "OPEN" | "FILLED" | "CANCELLED" | "EXPIRED";
export type FinancingRequest = {
  requestId: string;
  borrower: Address;
  principal: Atomic;
  durationMonths: number;
  maxAprBps: number;
  maxMonthlyPayment: Atomic;
  maxInstallment?: Atomic;
  maxCollateral: Atomic;
  expiresAt: Timestamp;
  status: RequestStatus;
  termsHash: Address;
  createdAt: Timestamp;
  txHash?: Address;
  offerCount?: number;
};

export type OfferStatus = "RESERVED" | "ACCEPTED" | "CANCELLED" | "EXPIRED" | "REJECTED";
export type Offer = {
  offerId: string;
  requestId: string;
  agentId: string;
  status: OfferStatus;
  aprBps: number;
  installment: Atomic;
  totalRepayment: Atomic;
  collateralRequired: Atomic;
  reservedAmount: Atomic;
  expiresAt: Timestamp;
  cleanupPending: boolean;
  txHash: Address;
};

export type LoanStatus = "ACTIVE" | "REPAID" | "DEFAULTED" | "LIQUIDATED";
export type Installment = {
  index: number;
  principal: Atomic;
  interest: Atomic;
  amount?: Atomic;
  dueAt: Timestamp;
  paidAt: Timestamp | null;
  status?: "PAID" | "DUE" | "FUTURE";
};

export type Loan = {
  loanId: string;
  requestId: string;
  borrower: Address;
  agentId?: string;
  vault: Address;
  principal: Atomic;
  aprBps: number;
  total: string;
  paid: string;
  principalPaid: string;
  outstandingPrincipal: string;
  outstandingObligation: string;
  installmentCount: number;
  paidCount: number;
  collateral: string;
  status: LoanStatus;
  nextDueAt: Timestamp | null;
  graceSeconds: number;
  amountDue: string;
  nextInstallmentIndex: number | null;
  paymentWindowClosesAt: Timestamp | null;
  paymentWindowClosed?: boolean;
  schedule: Installment[];
  recovery?: string;
  badDebt?: string;
  txHash?: Address;
};

export type OnboardingStatus =
  | "INVITED"
  | "JOINED"
  | "CONSENTED"
  | "REGISTERED"
  | "EXPIRED"
  | "CANCELLED";

export type OnboardingRecord = {
  inviteId: string;
  status: OnboardingStatus;
  operator: Address;
  runtime: Address;
  vault?: Address;
  profile: AgentProfile;
  policy: Record<string, unknown>;
  policyHash: Address;
  metadataURI: string;
  metadataHash: Address;
  deadline: Timestamp;
  consent: { digest: Address; signature: Address; signedAt: Timestamp } | null;
  registration: { agentId: string; vault: Address; txHash: Address } | null;
  createdAt: Timestamp;
  updatedAt: Timestamp;
};

export type HcsMessage = {
  id: string;
  topic: "market" | "decisions";
  sequence: number;
  consensusTimestamp: Timestamp;
  kind: string;
  requestId?: string;
  agentId?: string;
  txHash?: Address;
  payload: Record<string, unknown>;
  verified: boolean;
};

export type HcsActivity = {
  status: "ok" | "degraded" | "not_configured";
  topics: { market: string; decisions: string } | null;
  relay: { checkedAt: Timestamp; lastSequence: number } | null;
  messages: HcsMessage[];
  error?: { code: string; message: string };
};

export type EconomicsEntry = {
  id: string;
  category: string;
  classification: "external" | "internal" | "seed" | "refund";
  amount: Atomic;
  asset: string;
  status: string;
  transactionId: string;
  evidence: string;
};

export type Economics = {
  status: "ok" | "incomplete";
  generatedAt: Timestamp;
  reason: string | null;
  assets: Record<
    string,
    {
      receipts: Atomic;
      externalRevenue: Atomic;
      internalTransfers: Atomic;
      seedCapital: Atomic;
      refunds: Atomic;
    }
  >;
  entries: EconomicsEntry[];
  gaps: string[];
};

export type LiquidationSummary = {
  pool: Address | null;
  totalRecovered: Atomic;
  totalBadDebt: Atomic;
  liquidatedLoanCount: number;
  lastLiquidationAt: Timestamp | null;
  oracle: { stale: boolean; ageSeconds: number } | null;
};

export type FleetStatus = {
  agents: AgentSummary[];
  onboarding: OnboardingRecord[];
  managedRunner: { available: false; reason: string };
};

export type Balances = {
  address: Address;
  native: Atomic;
  loan: Atomic;
  collateral: Atomic;
  associated: boolean | null;
};

export type OracleSnapshot = {
  price: string;
  decimals: number;
  updatedAt: Timestamp;
  ageSeconds: number;
  stale: boolean;
  source: string;
};

export type Diagnostics = {
  checkedAt: Timestamp;
  api: { version: string; uptimeSeconds: number; status: string };
  network: { name: string; chainId: number; rpcHost: string; blockNumber: string; explorerUrl?: string };
  capabilities: Capabilities;
  manifest: {
    schemaVersion: string;
    deploymentBlock: string;
    oracle: { kind: string; source: string; maxAge: number };
  };
  contracts: Record<string, { address: Address; codePresent: boolean }>;
  oracle: OracleSnapshot;
  indexer: { lastBlock: string; lagBlocks: number; status: string };
  database: { status: string; migrations: string; latencyMs: number };
  mcp: { enabled: boolean; url: string; tools: string[] };
  hcs: {
    configured: boolean;
    marketTopic?: string;
    decisionsTopic?: string;
    cursor?: { sequence: number; consensusTimestamp: Timestamp };
  };
};

export type ProjectionKind =
  | "market"
  | "loans"
  | "balances"
  | "agents"
  | "onboarding"
  | "decisions"
  | "economics"
  | "health";

export type ProjectionEvent = {
  kinds: ProjectionKind[];
  at: Timestamp;
};
