import { z } from "zod";

export const Atomic = z
  .string()
  .regex(/^(0|[1-9][0-9]*)$/)
  .max(78);
const hexAddress = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const hexBytes32 = z.string().regex(/^0x[0-9a-fA-F]{64}$/);
const hexSignature = z.string().regex(/^0x[0-9a-fA-F]{130}$/);

/** Branded at the type level so viem calls accept the parsed value directly. */
export const Address = hexAddress.transform((value) => value as `0x${string}`);
export const Bytes32 = hexBytes32.transform((value) => value as `0x${string}`);
export const Signature = hexSignature.transform((value) => value as `0x${string}`);
export const UnixSeconds = z.number().int().nonnegative();
export const Bps = z.number().int().min(0).max(10_000);
export const Months = z.number().int().min(1).max(36);
export const PositiveId = z.string().regex(/^[1-9][0-9]*$/);
export const InviteId = z.string().regex(/^[a-f0-9]{32}$/);
export const IncomingId = z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/);

export const PageQuery = z
  .object({
    cursor: z.string().min(1).max(512).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(25),
  })
  .strict();

export const RequestStatus = z.enum(["NONE", "OPEN", "FUNDED", "CANCELLED", "EXPIRED"]);
export const OfferStatus = z.enum([
  "NONE",
  "RESERVED",
  "ACCEPTED",
  "CANCELLED",
  "REJECTED",
  "EXPIRED",
  "REPLACED",
]);
export const LoanStatus = z.enum(["NONE", "ACTIVE", "REPAID", "DEFAULTED", "LIQUIDATED"]);
export const InstallmentStatus = z.enum(["PAID", "DUE", "OVERDUE", "UPCOMING"]);
export const AgentStatus = z.enum(["NONE", "ACTIVE", "PAUSED", "RETIRED", "PENDING"]);
export const OnboardingStatus = z.enum([
  "INVITED",
  "JOINED",
  "CONSENTED",
  "REGISTERED",
  "EXPIRED",
  "CANCELLED",
]);

export const Service = z
  .object({
    name: z.string().min(1).max(64),
    endpoint: z.string().min(1).max(512),
    version: z.string().min(1).max(32).optional(),
  })
  .strict();

/** Exact profile object hashed for `metadataHash` (`20a-api-onboarding.md` §4). */
export const Profile = z
  .object({
    name: z.string().min(1).max(120),
    description: z.string().max(2_000).default(""),
    services: z.array(Service).max(20),
    x402Support: z.boolean().optional(),
  })
  .strict();

export type Profile = z.infer<typeof Profile>;

export const InvitePrepareBody = z
  .object({
    operator: Address,
    runtime: Address,
    vault: Address,
    /** Optional: the operator may leave the display profile to the runtime. */
    profile: Profile.optional(),
    policy: z.record(z.string(), z.unknown()),
    deadline: UnixSeconds,
  })
  .strict();

export const InviteBody = InvitePrepareBody.extend({ signature: Signature }).strict();

export const JoinBody = z
  .object({
    runtime: Address,
    /** Required: without it anyone who knows the invite id could join and pick the profile. */
    signature: Signature,
    signatureDeadline: UnixSeconds,
    /** The runtime may bring its own display profile; it is not policy. */
    profile: Profile.optional(),
  })
  .strict();

export const ConsentBody = z.object({ signature: Signature }).strict();

export const RegistrationTxBody = z
  .object({ txHash: Bytes32, agentId: PositiveId, vault: Address })
  .strict();

export const HeartbeatBody = z
  .object({ observedAt: UnixSeconds, signature: Signature })
  .strict();

export const ConfirmBody = z
  .object({
    txHash: Bytes32,
    agentId: PositiveId,
    vault: Address,
    hashTxHash: Bytes32.optional(),
  })
  .strict();

export const CancelBody = z
  .object({
    operator: Address,
    signature: Signature,
    deadline: UnixSeconds,
  })
  .strict();

