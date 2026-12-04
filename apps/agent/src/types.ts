export type Hex = `0x${string}`;
export type Address = `0x${string}`;

export type PolicyObjective = "preservation" | "competitive" | "yield";

export type PolicyRules = {
  minAprBps: number;
  maxAprBps: number;
  maxPrincipal: string;
  minMonths: number;
  maxMonths: number;
  maxLtvBps: number;
  maxUtilizationBps: number;
  maxRevisions: number;
  repriceCooldownSeconds: number;
  minImprovementBps: number;
  offerValiditySeconds: number;
  oracleMaxAgeSeconds: number;
  validUntil: number | null;
};

export type Policy = {
  schemaVersion: "instifi.lender.policy.v1";
  objective: PolicyObjective;
  rules: PolicyRules;
};

export type PolicyHashInput = Pick<Policy, "schemaVersion" | "objective" | "rules">;

export type InviteStatus =
  | "INVITED"
  | "JOINED"
  | "CONSENTED"
  | "REGISTERED"
  | "EXPIRED"
  | "CANCELLED";

export type InviteRecord = {
  id: string;
  status: InviteStatus;
  chainId: number;
  registry: Address;
  operator: Address;
  runtime: Address;
  metadataURI: string;
  metadataHash: Hex;
  policyHash: Hex;
  deadline: number;
  expiresAt?: number;
  vault?: Address;
  digest?: Hex | null;
  consent?: Hex | null;
  agentId?: string | null;
  txHash?: Hex | null;
  createdAt?: number;
  updatedAt?: number;
};

export type JoinResponse = {
  id: string;
  status: "JOINED";
  digest: Hex;
  vault?: Address;
  metadataURI: string;
  metadataHash: Hex;
  policyHash: Hex;
  deadline: number;
};

export type ConsentResponse = {
  id: string;
  status: "CONSENTED";
  consent?: Hex;
  deadline?: number;
};

export type RegistrationDocument = {
  type?: string;
  name?: string;
  description?: string;
  active?: boolean;
  instifi: {
    chainId?: number;
    registry?: Address;
    operator?: Address;
    runtime?: Address;
    metadataHash?: Hex;
    metadataHashInput: Record<string, unknown>;
    policyHash?: Hex;
    onboardingId?: string;
    agentId?: string;
    vault?: Address;
  };
};

export type RequestTerms = {
  requestId: string;
  chainId?: number;
  marketplace?: Address;
  borrower?: Address;
  principal: string;
  loanToken?: Address;
  collateralToken?: Address;
  durationMonths: number;
  maxAprBps: number;
  maxInstallment?: string;
  maxCollateral?: string;
  createdAt?: number;
  expiresAt: number;
  termsHash?: Hex;
  status: string;
  offerCount?: number;
  bestAprBps?: number | null;
  loanId?: string | null;
};

export type OfferView = {
  offerId: string;
  requestId?: string;
  agentId?: string;
  agentAddress?: Address;
  vault?: Address;
  aprBps: number;
  installmentCount?: number;
  installment?: string;
  finalInstallment?: string;
  totalRepayment?: string;
  collateral?: string;
  expiresAt: number;
  status: string;
  cleanupPending?: boolean;
  reservedAmount?: string;
  termsHash?: Hex;
};

export type OracleView = {
  price: string | null;
  updatedAt: number | null;
  ageSeconds?: number | null;
  maxAgeSeconds?: number;
  fresh: boolean;
  source?: string;
  kind?: string;
};

export type VaultAccounting = {
  availableLiquidity: string;
  totalReserved: string;
  totalDisbursed?: string;
  principalRepaid?: string;
  interestReceived?: string;
};

export type AgentRecord = {
  agentId: string;
  operator: Address;
  runtime: Address;
  vault: Address;
  status: string;
  metadataURI?: string;
  eligible?: boolean;
};

export type RequestDetail = {
  request: RequestTerms;
  offers: OfferView[];
  oracle: OracleView | null;
  asOfBlock?: string;
  stale?: boolean;
};

export type RequestPage = {
  items: RequestTerms[];
  nextCursor: string | null;
  asOfBlock?: string;
  stale?: boolean;
};

export type DecisionKind =
  | "OFFER_SUBMITTED"
  | "OFFER_REPLACED"
  | "OFFER_CANCELLED"
  | "ABSTAINED"
  | "GUARD_REJECTED"
  | "ACTION_FAILED"
  | "POLICY_EXPIRED"
  | "ONBOARDED";

export type DecisionAction =
  | "SUBMIT"
  | "REPLACE"
  | "CANCEL"
  | "ABSTAIN"
  | "REJECT"
  | "FAIL"
  | "EXPIRE"
  | "ONBOARD";

export type UnsignedDecision = {
  schemaVersion: "instifi.decision.v1";
  decisionId: string;
  chainId: number;
  registry: Address;
  agentId: string;
  runtime: Address;
  requestId: string | null;
  kind: DecisionKind;
  action: DecisionAction;
  terms: { aprBps: number; collateral: string; expiresAt: number } | null;
  policyHash: Hex;
  oracle: { price: string; updatedAt: number } | null;
  observedAt: number;
  txHash: Hex | null;
  reason: string;
};

export type SignedDecision = UnsignedDecision & { signature: Hex };

export type DecisionResponse = {
  decisionId: string;
  decisionHash?: Hex;
  status?: string;
  hcs?: string;
  receivedAt?: number;
};

export type GuardReason =
  | "stopped"
  | "policy_hash_mismatch"
  | "policy_expired"
  | "not_registered"
  | "not_eligible"
  | "key_separation"
  | "request_closed"
  | "request_expired"
  | "unsupported_asset"
  | "principal_limit"
  | "term_limit"
  | "installment_limit"
  | "oracle_invalid"
  | "oracle_stale"
  | "ltv_exceeded"
  | "insufficient_liquidity"
  | "utilization_limit"
  | "revision_cap"
  | "cooldown"
  | "no_improvement"
  | "offer_expiry"
  | "apr_out_of_range"
  | "duplicate_offer"
  | "pending_reconciliation"
  | "action_rate_limit"
  | "stale_offer";

export type EngineDecision =
  | {
      kind: "BID";
      action: "SUBMIT";
      aprBps: number;
      collateral: bigint;
      expiresAt: number;
      reason: string;
    }
  | {
      kind: "REPRICE";
      action: "REPLACE";
      offerId: string;
      aprBps: number;
      collateral: bigint;
      expiresAt: number;
      reason: string;
    }
  | {
      kind: "CANCEL";
      action: "CANCEL";
      offerId: string;
      reason: string;
    }
  | {
      kind: "ABSTAIN";
      action: "ABSTAIN";
      reason: GuardReason;
      detail?: string;
      fatal?: boolean;
    };