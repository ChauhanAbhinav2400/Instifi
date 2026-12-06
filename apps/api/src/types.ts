import type {
  AgentStatus,
  DecisionView,
  InstallmentStatus,
  LoanStatus,
  OnboardingStatus,
  OfferStatus,
  OracleView,
  Profile,
  RequestStatus,
} from "./schemas.ts";

export type Address = `0x${string}`;
export type Hex = `0x${string}`;

export interface OnboardingRecord {
  id: string;
  chainId: number;
  registry: Address;
  status: OnboardingStatus;
  operator: Address;
  runtime: Address;
  vault: Address;
  profile: Profile;
  metadataURI: string;
  metadataHash: Hex;
  policyHash: Hex;
  deadline: number;
  expiresAt: number;
  digest: Hex | null;
  consent: Hex | null;
  agentId: string | null;
  txHash: Hex | null;
  hashTxHash: Hex | null;
  cancelledAt: number | null;
  registeredAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface LastDecision {
  decisionId: Hex;
  action: string;
  requestId: string | null;
  timestamp: number;
}

export interface VaultAccounting {
  availableLiquidity: string;
  totalReserved: string;
  totalDisbursed: string;
  principalRepaid: string;
  interestReceived: string;
  asOfBlock: string;
}

export interface AgentRecord {
  agentId: string;
  chainId: number;
  operator: Address;
  runtime: Address;
  vault: Address;
  status: AgentStatus;
  name: string | null;
  description: string | null;
  metadataURI: string | null;
  metadataHash: Hex | null;
  policyHash: Hex | null;
  registeredAt: number | null;
  onboardingId: string | null;
  consentDeadline: number | null;
  registrationTxHash: Hex | null;
  lastDecision: LastDecision | null;
  /** Unix seconds of the last signed heartbeat; null when never seen. */
  lastSeenAt?: number | null;
  accounting: VaultAccounting | null;
}

export interface RequestRecord {
  requestId: string;
  chainId: number;
  marketplace: Address;
  borrower: Address;
  principal: string;
  loanToken: Address;
  collateralToken: Address;
  durationMonths: number;
  maxAprBps: number;
  maxInstallment: string;
  maxCollateral: string;
  createdAt: number;
  expiresAt: number;
  termsHash: Hex;
  status: RequestStatus;
  loanId: string | null;
  createdTxHash: Hex | null;
}

export interface OfferRecord {
  offerId: string;
  requestId: string;
  agentId: string;
  agentAddress: Address;
  vault: Address;
  aprBps: number;
  installmentCount: number;
  installment: string;
  finalInstallment: string;
  totalRepayment: string;
  collateral: string;
  reservedAmount: string;
  expiresAt: number;
  status: OfferStatus;
  termsHash: Hex;
  createdAt: number;
  txHash: Hex | null;
}

export interface InstallmentRecord {
  index: number;
  principal: string;
  interest: string;
  amount: string;
  dueAt: number;
  graceEndsAt: number;
  paidAt: number | null;
  status: InstallmentStatus;
  txHash: Hex | null;
}

export interface PaymentRecord {
  installmentIndex: number;
  amount: string;
  principal: string;
  interest: string;
  paidAt: number;
  txHash: Hex;
  blockNumber: string;
  logIndex: number;
}

export interface LoanRecord {
  loanId: string;
  requestId: string;
  offerId: string;
  agentId: string;
  chainId: number;
  borrower: Address;
  vault: Address;
  loanToken: Address;
  collateralToken: Address;
  principal: string;
  aprBps: number;
  installmentCount: number;
  installment: string;
  finalInstallment: string;
  total: string;
  collateral: string;
  paidCount: number;
  paid: string;
  principalPaid: string;
  interestPaid: string;
  outstandingPrincipal: string;
  outstandingObligation: string;
  startedAt: number;
  nextDue: number;
  amountDue: string;
  graceSeconds: number;
  status: LoanStatus;
  recovery: string | null;
  badDebt: string | null;
  recoveredPrincipal: string | null;
  recoveredInterest: string | null;
  liquidatedAt: number | null;
  liquidationTxHash: Hex | null;
  /** Hash of the acceptOffer transaction that created the loan, once indexed. */
  createdTxHash?: Hex | null;
  schedule: InstallmentRecord[];
  payments: PaymentRecord[];
}

export interface DecisionRecord {
  decisionId: string;
  decisionHash: Hex;
  chainId: number;
  registry: Address;
  agentId: string;
  runtime: Address;
  requestId: string | null;
  kind: string;
  action: string;
  terms: { aprBps: number; collateral: string; expiresAt: number } | null;
  policyHash: Hex;
  oracle: { price: string; updatedAt: number } | null;
  observedAt: number;
  txHash: Hex | null;
  reason: string;
  signature: Hex;
  signatureHash: Hex;
  receivedAt: number;
  source: "API" | "HCS";
  hcs: { topicId: string; sequence: string; consensusTimestamp: string } | null;
}

export interface FaucetClaim {
  address: Address;
  chainId: number;
  claimedAt: number;
  tokenAddress: Address;
  /** iUSDC delivered, in atomic units. */
  amountAtomic: string;
  transactionId: string;
  collateralTransactionId: Hex;
  cooldownEndsAt: number;
  /**
   * PENDING: reserved, delivery in flight. PARTIAL: the collateral was minted
   * but the loan asset was not delivered. SENT (or absent): delivered.
   */
  status?: FaucetClaimStatus;
}

export type FaucetClaimStatus = "PENDING" | "SENT" | "PARTIAL";

/** Outcome of atomically taking an address's faucet cooldown window. */
export type FaucetReservation =
  | {
      kind: "reserved";
      /** Identifies the reserved row; pass it back to complete or release. */
      claimedAt: number;
      cooldownEndsAt: number;
      /** Set when resuming a PARTIAL claim: the collateral already delivered. */
      collateralTransactionId: Hex | null;
    }
  | { kind: "cooldown"; existing: FaucetClaim };

export interface OracleSnapshot {
  view: OracleView;
  freshPrice: string | null;
}

export type DecisionRecordView = DecisionView;

export interface AuditEntry {
  namespace: string;
  kind: string;
  id: string;
  payload: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
}

export interface StoreHealth {
  status: "ok" | "unavailable";
  latencyMs: number | null;
  error: string | null;
}

export interface RegistrationInput {
  txHash: Hex;
  agentId: string;
  operator: Address;
  runtime: Address;
  vault: Address;
  metadataURI: string;
  metadataHash: Hex;
  policyHash: Hex;
  status: Extract<AgentStatus, "ACTIVE" | "PAUSED" | "RETIRED" | "PENDING">;
  registeredAt: number;
  receiptStatus: "success" | "reverted";
}

export interface OnchainAgent {
  agentId: string;
  operator: Address;
  runtime: Address;
  vault: Address;
  /** `getAgent` returns the status enum index as a uint8, not its name. */
  status: string | number;
  metadataURI: string;
  registeredAt: number;
  updatedAt: number;
}

export interface OnchainMetadata {
  metadataHash: Hex;
  policyHash: Hex;
}

export interface Receipt {
  status: "success" | "reverted";
  blockNumber: string;
}