export const InviteRecordView = z
  .object({
    id: z.string(),
    status: OnboardingStatus,
    chainId: z.number().int().positive(),
    registry: Address,
    operator: Address,
    runtime: Address,
    profile: Profile,
    metadataURI: z.string().url().max(512),
    metadataHash: Bytes32,
    policyHash: Bytes32,
    deadline: UnixSeconds,
    expiresAt: UnixSeconds,
    digest: Bytes32.nullable().optional(),
    consent: Signature.nullable().optional(),
    agentId: PositiveId.nullable().optional(),
    vault: Address,
    txHash: Bytes32.nullable().optional(),
    hashTxHash: Bytes32.nullable().optional(),
    createdAt: UnixSeconds,
    updatedAt: UnixSeconds,
  })
  .strict();

export const RegistrationDocument = z
  .object({
    type: z.literal("https://eips.ethereum.org/EIPS/eip-8004#registration-v1"),
    name: z.string(),
    description: z.string(),
    services: Profile.shape.services,
    active: z.boolean(),
    x402Support: z.boolean(),
    registrations: z
      .array(
        z
          .object({
            agentId: z.string(),
            agentRegistry: z.string(),
          })
          .strict(),
      )
      .max(20),
    instifi: z
      .object({
        protocolVersion: z.literal("instifi.lender"),
        chainId: z.number().int().positive(),
        registry: Address,
        operator: Address,
        runtime: Address,
        metadataHash: Bytes32,
        metadataHashInput: Profile,
        policyHash: Bytes32,
        onboardingId: z.string(),
        agentId: PositiveId.optional(),
        vault: Address,
      })
      .strict(),
  })
  .strict();

export const RequestTerms = z
  .object({
    requestId: PositiveId,
    chainId: z.number().int().positive(),
    marketplace: Address,
    borrower: Address,
    principal: Atomic,
    loanToken: Address,
    collateralToken: Address,
    durationMonths: Months,
    maxAprBps: Bps,
    maxInstallment: Atomic,
    maxCollateral: Atomic,
    createdAt: UnixSeconds,
    expiresAt: UnixSeconds,
    termsHash: Bytes32,
    status: RequestStatus,
    offerCount: z.number().int().nonnegative(),
    bestAprBps: Bps.nullable(),
    loanId: PositiveId.nullable(),
  })
  .strict();

export const OfferView = z
  .object({
    offerId: PositiveId,
    requestId: PositiveId,
    agentId: PositiveId,
    agentAddress: Address,
    vault: Address,
    aprBps: Bps,
    installmentCount: Months,
    installment: Atomic,
    finalInstallment: Atomic,
    totalRepayment: Atomic,
    collateral: Atomic,
    expiresAt: UnixSeconds,
    status: OfferStatus,
    cleanupPending: z.boolean(),
    reservedAmount: Atomic,
    termsHash: Bytes32,
  })
  .strict();

export const OracleView = z
  .object({
    kind: z.enum(["chainlink", "simulation"]),
    source: z.string(),
    price: Atomic.nullable(),
    updatedAt: UnixSeconds.nullable(),
    ageSeconds: z.number().int().nullable(),
    maxAgeSeconds: z.number().int().positive(),
    fresh: z.boolean(),
    evaluatedAtBlock: Atomic,
  })
  .strict();

export const VaultAccountingView = z
  .object({
    vault: Address,
    availableLiquidity: Atomic,
    totalReserved: Atomic,
    totalDisbursed: Atomic,
    principalRepaid: Atomic,
    interestReceived: Atomic,
    asOfBlock: Atomic,
  })
  .strict();

export const AgentSummary = z
  .object({
    agentId: PositiveId,
    operator: Address,
    runtime: Address,
    vault: Address,
    status: AgentStatus,
    name: z.string().nullable(),
    description: z.string().nullable(),
    metadataURI: z.string().nullable(),
    metadataHash: Bytes32.nullable(),
    policyHash: Bytes32.nullable(),
    registeredAt: UnixSeconds.nullable(),
    lastSeenAt: UnixSeconds.nullable().optional(),
    online: z.boolean().optional(),
    lastDecision: z
      .object({
        decisionId: Bytes32,
        action: z.string(),
        requestId: PositiveId.nullable(),
        timestamp: UnixSeconds,
      })
      .strict()
      .nullable(),
    identity: z
      .object({
        configured: z.boolean(),
        status: z.enum(["VERIFIED", "UNVERIFIED", "NOT_CONFIGURED"]),
        reason: z.string().nullable(),
      })
      .strict(),
    identityConfigured: z.boolean(),
    identityStatus: z.enum(["VERIFIED", "UNVERIFIED", "NOT_CONFIGURED"]),
    vaultAccounting: VaultAccountingView,
  })
  .strict();

export const InstallmentView = z
  .object({
    index: z.number().int().min(1).max(36),
    principal: Atomic,
    interest: Atomic,
    amount: Atomic,
    dueAt: UnixSeconds,
    graceEndsAt: UnixSeconds,
    paidAt: UnixSeconds.nullable(),
    status: InstallmentStatus,
    txHash: Bytes32.nullable(),
  })
  .strict();

export const LoanView = z
  .object({
    loanId: PositiveId,
    requestId: PositiveId,
    chainId: z.number().int().positive(),
    borrower: Address,
    vault: Address,
    /** acceptOffer transaction that created the loan; null until indexed. */
    txHash: Bytes32.nullable(),
    loanToken: Address,
    collateralToken: Address,
    principal: Atomic,
    aprBps: z.number().int().min(0).max(10_000),
    installmentCount: Months,
    installment: Atomic,
    finalInstallment: Atomic,
    total: Atomic,
    collateral: Atomic,
    paidCount: z.number().int().min(0).max(36),
    paid: Atomic,
    principalPaid: Atomic,
    interestPaid: Atomic,
    outstandingPrincipal: Atomic,
    outstandingObligation: Atomic,
    startedAt: UnixSeconds,
    nextDue: UnixSeconds,
    amountDue: Atomic,
    graceSeconds: z.number().int().positive(),
    paymentWindowClosed: z.boolean(),
    payable: z.boolean(),
    status: LoanStatus,
    recovery: Atomic.nullable(),
    badDebt: Atomic.nullable(),
    asOfBlock: Atomic,
    stale: z.boolean(),
  })
  .strict();

export const PaymentView = z
  .object({
    installmentIndex: z.number().int().positive(),
    amount: Atomic,
    principal: Atomic,
    interest: Atomic,
    paidAt: UnixSeconds,
    txHash: Bytes32,
    blockNumber: Atomic,
    logIndex: z.number().int().nonnegative(),
  })
  .strict();

export const DecisionKind = z.enum([
  "OFFER_SUBMITTED",
  "OFFER_REPLACED",
  "OFFER_CANCELLED",
  "ABSTAINED",
  "GUARD_REJECTED",
  "ACTION_FAILED",
  "POLICY_EXPIRED",
  "ONBOARDED",
]);

export const UnsignedDecision = z
  .object({
    schemaVersion: z.literal("instifi.decision.v1"),
    decisionId: z.string().uuid(),
    chainId: z.number().int().positive(),
    registry: Address,
    agentId: PositiveId,
    runtime: Address,
    requestId: PositiveId.nullable(),
    kind: DecisionKind,
    action: z.enum(["SUBMIT", "REPLACE", "CANCEL", "ABSTAIN", "REJECT", "FAIL", "EXPIRE", "ONBOARD"]),
    terms: z
      .object({
        aprBps: Bps,
        collateral: Atomic,
        expiresAt: UnixSeconds,
      })
      .strict()
      .nullable(),
    policyHash: Bytes32,
    oracle: z
      .object({
        price: Atomic,
        updatedAt: UnixSeconds,
      })
      .strict()
      .nullable(),
    observedAt: UnixSeconds,
    txHash: Bytes32.nullable(),
    reason: z.string().min(1).max(200),
  })
  .strict();

export const DecisionBody = UnsignedDecision.extend({ signature: Signature }).strict();

/* ------------------------------------------------------------------ */
/* Prepared action schemas                                             */
/* ------------------------------------------------------------------ */

export const PrepareCreateRequestBody = z
  .object({
    borrower: Address,
    principal: Atomic,
    durationMonths: Months,
    maxAprBps: Bps,
    maxInstallment: Atomic,
    maxCollateral: Atomic,
    expiresAt: UnixSeconds,
  })
  .strict();

export const PrepareOfferBody = z
  .object({
    agentId: PositiveId,
    aprBps: Bps,
    collateral: Atomic,
    expiresAt: UnixSeconds,
  })
  .strict();

export const PrepareReplaceBody = z
  .object({
    offerId: PositiveId,
    agentId: PositiveId,
    aprBps: Bps,
    collateral: Atomic,
    expiresAt: UnixSeconds,
  })
  .strict();

export const PrepareCancelRequestBody = z.object({ borrower: Address }).strict();
export const PrepareAcceptBody = z.object({ borrower: Address }).strict();
export const PrepareRejectBody = z.object({ borrower: Address }).strict();
export const PrepareExpireBody = z.object({}).strict();
export const PrepareCleanupBody = z.object({}).strict();

export const PrepareRepayBody = z
  .object({
    payer: Address,
    amount: Atomic.optional(),
  })
  .strict();

export const PrepareDefaultBody = z.object({ actor: Address }).strict();
export const PrepareLiquidateBody = z.object({ actor: Address }).strict();

/* ------------------------------------------------------------------ */
/* Market / loan read queries                                          */
/* ------------------------------------------------------------------ */

export const RequestListQuery = PageQuery.extend({
  status: RequestStatus.optional(),
  borrower: Address.optional(),
  minPrincipal: Atomic.optional(),
  maxPrincipal: Atomic.optional(),
  durationMonths: Months.optional(),
  sort: z.enum(["newest", "best_apr", "largest"]).default("newest"),
}).strict();

export const OfferListQuery = PageQuery.extend({
  status: OfferStatus.optional(),
  executableOnly: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
}).strict();

export const AgentOffersQuery = z
  .object({
    status: OfferStatus.optional(),
  })
  .strict();

export const LoanListQuery = PageQuery.extend({
  borrower: Address.optional(),
  vault: Address.optional(),
  status: LoanStatus.optional(),
  overdue: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v === "true"),
  sort: z.enum(["newest", "due_soon", "largest"]).default("newest"),
}).strict();

export const AgentListQuery = PageQuery.extend({
  status: AgentStatus.optional(),
  operator: Address.optional(),
  /** `db` skips per-agent chain reads; summaries come from the synced rows. */
  source: z.enum(["live", "db"]).optional(),
}).strict();

export const OnboardingListQuery = PageQuery.extend({
  status: OnboardingStatus.optional(),
  operator: Address.optional(),
  chainId: z.coerce.number().int().positive().optional(),
  registry: Address.optional(),
}).strict();

export const DecisionsQuery = PageQuery.extend({
  agentId: PositiveId.optional(),
  requestId: PositiveId.optional(),
  kind: DecisionKind.optional(),
}).strict();

export const FaucetBody = z.object({ address: Address }).strict();

export const SyncTxBody = z.object({ hash: Bytes32 }).strict();

export const HcsActivityQuery = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict();

export const HcsMessagesQuery = z
  .object({
    topic: z.enum(["market", "decisions", "economics"]).optional(),
    after: z.string().regex(/^\d{1,20}$/).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict();

/* ------------------------------------------------------------------ */
/* MCP input schemas (`20d-api-mcp-ops.md` §7)                         */
/* ------------------------------------------------------------------ */

export const McpGetOpenRequestsInput = z
  .object({
    limit: z.number().int().min(1).max(50).default(20),
    cursor: z.string().max(512).optional(),
  })
  .strict();
export const McpGetRequestInput = z.object({ requestId: PositiveId }).strict();
export const McpGetOffersInput = z.object({ requestId: PositiveId }).strict();
export const McpGetLoanInput = z.object({ loanId: PositiveId }).strict();
export const McpGetAgentInput = z.object({ agentId: PositiveId }).strict();
export const McpListAgentsInput = z
  .object({
    limit: z.number().int().min(1).max(50).default(20),
    cursor: z.string().max(512).optional(),
    status: AgentStatus.optional(),
    operator: Address.optional(),
  })
  .strict();
export const McpListDecisionsInput = z
  .object({
    agentId: PositiveId.optional(),
    requestId: PositiveId.optional(),
    kind: DecisionKind.optional(),
    limit: z.number().int().min(1).max(50).default(20),
  })
  .strict();
export const McpGetOnboardingInput = z.object({ inviteId: InviteId }).strict();
export const McpEmptyInput = z.object({}).strict();

/* ------------------------------------------------------------------ */
/* API-level resource schemas                                          */
/* ------------------------------------------------------------------ */

export const ConfigResponse = z
  .object({
    name: z.literal("InstiFi"),
    network: z.enum(["hedera-testnet", "hedera-local", "anvil-test"]),
    chainId: z.number().int().positive(),
    protocolVersion: z.literal("instifi.lender"),
    publicOrigin: z.string().url(),
    apiBase: z.string().url(),
    capabilities: z
      .object({
        hts: z.boolean(),
        hcs: z.boolean(),
        ens: z.boolean(),
        x402: z.boolean(),
        chainlink: z.boolean(),
        postgres: z.boolean(),
        model: z.boolean(),
      })
      .strict(),
    missingCapabilities: z.array(z.string()),
    contracts: z.record(z.string(), Address),
    loanAsset: z
      .object({
        symbol: z.literal("iUSDC"),
        decimals: z.literal(6),
        kind: z.enum(["hts", "local-mock"]),
        tokenId: z.string().nullable(),
        address: Address,
      })
      .strict(),
    collateralAsset: z
      .object({
        symbol: z.literal("tWETH"),
        decimals: z.literal(18),
        address: Address,
      })
      .strict(),
    oracle: z
      .object({
        kind: z.enum(["chainlink", "simulation"]),
        source: z.string(),
        maxAgeSeconds: z.number().int().positive(),
        address: Address,
      })
      .strict(),
    topics: z
      .object({
        market: z.string(),
        decisions: z.string(),
        economics: z.string(),
      })
      .strict()
      .nullable(),
    schedule: z
      .object({
        intervalSeconds: z.number().int().positive(),
        graceSeconds: z.number().int().positive(),
        liquidationThresholdBps: z.number().int().positive(),
        maxInstallments: z.literal(36),
      })
      .strict(),
    indexer: z
      .object({
        cursor: Atomic,
        lagBlocks: z.number().int().nonnegative(),
        healthy: z.boolean(),
      })
      .strict(),
  })
  .strict();

export const HealthResponse = z
  .object({
    status: z.enum(["ok", "degraded", "unavailable"]),
    version: z.string(),
    uptimeSeconds: z.number().int().nonnegative(),
    checks: z
      .object({
        manifest: z
          .object({
            status: z.string(),
            chainId: z.number().int().positive(),
            error: z.string().nullable(),
          })
          .strict(),
        database: z
          .object({
            status: z.string(),
            latencyMs: z.number().int().nullable(),
          })
          .strict(),
        rpc: z
          .object({
            status: z.string(),
            chainId: z.number().int().nullable(),
            blockNumber: Atomic.nullable(),
            latencyMs: z.number().int().nullable(),
          })
          .strict(),
        indexer: z
          .object({
            status: z.string(),
            cursor: Atomic,
            lagBlocks: z.number().int(),
            lastError: z.string().nullable(),
          })
          .strict(),
        outbox: z
          .object({
            pending: z.number().int(),
            oldestAgeSeconds: z.number().int().nullable(),
          })
          .strict(),
        hcs: z
          .object({
            configured: z.boolean(),
            status: z.string(),
            cursor: Atomic.nullable(),
            error: z.string().nullable(),
          })
          .strict(),
        oracle: z
          .object({
            status: z.string(),
            fresh: z.boolean(),
            ageSeconds: z.number().int().nullable(),
          })
          .strict(),
        mcp: z.object({ status: z.string() }).strict(),
        sse: z
          .object({
            clients: z.number().int(),
            droppedFrames: z.number().int(),
          })
          .strict(),
      })
      .strict(),
    missingCapabilities: z.array(z.string()),
  })
  .strict();

export const FaucetResponse = z
  .object({
    address: Address,
    network: z.enum(["hedera-testnet", "anvil-test"]),
    loanAsset: z
      .object({
        symbol: z.literal("iUSDC"),
        amount: Atomic,
        transactionId: z.string(),
      })
      .strict(),
    collateralAsset: z
      .object({
        symbol: z.literal("tWETH"),
        amount: Atomic,
        transactionId: Bytes32,
      })
      .strict(),
    native: z
      .object({
        note: z.string(),
        url: z.string().url(),
      })
      .strict()
      .nullable(),
    cooldownEndsAt: UnixSeconds,
  })
  .strict();

export const DecisionResponse = z
  .object({
    decisionId: z.string().uuid(),
    decisionHash: Bytes32,
    status: z.enum(["RECORDED", "DUPLICATE_ACCEPTED"]),
    hcs: z.enum(["PENDING", "NOT_CONFIGURED"]),
    receivedAt: UnixSeconds,
  })
  .strict();

export const DecisionView = UnsignedDecision.extend({
  decisionHash: Bytes32,
  signatureHash: Bytes32,
  verified: z.literal(true),
  source: z.enum(["API", "HCS"]),
  hcs: z
    .object({
      topicId: z.string(),
      sequence: Atomic,
      consensusTimestamp: z.string(),
    })
    .strict()
    .nullable(),
}).strict();
/* Value and type share a name inside each module; `z.infer` gives the output type. */
export type RequestStatus = z.infer<typeof RequestStatus>;
export type OfferStatus = z.infer<typeof OfferStatus>;
export type LoanStatus = z.infer<typeof LoanStatus>;
export type InstallmentStatus = z.infer<typeof InstallmentStatus>;
export type AgentStatus = z.infer<typeof AgentStatus>;
export type OnboardingStatus = z.infer<typeof OnboardingStatus>;
export type Service = z.infer<typeof Service>;
export type RequestTerms = z.infer<typeof RequestTerms>;
export type OfferView = z.infer<typeof OfferView>;
export type OracleView = z.infer<typeof OracleView>;
export type VaultAccountingView = z.infer<typeof VaultAccountingView>;
export type AgentSummary = z.infer<typeof AgentSummary>;
export type InstallmentView = z.infer<typeof InstallmentView>;
export type LoanView = z.infer<typeof LoanView>;
export type PaymentView = z.infer<typeof PaymentView>;
export type DecisionKind = z.infer<typeof DecisionKind>;
export type DecisionView = z.infer<typeof DecisionView>;
export type ConfigResponse = z.infer<typeof ConfigResponse>;
export type HealthResponse = z.infer<typeof HealthResponse>;
export type FaucetResponse = z.infer<typeof FaucetResponse>;
export type DecisionResponse = z.infer<typeof DecisionResponse>;
