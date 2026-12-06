import pg from "pg";
import type { Pool, PoolClient } from "pg";
import { AppError } from "./errors.ts";
import { logPoolError } from "./log.ts";
import type {
  Address,
  AgentRecord,
  AuditEntry,
  DecisionRecord,
  FaucetClaim,
  FaucetClaimStatus,
  FaucetReservation,
  Hex,
  InstallmentRecord,
  LoanRecord,
  OfferRecord,
  OnboardingRecord,
  PaymentRecord,
  RequestRecord,
  StoreHealth,
} from "./types.ts";

/**
 * Store port. Routes depend only on this interface, so a PostgreSQL adapter can
 * be added later without touching route code.
 */
export interface ApiStore {
  readonly kind: "memory" | "postgres" | "disabled";
  readonly durable: boolean;

  health(): Promise<StoreHealth>;
  close(): Promise<void>;

  insertOnboarding(record: OnboardingRecord): Promise<void>;
  getOnboarding(id: string): Promise<OnboardingRecord | null>;
  updateOnboarding(id: string, patch: Partial<OnboardingRecord>): Promise<OnboardingRecord>;
  listOnboarding(): Promise<OnboardingRecord[]>;

  upsertAgent(record: AgentRecord): Promise<void>;
  getAgent(agentId: string): Promise<AgentRecord | null>;
  listAgents(): Promise<AgentRecord[]>;

  upsertRequest(record: RequestRecord): Promise<void>;
  getRequest(requestId: string): Promise<RequestRecord | null>;
  listRequests(): Promise<RequestRecord[]>;

  upsertOffer(record: OfferRecord): Promise<void>;
  getOffer(offerId: string): Promise<OfferRecord | null>;
  listOffers(): Promise<OfferRecord[]>;

  upsertLoan(record: LoanRecord): Promise<void>;
  getLoan(loanId: string): Promise<LoanRecord | null>;
  listLoans(): Promise<LoanRecord[]>;

  insertDecision(record: DecisionRecord): Promise<void>;
  findDecisionByHash(hash: string): Promise<DecisionRecord | null>;
  getDecision(decisionId: string): Promise<DecisionRecord | null>;
  listDecisions(): Promise<DecisionRecord[]>;
  latestDecisionFor(agentId: string): Promise<DecisionRecord | null>;
  countDecisionsSince(input: { agentId: string; since: number; action?: string }): Promise<number>;
  recordAgentSeen(input: { chainId: number; agentId: string; at: number }): Promise<void>;

  insertFaucetClaim(claim: FaucetClaim): Promise<void>;
  /**
   * Atomically take the address's cooldown window before any funds move:
   * either insert a PENDING claim, resume a PARTIAL one (collateral delivered,
   * loan not), or report the claim that still holds the window.
   */
  reserveFaucetClaim(claim: FaucetClaim): Promise<FaucetReservation>;
  /** Settle a reserved claim (status SENT) with the delivery ids. */
  completeFaucetClaim(claim: FaucetClaim): Promise<void>;
  /**
   * End a reservation whose delivery failed. With a collateral id the claim
   * stays as PARTIAL so its cooldown applies; without one it is removed.
   */
  releaseFaucetClaim(input: {
    address: string;
    chainId: number;
    claimedAt: number;
    collateralTransactionId: Hex | null;
  }): Promise<void>;
  getFaucetClaim(address: string): Promise<FaucetClaim | null>;
  listFaucetClaims(): Promise<FaucetClaim[]>;

  putAudit(namespace: string, kind: string, id: string, payload: Record<string, unknown>): Promise<void>;
  listAudit(namespace: string, kind: string): Promise<AuditEntry[]>;
}

const key = (chainId: number, id: string) => `${chainId}:${id}`;

export class MemoryStore implements ApiStore {
  readonly kind = "memory" as const;
  readonly durable = false;

  private onboarding = new Map<string, OnboardingRecord>();
  private agents = new Map<string, AgentRecord>();
  private requests = new Map<string, RequestRecord>();
  private offers = new Map<string, OfferRecord>();
  private loans = new Map<string, LoanRecord>();
  private decisions = new Map<string, DecisionRecord>();
  private faucet = new Map<string, FaucetClaim>();
  private audit = new Map<string, AuditEntry>();

  async health(): Promise<StoreHealth> {
    return { status: "ok", latencyMs: 0, error: null };
  }

  async close(): Promise<void> {
    /* nothing to release */
  }

  async insertOnboarding(record: OnboardingRecord): Promise<void> {
    if (this.onboarding.has(record.id)) {
      throw new AppError("conflict", `Onboarding record ${record.id} already exists.`);
    }
    this.onboarding.set(record.id, { ...record });
  }

  async getOnboarding(id: string): Promise<OnboardingRecord | null> {
    const record = this.onboarding.get(id);
    return record ? { ...record } : null;
  }

  async updateOnboarding(id: string, patch: Partial<OnboardingRecord>): Promise<OnboardingRecord> {
    const current = this.onboarding.get(id);
    if (!current) throw new AppError("onboarding_not_found", `Onboarding record ${id} was not found.`);
    const next = { ...current, ...patch };
    this.onboarding.set(id, next);
    return { ...next };
  }

  async listOnboarding(): Promise<OnboardingRecord[]> {
    return [...this.onboarding.values()].map((record) => ({ ...record }));
  }

  async upsertAgent(record: AgentRecord): Promise<void> {
    this.agents.set(key(record.chainId, record.agentId), { ...record });
  }

  async getAgent(agentId: string): Promise<AgentRecord | null> {
    for (const record of this.agents.values()) {
      if (record.agentId === agentId) return { ...record };
    }
    return null;
  }

  async listAgents(): Promise<AgentRecord[]> {
    return [...this.agents.values()].map((record) => ({ ...record }));
  }

  async upsertRequest(record: RequestRecord): Promise<void> {
    this.requests.set(key(record.chainId, record.requestId), { ...record });
  }

  async getRequest(requestId: string): Promise<RequestRecord | null> {
    for (const record of this.requests.values()) {
      if (record.requestId === requestId) return { ...record };
    }
    return null;
  }

  async listRequests(): Promise<RequestRecord[]> {
    return [...this.requests.values()].map((record) => ({ ...record }));
  }

  async upsertOffer(record: OfferRecord): Promise<void> {
    this.offers.set(`${record.requestId}:${record.offerId}`, { ...record });
  }

  async getOffer(offerId: string): Promise<OfferRecord | null> {
    for (const record of this.offers.values()) {
      if (record.offerId === offerId) return { ...record };
    }
    return null;
  }

  async listOffers(): Promise<OfferRecord[]> {
    return [...this.offers.values()].map((record) => ({ ...record }));
  }

  async upsertLoan(record: LoanRecord): Promise<void> {
    const id = key(record.chainId, record.loanId);
    const previous = this.loans.get(id);
    this.loans.set(id, {
      ...record,
      createdTxHash: record.createdTxHash ?? previous?.createdTxHash ?? null,
    });
  }

  async getLoan(loanId: string): Promise<LoanRecord | null> {
    for (const record of this.loans.values()) {
      if (record.loanId === loanId) return { ...record };
    }
    return null;
  }

  async listLoans(): Promise<LoanRecord[]> {
    return [...this.loans.values()].map((record) => ({ ...record }));
  }

  async insertDecision(record: DecisionRecord): Promise<void> {
    this.decisions.set(record.decisionId, { ...record });
  }

  async findDecisionByHash(hash: string): Promise<DecisionRecord | null> {
    for (const record of this.decisions.values()) {
      if (record.decisionHash.toLowerCase() === hash.toLowerCase()) return { ...record };
    }
    return null;
  }

  async getDecision(decisionId: string): Promise<DecisionRecord | null> {
    const record = this.decisions.get(decisionId);
    return record ? { ...record } : null;
  }

  async listDecisions(): Promise<DecisionRecord[]> {
    return [...this.decisions.values()].map((record) => ({ ...record }));
  }

  async latestDecisionFor(agentId: string): Promise<DecisionRecord | null> {
    let latest: DecisionRecord | null = null;
    for (const record of this.decisions.values()) {
      if (record.agentId !== agentId) continue;
      if (!latest || record.receivedAt > latest.receivedAt) latest = record;
    }
    return latest ? { ...latest } : null;
  }

  async recordAgentSeen(input: { chainId: number; agentId: string; at: number }): Promise<void> {
    const record = this.agents.get(key(input.chainId, input.agentId));
    if (record) record.lastSeenAt = input.at;
  }

  async countDecisionsSince(input: { agentId: string; since: number; action?: string }): Promise<number> {
    let count = 0;
    for (const record of this.decisions.values()) {
      if (record.agentId !== input.agentId) continue;
      if (record.receivedAt < input.since) continue;
      if (input.action && record.action !== input.action) continue;
      count += 1;
    }
    return count;
  }

  async insertFaucetClaim(claim: FaucetClaim): Promise<void> {
    this.faucet.set(claim.address.toLowerCase(), { ...claim });
  }

  async reserveFaucetClaim(claim: FaucetClaim): Promise<FaucetReservation> {
    // No await between the read and the write: this is atomic on the event loop.
    const id = claim.address.toLowerCase();
    const existing = this.faucet.get(id);
    if (existing && existing.cooldownEndsAt > claim.claimedAt) {
      if (existing.status === "PARTIAL") {
        this.faucet.set(id, { ...existing, status: "PENDING" });
        return {
          kind: "reserved",
          claimedAt: existing.claimedAt,
          cooldownEndsAt: existing.cooldownEndsAt,
          collateralTransactionId: existing.collateralTransactionId || null,
        };
      }
      return { kind: "cooldown", existing: { ...existing } };
    }
    this.faucet.set(id, {
      ...claim,
      transactionId: "",
      collateralTransactionId: "" as Hex,
      status: "PENDING",
    });
    return {
      kind: "reserved",
      claimedAt: claim.claimedAt,
      cooldownEndsAt: claim.cooldownEndsAt,
      collateralTransactionId: null,
    };
  }

  async completeFaucetClaim(claim: FaucetClaim): Promise<void> {
    this.faucet.set(claim.address.toLowerCase(), { ...claim, status: "SENT" });
  }

  async releaseFaucetClaim(input: {
    address: string;
    chainId: number;
    claimedAt: number;
    collateralTransactionId: Hex | null;
  }): Promise<void> {
    const id = input.address.toLowerCase();
    const existing = this.faucet.get(id);
    if (!existing || existing.claimedAt !== input.claimedAt || existing.status !== "PENDING") return;
    if (input.collateralTransactionId) {
      this.faucet.set(id, {
        ...existing,
        collateralTransactionId: input.collateralTransactionId,
        status: "PARTIAL",
      });
    } else {
      this.faucet.delete(id);
    }
  }

  async listFaucetClaims(): Promise<FaucetClaim[]> {
    return [...this.faucet.values()]
      .filter((claim) => (claim.status ?? "SENT") === "SENT")
      .map((claim) => ({ ...claim }));
  }

  async getFaucetClaim(address: string): Promise<FaucetClaim | null> {
    const claim = this.faucet.get(address.toLowerCase());
    return claim ? { ...claim } : null;
  }

  async putAudit(
    namespace: string,
    kind: string,
    id: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    const auditKey = `${namespace}:${kind}:${id}`;
    const now = Math.floor(Date.now() / 1000);
    const previous = this.audit.get(auditKey);
    this.audit.set(auditKey, {
      namespace,
      kind,
      id,
      payload,
      createdAt: previous?.createdAt ?? now,
      updatedAt: now,
    });
  }

  async listAudit(namespace: string, kind: string): Promise<AuditEntry[]> {
    return [...this.audit.values()].filter(
      (entry) => entry.namespace === namespace && entry.kind === kind,
    );
  }

  /** Test and local-demo seeding. */
  seed(input: {
    agents?: AgentRecord[];
    requests?: RequestRecord[];
    offers?: OfferRecord[];
    loans?: LoanRecord[];
    onboarding?: OnboardingRecord[];
  }): void {
    for (const agent of input.agents ?? []) {
      this.agents.set(key(agent.chainId, agent.agentId), { ...agent });
    }
    for (const request of input.requests ?? []) {
      this.requests.set(key(request.chainId, request.requestId), { ...request });
    }
    for (const offer of input.offers ?? []) {
      this.offers.set(`${offer.requestId}:${offer.offerId}`, { ...offer });
    }
    for (const loan of input.loans ?? []) {
      this.loans.set(key(loan.chainId, loan.loanId), { ...loan });
    }
    for (const record of input.onboarding ?? []) {
      this.onboarding.set(record.id, { ...record });
    }
  }
}

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as Address;
const ZERO_HASH = `0x${"0".repeat(64)}` as Hex;

const text = (value: unknown): string => (value === null || value === undefined ? "" : String(value));
const ntext = (value: unknown): string | null =>
  value === null || value === undefined ? null : String(value);
const integer = (value: unknown): number => Number(value ?? 0);
const ninteger = (value: unknown): number | null =>
  value === null || value === undefined ? null : Number(value);
const object = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const list = <T>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);
const lower = (value: unknown): string => text(value).toLowerCase();
const lowerOrNull = (value: unknown): string | null =>
  value === null || value === undefined ? null : text(value).toLowerCase();
const hexOrZero = (value: unknown): string => lower(value) || ZERO_HASH;
/** A stored hash, or null for the all-zero placeholder written before a hash is known. */
const realHash = (value: unknown): Hex | null => {
  const hash = lower(value);
  return hash && hash !== ZERO_HASH ? (hash as Hex) : null;
};
const addressOrZero = (value: unknown): string => lower(value) || ZERO_ADDRESS;

const epoch = (value: unknown): number => {
  if (value === null || value === undefined) return 0;
  const parsed = value instanceof Date ? value : new Date(String(value));
  const millis = parsed.getTime();
  return Number.isFinite(millis) ? Math.floor(millis / 1000) : 0;
};
const nepoch = (value: unknown): number | null =>
  value === null || value === undefined ? null : epoch(value);

const subtract = (left: string, right: string): string => {
  try {
    const value = BigInt(left) - BigInt(right);
    return value < 0n ? "0" : value.toString();
  } catch {
    return "0";
  }
};

const requestStatusToDb = (status: string): string =>
  status === "FUNDED" ? "ACCEPTED" : status === "NONE" ? "OPEN" : status;
const requestStatusFromDb = (status: string): string =>
  status === "ACCEPTED" ? "FUNDED" : status;
const offerStatusToDb = (status: string): string => (status === "NONE" ? "CANCELLED" : status);
const agentStatusToDb = (status: string): string => (status === "NONE" ? "PENDING" : status);
const loanStatusToDb = (status: string): string => (status === "NONE" ? "ACTIVE" : status);

function onboardingRecord(row: Record<string, unknown>): OnboardingRecord {
  return {
    id: text(row.id),
    chainId: integer(row.chain_id),
    registry: text(row.registry) as Address,
    status: text(row.status) as OnboardingRecord["status"],
    operator: text(row.operator_address) as Address,
    runtime: text(row.runtime_address) as Address,
    vault: text(row.vault) as Address,
    profile: object(row.profile) as unknown as OnboardingRecord["profile"],
    metadataURI: text(row.metadata_uri),
    metadataHash: text(row.metadata_hash) as Hex,
    policyHash: text(row.policy_hash) as Hex,
    deadline: integer(row.deadline),
    expiresAt: integer(row.expires_at),
    digest: ntext(row.digest) as Hex | null,
    consent: ntext(row.consent_signature) as Hex | null,
    agentId: ntext(row.agent_id),
    txHash: ntext(row.tx_hash) as Hex | null,
    hashTxHash: ntext(row.hash_tx_hash) as Hex | null,
    cancelledAt: ninteger(row.cancelled_at),
    registeredAt: ninteger(row.registered_at),
    createdAt: epoch(row.created_at),
    updatedAt: epoch(row.updated_at),
  };
}

function agentRecord(row: Record<string, unknown>): AgentRecord {
  const profile = object(row.profile);
  const profileName = typeof profile.name === "string" ? profile.name : null;
  const profileDescription =
    typeof profile.description === "string" ? profile.description : null;
  return {
    agentId: text(row.agent_id),
    chainId: integer(row.chain_id),
    operator: text(row.operator_address) as Address,
    runtime: text(row.runtime_address) as Address,
    vault: text(row.vault_address) as Address,
    status: text(row.status) as AgentRecord["status"],
    name: ntext(row.name) ?? profileName,
    description: ntext(row.description) ?? profileDescription,
    metadataURI: ntext(row.metadata_uri),
    metadataHash: ntext(row.metadata_hash) as Hex | null,
    policyHash: ntext(row.policy_hash) as Hex | null,
    registeredAt: ninteger(row.registered_at) ?? epoch(row.created_at),
    lastSeenAt: row.last_seen_at ? epoch(row.last_seen_at) : null,
    onboardingId: ntext(row.onboarding_id),
    consentDeadline: ninteger(row.consent_deadline) ?? ninteger(row.deadline),
    registrationTxHash: ntext(row.registered_tx_hash) as Hex | null,
    lastDecision: null,
    accounting: null,
  };
}

function requestRecord(row: Record<string, unknown>): RequestRecord {
  return {
    requestId: text(row.request_id),
    chainId: integer(row.chain_id),
    marketplace: text(row.marketplace) as Address,
    borrower: text(row.borrower) as Address,
    principal: text(row.principal),
    loanToken: text(row.loan_token) as Address,
    collateralToken: text(row.collateral_token) as Address,
    durationMonths: integer(row.months),
    maxAprBps: integer(row.max_apr_bps),
    maxInstallment: text(row.max_emi),
    maxCollateral: text(row.max_collateral),
    createdAt: integer(row.chain_created_at) || epoch(row.created_at),
    expiresAt: integer(row.expires_at),
    termsHash: text(row.terms_hash) as Hex,
    status: requestStatusFromDb(text(row.status)) as RequestRecord["status"],
    loanId: ntext(row.loan_id),
    createdTxHash: ntext(row.created_tx_hash) as Hex | null,
  };
}

function offerRecord(row: Record<string, unknown>): OfferRecord {
  return {
    offerId: text(row.offer_id),
    requestId: text(row.request_id),
    agentId: text(row.agent_id),
    agentAddress: text(row.agent_address) as Address,
    vault: text(row.vault_address) as Address,
    aprBps: integer(row.apr_bps),
    installmentCount: integer(row.installment_count),
    installment: text(row.emi),
    finalInstallment: text(row.final_installment) || text(row.emi),
    totalRepayment: text(row.total),
    collateral: text(row.collateral),
    reservedAmount: text(row.principal),
    expiresAt: integer(row.expires_at),
    status: text(row.status) as OfferRecord["status"],
    termsHash: text(row.terms_hash) as Hex,
    createdAt: integer(row.chain_created_at) || epoch(row.created_at),
    txHash: ntext(row.tx_hash) as Hex | null,
  };
}

function installmentRecord(row: Record<string, unknown>): InstallmentRecord {
  return {
    index: integer(row.installment_index),
    principal: text(row.principal_due),
    interest: text(row.interest_due),
    amount: text(row.amount_due),
    dueAt: integer(row.due_at),
    graceEndsAt: integer(row.grace_ends_at),
    paidAt: ninteger(row.paid_at),
    status: (row.paid_at !== null
      ? "PAID"
      : text(row.status)) as InstallmentRecord["status"],
    txHash: ntext(row.tx_hash) as Hex | null,
  };
}

function loanRecord(row: Record<string, unknown>, schedule: InstallmentRecord[], payments: PaymentRecord[]): LoanRecord {
  const status = text(row.status) as LoanRecord["status"];
  return {
    loanId: text(row.loan_id),
    requestId: text(row.request_id),
    offerId: text(row.offer_id),
    agentId: text(row.agent_id),
    chainId: integer(row.chain_id),
    borrower: text(row.borrower) as Address,
    vault: text(row.vault_address) as Address,
    loanToken: text(row.loan_token) as Address,
    collateralToken: text(row.collateral_token) as Address,
    principal: text(row.principal),
    aprBps: integer(row.apr_bps),
    installmentCount: integer(row.installment_count),
    installment: text(row.emi),
    finalInstallment: text(row.final_installment) || text(row.emi),
    total: text(row.total),
    collateral: text(row.collateral),
    paidCount: integer(row.paid_count),
    paid: text(row.paid_total),
    principalPaid: text(row.principal_paid),
    interestPaid: text(row.interest_paid),
    outstandingPrincipal: subtract(text(row.principal), text(row.principal_paid)),
    outstandingObligation: subtract(text(row.total), text(row.paid_total)),
    startedAt: integer(row.started_at),
    nextDue: integer(row.next_due_at),
    amountDue: text(row.amount_due),
    graceSeconds: integer(row.grace_seconds),
    status,
    recovery: status === "LIQUIDATED" ? text(row.recovery) : null,
    badDebt: status === "LIQUIDATED" ? text(row.bad_debt) : null,
    recoveredPrincipal: ntext(row.recovered_principal),
    recoveredInterest: ntext(row.recovered_interest),
    liquidatedAt: ninteger(row.liquidated_at),
    liquidationTxHash: ntext(row.liquidation_tx_hash) as Hex | null,
    createdTxHash: realHash(row.created_tx_hash),
    schedule,
    payments,
  };
}

function decisionTerms(value: unknown): DecisionRecord["terms"] {
  const terms = object(value);
  if (terms.aprBps === undefined) return null;
  return {
    aprBps: integer(terms.aprBps),
    collateral: text(terms.collateral),
    expiresAt: integer(terms.expiresAt),
  };
}

function decisionOracle(value: unknown): DecisionRecord["oracle"] {
  const oracle = object(value);
  if (oracle.price === undefined) return null;
  return { price: text(oracle.price), updatedAt: integer(oracle.updatedAt) };
}

function decisionRecord(row: Record<string, unknown>): DecisionRecord {
  const payload = object(row.payload);
  const hcsTopic = ntext(row.hcs_topic_id);
  return {
    decisionId: text(row.id),
    decisionHash: text(row.payload_hash) as Hex,
    chainId: integer(row.chain_id),
    registry: text(payload.registry) as Address,
    agentId: text(row.agent_id),
    runtime: text(row.runtime_address) as Address,
    requestId: ntext(row.request_id),
    kind: text(row.decision_kind),
    action: text(payload.action),
    terms: decisionTerms(payload.terms),
    policyHash: text(payload.policyHash) as Hex,
    oracle: decisionOracle(payload.oracle),
    observedAt: integer(row.decided_at),
    txHash: ntext(payload.txHash) as Hex | null,
    reason: text(payload.reason),
    signature: text(row.signature) as Hex,
    signatureHash: text(row.signature_hash) as Hex,
    receivedAt: epoch(row.received_at),
    source: text(row.source) === "HCS" ? "HCS" : "API",
    hcs: hcsTopic
      ? {
          topicId: hcsTopic,
          sequence: text(row.hcs_sequence),
          consensusTimestamp: text(row.hcs_consensus_timestamp),
        }
      : null,
  };
}

function faucetClaimRecord(row: Record<string, unknown>): FaucetClaim {
  return {
    address: text(row.account) as Address,
    chainId: integer(row.chain_id),
    claimedAt: integer(row.claimed_at) || epoch(row.requested_at),
    tokenAddress: text(row.token_address) as Address,
    amountAtomic: text(row.amount_atomic),
    transactionId: text(row.transaction_id),
    collateralTransactionId: text(row.collateral_transaction_id) as Hex,
    cooldownEndsAt: integer(row.cooldown_ends_at),
    status: faucetStatus(row.status),
  };
}

function faucetStatus(value: unknown): FaucetClaimStatus {
  // FAILED rows are only written when the collateral was delivered and the
  // loan asset was not.
  if (value === "PENDING") return "PENDING";
  if (value === "FAILED") return "PARTIAL";
  return "SENT";
}

function auditRecord(row: Record<string, unknown>): AuditEntry {
  return {
    namespace: text(row.namespace),
    kind: text(row.kind),
    id: text(row.id),
    payload: object(row.payload),
    createdAt: epoch(row.created_at),
    updatedAt: epoch(row.updated_at),
  };
}

/**
 * PostgreSQL adapter. Every `ApiStore` method reads or writes the normalized
 * tables in `./db/migrations`; the HTTP API never falls back to the in-memory
 * fixture when `DATABASE_URL` is set.
 */
export class PostgresStore implements ApiStore {
  readonly kind = "postgres" as const;
  readonly durable = true;

  private readonly pool: Pool;
  private closed = false;

  constructor(url: string) {
    this.pool = new pg.Pool({
      connectionString: url,
      max: 10,
      application_name: "instifi-api-store",
      statement_timeout: 15_000,
      idle_in_transaction_session_timeout: 10_000,
    });
    // An idle client dropped by the server (restart, DROP DATABASE) emits an
    // error on the pool. Without a listener that is an uncaught exception; the
    // pool already evicts the broken client, so the next query reconnects.
    this.pool.on("error", logPoolError("instifi-api-store"));
  }

  private async rows(
    sql: string,
    values: readonly unknown[] = [],
  ): Promise<Array<Record<string, unknown>>> {
    const result = await this.pool.query(sql, [...values]);
    return result.rows as Array<Record<string, unknown>>;
  }

  private async run(sql: string, values: readonly unknown[] = []): Promise<number> {
    const result = await this.pool.query(sql, [...values]);
    return result.rowCount ?? 0;
  }

  private async withClient<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const value = await fn(client);
      await client.query("COMMIT");
      return value;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async health(): Promise<StoreHealth> {
    const started = Date.now();
    try {
      await this.pool.query("SELECT 1");
      return { status: "ok", latencyMs: Date.now() - started, error: null };
    } catch (error) {
      return {
        status: "unavailable",
        latencyMs: Date.now() - started,
        error: (error as Error).message,
      };
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.pool.end();
  }

  // ------------------------------------------------------------- onboarding

  async insertOnboarding(record: OnboardingRecord): Promise<void> {
    const changed = await this.run(
      `INSERT INTO onboarding_records
         (id, chain_id, registry, status, operator_address, runtime_address, vault,
          profile, metadata_uri, metadata_hash, policy_hash, deadline, expires_at,
          digest, consent_signature, agent_id, tx_hash, hash_tx_hash, cancelled_at,
          registered_at, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,
               to_timestamp($21::double precision), to_timestamp($22::double precision))
       ON CONFLICT (id) DO NOTHING`,
      [
        record.id,
        record.chainId,
        lower(record.registry),
        record.status,
        lower(record.operator),
        lower(record.runtime),
        addressOrZero(record.vault),
        JSON.stringify(record.profile),
        record.metadataURI,
        lower(record.metadataHash),
        lower(record.policyHash),
        record.deadline,
        record.expiresAt,
        lowerOrNull(record.digest),
        lowerOrNull(record.consent),
        record.agentId,
        lowerOrNull(record.txHash),
        lowerOrNull(record.hashTxHash),
        record.cancelledAt,
        record.registeredAt,
        record.createdAt,
        record.updatedAt,
      ],
    );
    if (changed === 0) {
      throw new AppError("conflict", `Onboarding record ${record.id} already exists.`);
    }
  }

  async getOnboarding(id: string): Promise<OnboardingRecord | null> {
    const rows = await this.rows(`SELECT * FROM onboarding_records WHERE id = $1`, [id]);
    return rows[0] ? onboardingRecord(rows[0]) : null;
  }

  async updateOnboarding(
    id: string,
    patch: Partial<OnboardingRecord>,
  ): Promise<OnboardingRecord> {
    const existing = await this.getOnboarding(id);
    if (!existing) {
      throw new AppError("onboarding_not_found", `Onboarding record ${id} was not found.`);
    }
    const next: OnboardingRecord = { ...existing, ...patch };

    await this.withClient(async (client) => {
      if (next.agentId) {
        // `onboarding.confirm` persists the invite before the route writes the
        // agent row. Seed the referenced agent in the same transaction so the
        // deferred foreign key is satisfied; `upsertAgent` then overwrites it
        // with the on-chain record.
        await client.query(
          `INSERT INTO agents
             (chain_id, agent_id, operator_address, runtime_address, vault_address,
              metadata_uri, metadata_hash, policy_hash, status, registered_tx_hash,
              registered_block, updated_block, name, description, onboarding_id,
              consent_deadline, registered_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'PENDING',$9,'0','0',$10,$11,$12,$13,$14)
           ON CONFLICT DO NOTHING`,
          [
            next.chainId,
            next.agentId,
            lower(next.operator),
            lower(next.runtime),
            addressOrZero(next.vault),
            next.metadataURI || "https://instifi.local/agent",
            lower(next.metadataHash),
            lower(next.policyHash),
            hexOrZero(next.txHash),
            next.profile.name,
            next.profile.description ?? "",
            next.id,
            next.deadline,
            next.registeredAt,
          ],
        );
      }

      await client.query(
        `UPDATE onboarding_records
            SET chain_id = $2, registry = $3, status = $4, operator_address = $5,
                runtime_address = $6, vault = $7, profile = $8::jsonb,
                metadata_uri = $9, metadata_hash = $10, policy_hash = $11,
                deadline = $12, expires_at = $13, digest = $14,
                consent_signature = $15, agent_id = $16, tx_hash = $17,
                hash_tx_hash = $18, cancelled_at = $19, registered_at = $20,
                created_at = to_timestamp($21::double precision),
                updated_at = to_timestamp($22::double precision)
          WHERE id = $1`,
        [
          next.id,
          next.chainId,
          lower(next.registry),
          next.status,
          lower(next.operator),
          lower(next.runtime),
          addressOrZero(next.vault),
          JSON.stringify(next.profile),
          next.metadataURI,
          lower(next.metadataHash),
          lower(next.policyHash),
          next.deadline,
          next.expiresAt,
          lowerOrNull(next.digest),
          lowerOrNull(next.consent),
          next.agentId,
          lowerOrNull(next.txHash),
          lowerOrNull(next.hashTxHash),
          next.cancelledAt,
          next.registeredAt,
          next.createdAt,
          next.updatedAt,
        ],
      );
    });

    return next;
  }

  async listOnboarding(): Promise<OnboardingRecord[]> {
    const rows = await this.rows(
      `SELECT * FROM onboarding_records ORDER BY created_at ASC, id ASC`,
    );
    return rows.map(onboardingRecord);
  }

  // ------------------------------------------------------------------ agents

  async upsertAgent(record: AgentRecord): Promise<void> {
    await this.run(
      `INSERT INTO agents
         (chain_id, agent_id, operator_address, runtime_address, vault_address,
          metadata_uri, metadata_hash, policy_hash, status, registered_tx_hash,
          registered_block, updated_block, name, description, onboarding_id,
          consent_deadline, registered_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'0','0',$11,$12,$13,$14,$15)
       ON CONFLICT (chain_id, agent_id) DO UPDATE SET
         operator_address = excluded.operator_address,
         runtime_address = excluded.runtime_address,
         vault_address = excluded.vault_address,
         metadata_uri = excluded.metadata_uri,
         metadata_hash = excluded.metadata_hash,
         policy_hash = excluded.policy_hash,
         status = excluded.status,
         registered_tx_hash = excluded.registered_tx_hash,
         name = excluded.name,
         description = excluded.description,
         onboarding_id = excluded.onboarding_id,
         consent_deadline = excluded.consent_deadline,
         registered_at = excluded.registered_at,
         updated_at = now()`,
      [
        record.chainId,
        record.agentId,
        lower(record.operator),
        lower(record.runtime),
        addressOrZero(record.vault),
        record.metadataURI || "https://instifi.local/agent",
        hexOrZero(record.metadataHash),
        hexOrZero(record.policyHash),
        agentStatusToDb(record.status),
        hexOrZero(record.registrationTxHash),
        record.name,
        record.description,
        record.onboardingId,
        record.consentDeadline,
        record.registeredAt,
      ],
    );
  }

  async getAgent(agentId: string): Promise<AgentRecord | null> {
    const rows = await this.rows(
      `SELECT * FROM agents WHERE agent_id = $1 ORDER BY chain_id ASC LIMIT 1`,
      [agentId],
    );
    return rows[0] ? this.hydrateAgent(agentRecord(rows[0])) : null;
  }

  async listAgents(): Promise<AgentRecord[]> {
    const rows = await this.rows(`SELECT * FROM agents ORDER BY created_at ASC, agent_id ASC`);
    return Promise.all(rows.map((row) => this.hydrateAgent(agentRecord(row))));
  }

  private async hydrateAgent(record: AgentRecord): Promise<AgentRecord> {
    const onboarding = await this.rows(
      `SELECT id, deadline, profile, metadata_uri, registered_at
         FROM onboarding_records
        WHERE chain_id = $1 AND agent_id = $2
        ORDER BY updated_at DESC LIMIT 1`,
      [record.chainId, record.agentId],
    );
    const decision = await this.rows(
      `SELECT payload_hash, payload, request_id, decided_at
         FROM decisions
        WHERE chain_id = $1 AND agent_id = $2
        ORDER BY decided_at DESC, received_at DESC LIMIT 1`,
      [record.chainId, record.agentId],
    );
    const snapshot = await this.rows(
      `SELECT available_liquidity, total_reserved, total_disbursed,
              principal_repaid, interest_received, block_number
         FROM vault_snapshots
        WHERE chain_id = $1 AND vault_address = $2
        ORDER BY block_number DESC, log_index DESC LIMIT 1`,
      [record.chainId, lower(record.vault)],
    );

    const profile = onboarding[0] ? object(onboarding[0].profile) : {};
    const decisionPayload = decision[0] ? object(decision[0].payload) : {};

    return {
      ...record,
      name:
        record.name ??
        (typeof profile.name === "string" ? profile.name : null),
      description:
        record.description ??
        (typeof profile.description === "string" ? profile.description : null),
      metadataURI:
        record.metadataURI ||
        (onboarding[0] ? text(onboarding[0].metadata_uri) : record.metadataURI),
      onboardingId: record.onboardingId ?? (onboarding[0] ? text(onboarding[0].id) : null),
      consentDeadline:
        record.consentDeadline ?? (onboarding[0] ? integer(onboarding[0].deadline) : null),
      registeredAt:
        record.registeredAt ??
        (onboarding[0] ? ninteger(onboarding[0].registered_at) : null),
      lastDecision: decision[0]
        ? {
            decisionId: text(decision[0].payload_hash) as Hex,
            action: text(decisionPayload.action),
            requestId: ntext(decision[0].request_id),
            timestamp: integer(decision[0].decided_at),
          }
        : null,
      accounting: snapshot[0]
        ? {
            availableLiquidity: text(snapshot[0].available_liquidity),
            totalReserved: text(snapshot[0].total_reserved),
            totalDisbursed: text(snapshot[0].total_disbursed),
            principalRepaid: text(snapshot[0].principal_repaid),
            interestReceived: text(snapshot[0].interest_received),
            asOfBlock: text(snapshot[0].block_number),
          }
        : null,
    };
  }

  // ---------------------------------------------------------------- requests

  async upsertRequest(record: RequestRecord): Promise<void> {
    await this.run(
      `INSERT INTO requests
         (chain_id, request_id, borrower, principal, months, max_apr_bps, max_emi,
          max_collateral, terms_hash, status, expires_at, loan_id, created_tx_hash,
          created_block, created_log_index, updated_block, marketplace, loan_token,
          collateral_token, chain_created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'0',0,'0',$14,$15,$16,$17)
       ON CONFLICT (chain_id, request_id) DO UPDATE SET
         borrower = excluded.borrower,
         principal = excluded.principal,
         months = excluded.months,
         max_apr_bps = excluded.max_apr_bps,
         max_emi = excluded.max_emi,
         max_collateral = excluded.max_collateral,
         terms_hash = excluded.terms_hash,
         status = excluded.status,
         expires_at = excluded.expires_at,
         loan_id = excluded.loan_id,
         created_tx_hash = excluded.created_tx_hash,
         marketplace = excluded.marketplace,
         loan_token = excluded.loan_token,
         collateral_token = excluded.collateral_token,
         chain_created_at = excluded.chain_created_at,
         updated_at = now()`,
      [
        record.chainId,
        record.requestId,
        lower(record.borrower),
        record.principal,
        record.durationMonths,
        record.maxAprBps,
        record.maxInstallment,
        record.maxCollateral,
        lower(record.termsHash),
        requestStatusToDb(record.status),
        record.expiresAt,
        record.loanId,
        hexOrZero(record.createdTxHash),
        addressOrZero(record.marketplace),
        addressOrZero(record.loanToken),
        addressOrZero(record.collateralToken),
        record.createdAt,
      ],
    );
  }

  async getRequest(requestId: string): Promise<RequestRecord | null> {
    const rows = await this.rows(
      `SELECT * FROM requests WHERE request_id = $1 ORDER BY chain_id ASC LIMIT 1`,
      [requestId],
    );
    return rows[0] ? requestRecord(rows[0]) : null;
  }

  async listRequests(): Promise<RequestRecord[]> {
    const rows = await this.rows(`SELECT * FROM requests ORDER BY created_at ASC, request_id ASC`);
    return rows.map(requestRecord);
  }

  // ------------------------------------------------------------------ offers

  async upsertOffer(record: OfferRecord): Promise<void> {
    const parent = await this.rows(
      `SELECT chain_id FROM requests WHERE request_id = $1 ORDER BY chain_id ASC LIMIT 1`,
      [record.requestId],
    );
    const chainId = parent[0] ? integer(parent[0].chain_id) : 0;
    await this.run(
      `INSERT INTO offers
         (chain_id, offer_id, request_id, agent_id, vault_address, principal, apr_bps,
          emi, total, collateral, terms_hash, status, expires_at, replaced_by_offer_id,
          tx_hash, block_number, log_index, updated_block, agent_address,
          installment_count, final_installment, chain_created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,NULL,$14,'0',0,'0',$15,$16,$17,$18)
       ON CONFLICT (chain_id, offer_id) DO UPDATE SET
         request_id = excluded.request_id,
         agent_id = excluded.agent_id,
         vault_address = excluded.vault_address,
         principal = excluded.principal,
         apr_bps = excluded.apr_bps,
         emi = excluded.emi,
         total = excluded.total,
         collateral = excluded.collateral,
         terms_hash = excluded.terms_hash,
         status = excluded.status,
         expires_at = excluded.expires_at,
         tx_hash = excluded.tx_hash,
         agent_address = excluded.agent_address,
         installment_count = excluded.installment_count,
         final_installment = excluded.final_installment,
         chain_created_at = excluded.chain_created_at,
         updated_at = now()`,
      [
        chainId,
        record.offerId,
        record.requestId,
        record.agentId,
        addressOrZero(record.vault),
        record.reservedAmount || "1",
        record.aprBps,
        record.installment || "1",
        record.totalRepayment || "1",
        record.collateral || "1",
        lower(record.termsHash),
        offerStatusToDb(record.status),
        record.expiresAt,
        hexOrZero(record.txHash),
        addressOrZero(record.agentAddress),
        Math.max(1, record.installmentCount),
        record.finalInstallment || record.installment || "1",
        record.createdAt,
      ],
    );
  }

  async getOffer(offerId: string): Promise<OfferRecord | null> {
    const rows = await this.rows(
      `SELECT * FROM offers WHERE offer_id = $1 ORDER BY chain_id ASC LIMIT 1`,
      [offerId],
    );
    return rows[0] ? offerRecord(rows[0]) : null;
  }

  async listOffers(): Promise<OfferRecord[]> {
    const rows = await this.rows(`SELECT * FROM offers ORDER BY created_at ASC, offer_id ASC`);
    return rows.map(offerRecord);
  }

  // ------------------------------------------------------------------- loans

  async upsertLoan(record: LoanRecord): Promise<void> {
    await this.withClient(async (client) => {
      await client.query(
        `INSERT INTO loans
           (chain_id, loan_id, request_id, offer_id, agent_id, borrower, vault_address,
            principal, apr_bps, emi, total, collateral, installment_count,
            principal_paid, interest_paid, paid_total, paid_count, recovery, bad_debt,
            status, started_at, next_due_at, defaulted_at, liquidated_at,
            created_tx_hash, created_block, updated_block, loan_token, collateral_token,
            final_installment, grace_seconds, amount_due, payments, recovered_principal,
            recovered_interest, liquidation_tx_hash)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,
                 $20,$21,$22,NULL,$23,$24,'0','0',$25,$26,$27,$28,$29,$30::jsonb,$31,$32,$33)
         ON CONFLICT (chain_id, loan_id) DO UPDATE SET
           principal_paid = excluded.principal_paid,
           interest_paid = excluded.interest_paid,
           paid_total = excluded.paid_total,
           paid_count = excluded.paid_count,
           recovery = excluded.recovery,
           bad_debt = excluded.bad_debt,
           status = excluded.status,
           started_at = excluded.started_at,
           next_due_at = excluded.next_due_at,
           liquidated_at = excluded.liquidated_at,
           loan_token = excluded.loan_token,
           collateral_token = excluded.collateral_token,
           final_installment = excluded.final_installment,
           grace_seconds = excluded.grace_seconds,
           amount_due = excluded.amount_due,
           payments = excluded.payments,
           recovered_principal = excluded.recovered_principal,
           recovered_interest = excluded.recovered_interest,
           liquidation_tx_hash = excluded.liquidation_tx_hash,
           created_tx_hash = CASE WHEN excluded.created_tx_hash <> '0x0000000000000000000000000000000000000000000000000000000000000000'
                                  THEN excluded.created_tx_hash ELSE loans.created_tx_hash END,
           updated_at = now()`,
        [
          record.chainId,
          record.loanId,
          record.requestId,
          record.offerId,
          record.agentId,
          lower(record.borrower),
          addressOrZero(record.vault),
          record.principal,
          record.aprBps,
          record.installment,
          record.total,
          record.collateral,
          record.installmentCount,
          record.principalPaid,
          record.interestPaid,
          record.paid || "0",
          record.paidCount,
          record.recovery ?? "0",
          record.badDebt ?? "0",
          loanStatusToDb(record.status),
          record.startedAt,
          record.nextDue,
          record.liquidatedAt,
          hexOrZero(record.createdTxHash ?? null),
          addressOrZero(record.loanToken),
          addressOrZero(record.collateralToken),
          record.finalInstallment || record.installment,
          record.graceSeconds,
          record.amountDue,
          JSON.stringify(record.payments ?? []),
          record.recoveredPrincipal,
          record.recoveredInterest,
          lowerOrNull(record.liquidationTxHash),
        ],
      );

      for (const row of record.schedule) {
        const paid = row.paidAt !== null;
        await client.query(
          `INSERT INTO installments
             (chain_id, loan_id, installment_index, principal_due, interest_due,
              amount_due, amount_paid, due_at, paid_at, tx_hash, updated_block,
              grace_ends_at, status)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'0',$11,$12)
           ON CONFLICT (chain_id, loan_id, installment_index) DO UPDATE SET
             principal_due = excluded.principal_due,
             interest_due = excluded.interest_due,
             amount_due = excluded.amount_due,
             amount_paid = excluded.amount_paid,
             due_at = excluded.due_at,
             paid_at = excluded.paid_at,
             tx_hash = excluded.tx_hash,
             grace_ends_at = excluded.grace_ends_at,
             status = excluded.status`,
          [
            record.chainId,
            record.loanId,
            row.index,
            row.principal,
            row.interest,
            row.amount,
            paid ? row.amount : "0",
            row.dueAt,
            row.paidAt,
            lowerOrNull(row.txHash),
            row.graceEndsAt,
            row.status,
          ],
        );
      }
    });
  }

  async getLoan(loanId: string): Promise<LoanRecord | null> {
    const rows = await this.rows(
      `SELECT * FROM loans WHERE loan_id = $1 ORDER BY chain_id ASC LIMIT 1`,
      [loanId],
    );
    if (!rows[0]) return null;
    const scheduleRows = await this.rows(
      `SELECT * FROM installments
        WHERE chain_id = $1 AND loan_id = $2
        ORDER BY installment_index ASC`,
      [integer(rows[0].chain_id), loanId],
    );
    return loanRecord(
      rows[0],
      scheduleRows.map(installmentRecord),
      list<PaymentRecord>(rows[0].payments),
    );
  }

  async listLoans(): Promise<LoanRecord[]> {
    const rows = await this.rows(`SELECT * FROM loans ORDER BY created_at ASC, loan_id ASC`);
    return Promise.all(
      rows.map(async (row) => {
        const scheduleRows = await this.rows(
          `SELECT * FROM installments
            WHERE chain_id = $1 AND loan_id = $2
            ORDER BY installment_index ASC`,
          [integer(row.chain_id), text(row.loan_id)],
        );
        return loanRecord(
          row,
          scheduleRows.map(installmentRecord),
          list<PaymentRecord>(row.payments),
        );
      }),
    );
  }

  // --------------------------------------------------------------- decisions

  async insertDecision(record: DecisionRecord): Promise<void> {
    const payload = {
      schemaVersion: "instifi.decision.v1",
      decisionId: record.decisionId,
      chainId: record.chainId,
      registry: lower(record.registry),
      agentId: record.agentId,
      runtime: lower(record.runtime),
      requestId: record.requestId,
      kind: record.kind,
      action: record.action,
      terms: record.terms,
      policyHash: lower(record.policyHash),
      oracle: record.oracle,
      observedAt: record.observedAt,
      txHash: lowerOrNull(record.txHash),
      reason: record.reason,
    };

    await this.run(
      `INSERT INTO decisions
         (id, chain_id, agent_id, runtime_address, signer, decision_kind, request_id,
          offer_id, payload, payload_hash, signature, decided_at, verified, hcs_topic_id,
          hcs_sequence, received_at, signature_hash, source, hcs_consensus_timestamp)
       VALUES ($1,$2,$3,$4,$4,$5,$6,NULL,$7::jsonb,$8,$9,$10,true,$11,$12,
               to_timestamp($13::double precision),$14,$15,$16)
       ON CONFLICT DO NOTHING`,
      [
        lower(record.decisionId),
        record.chainId,
        record.agentId,
        lower(record.runtime),
        record.kind,
        record.requestId,
        JSON.stringify(payload),
        lower(record.decisionHash),
        lower(record.signature),
        record.observedAt,
        record.hcs?.topicId ?? null,
        record.hcs?.sequence ?? null,
        record.receivedAt,
        lower(record.signatureHash),
        record.source,
        record.hcs?.consensusTimestamp ?? null,
      ],
    );
  }

  async findDecisionByHash(hash: string): Promise<DecisionRecord | null> {
    const rows = await this.rows(
      `SELECT * FROM decisions WHERE payload_hash = $1
        ORDER BY received_at DESC, decided_at DESC LIMIT 1`,
      [lower(hash)],
    );
    return rows[0] ? decisionRecord(rows[0]) : null;
  }

  async getDecision(decisionId: string): Promise<DecisionRecord | null> {
    const rows = await this.rows(`SELECT * FROM decisions WHERE id = $1`, [
      lower(decisionId),
    ]);
    return rows[0] ? decisionRecord(rows[0]) : null;
  }

  async listDecisions(): Promise<DecisionRecord[]> {
    const rows = await this.rows(
      `SELECT * FROM decisions ORDER BY received_at ASC, decided_at ASC, id ASC`,
    );
    return rows.map(decisionRecord);
  }

  async latestDecisionFor(agentId: string): Promise<DecisionRecord | null> {
    const rows = await this.rows(
      `SELECT * FROM decisions WHERE agent_id = $1
        ORDER BY received_at DESC, id DESC LIMIT 1`,
      [agentId],
    );
    return rows[0] ? decisionRecord(rows[0]) : null;
  }

  async recordAgentSeen(input: { chainId: number; agentId: string; at: number }): Promise<void> {
    await this.run(
      `UPDATE agents SET last_seen_at = to_timestamp($3)
        WHERE chain_id = $1 AND agent_id = $2`,
      [input.chainId, input.agentId, input.at],
    );
  }

  async countDecisionsSince(input: { agentId: string; since: number; action?: string }): Promise<number> {
    const rows = await this.rows(
      `SELECT COUNT(*)::int AS count FROM decisions
        WHERE agent_id = $1 AND received_at >= to_timestamp($2)
          ${input.action ? "AND payload->>'action' = $3" : ""}`,
      input.action ? [input.agentId, input.since, input.action] : [input.agentId, input.since],
    );
    return Number(rows[0]?.count ?? 0);
  }

  // ------------------------------------------------------------------ faucet

  async insertFaucetClaim(claim: FaucetClaim): Promise<void> {
    // The row is written after both deliveries succeed, so it is already SENT.
    // `tx_hash` carries the tWETH EVM hash; `transaction_id` carries the Hedera
    // transaction id for the iUSDC transfer.
    await this.run(
      `INSERT INTO faucet_claims
         (chain_id, account, token_address, amount_atomic, window_start, status,
          transaction_id, collateral_transaction_id, claimed_at, cooldown_ends_at,
          tx_hash, sent_at)
       VALUES ($1,$2,$3,$4,to_timestamp($5::double precision),'SENT',$6,$7,$5,$8,$7,
               to_timestamp($5::double precision))
       ON CONFLICT DO NOTHING`,
      [
        claim.chainId,
        lower(claim.address),
        lower(claim.tokenAddress),
        claim.amountAtomic,
        claim.claimedAt,
        claim.transactionId,
        lower(claim.collateralTransactionId),
        claim.cooldownEndsAt,
      ],
    );
  }

  async reserveFaucetClaim(claim: FaucetClaim): Promise<FaucetReservation> {
    return this.withClient(async (client) => {
      // Serialise claims per (chain, account): two requests with different
      // idempotency keys must not both see "no claim" and both pay out.
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
        `faucet:${claim.chainId}:${lower(claim.address)}`,
      ]);
      const latest = await client.query(
        `SELECT * FROM faucet_claims
          WHERE chain_id = $1 AND account = $2
          ORDER BY claimed_at DESC, requested_at DESC LIMIT 1`,
        [claim.chainId, lower(claim.address)],
      );
      const row = latest.rows[0] as Record<string, unknown> | undefined;
      if (row && integer(row.cooldown_ends_at) > claim.claimedAt) {
        const existing = faucetClaimRecord(row);
        if (existing.status === "PARTIAL" && existing.collateralTransactionId) {
          await client.query(`UPDATE faucet_claims SET status = 'PENDING', error_code = NULL WHERE id = $1`, [
            row.id,
          ]);
          return {
            kind: "reserved" as const,
            claimedAt: existing.claimedAt,
            cooldownEndsAt: existing.cooldownEndsAt,
            collateralTransactionId: existing.collateralTransactionId,
          };
        }
        return { kind: "cooldown" as const, existing };
      }
      const inserted = await client.query(
        `INSERT INTO faucet_claims
           (chain_id, account, token_address, amount_atomic, window_start, status,
            claimed_at, cooldown_ends_at)
         VALUES ($1,$2,$3,$4,to_timestamp($5::double precision),'PENDING',$5,$6)
         ON CONFLICT DO NOTHING
         RETURNING id`,
        [
          claim.chainId,
          lower(claim.address),
          lower(claim.tokenAddress),
          claim.amountAtomic,
          claim.claimedAt,
          claim.cooldownEndsAt,
        ],
      );
      if ((inserted.rowCount ?? 0) === 0) {
        // The same window already holds a row; treat it as the active claim.
        return { kind: "cooldown" as const, existing: row ? faucetClaimRecord(row) : { ...claim } };
      }
      return {
        kind: "reserved" as const,
        claimedAt: claim.claimedAt,
        cooldownEndsAt: claim.cooldownEndsAt,
        collateralTransactionId: null,
      };
    });
  }

  async completeFaucetClaim(claim: FaucetClaim): Promise<void> {
    const updated = await this.run(
      `UPDATE faucet_claims
          SET status = 'SENT', transaction_id = $4, collateral_transaction_id = $5,
              tx_hash = $5, sent_at = now(), cooldown_ends_at = $6, error_code = NULL
        WHERE chain_id = $1 AND account = $2 AND claimed_at = $3 AND status = 'PENDING'`,
      [
        claim.chainId,
        lower(claim.address),
        claim.claimedAt,
        claim.transactionId,
        lower(claim.collateralTransactionId),
        claim.cooldownEndsAt,
      ],
    );
    // A reservation that vanished must not lose the evidence of a payout.
    if (updated === 0) await this.insertFaucetClaim(claim);
  }

  async releaseFaucetClaim(input: {
    address: string;
    chainId: number;
    claimedAt: number;
    collateralTransactionId: Hex | null;
  }): Promise<void> {
    if (input.collateralTransactionId) {
      await this.run(
        `UPDATE faucet_claims
            SET status = 'FAILED', collateral_transaction_id = $4, error_code = 'loan_undelivered'
          WHERE chain_id = $1 AND account = $2 AND claimed_at = $3 AND status = 'PENDING'`,
        [input.chainId, lower(input.address), input.claimedAt, lower(input.collateralTransactionId)],
      );
      return;
    }
    await this.run(
      `DELETE FROM faucet_claims
        WHERE chain_id = $1 AND account = $2 AND claimed_at = $3 AND status = 'PENDING'`,
      [input.chainId, lower(input.address), input.claimedAt],
    );
  }

  async listFaucetClaims(): Promise<FaucetClaim[]> {
    const rows = await this.rows(
      `SELECT * FROM faucet_claims WHERE status = 'SENT' ORDER BY window_start DESC LIMIT 500`,
    );
    return rows.map(faucetClaimRecord);
  }

  async getFaucetClaim(address: string): Promise<FaucetClaim | null> {
    const rows = await this.rows(
      `SELECT * FROM faucet_claims
        WHERE account = $1
        ORDER BY claimed_at DESC, requested_at DESC LIMIT 1`,
      [lower(address)],
    );
    return rows[0] ? faucetClaimRecord(rows[0]) : null;
  }

  // ------------------------------------------------------------------- audit

  async putAudit(
    namespace: string,
    kind: string,
    id: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    const now = Math.floor(Date.now() / 1000);
    await this.run(
      `INSERT INTO audit_records (namespace, kind, id, payload, created_at, updated_at)
       VALUES ($1,$2,$3,$4::jsonb,to_timestamp($5::double precision),
               to_timestamp($5::double precision))
       ON CONFLICT (namespace, kind, id) DO UPDATE SET
         payload = excluded.payload,
         updated_at = to_timestamp($6::double precision)`,
      [namespace, kind, id, JSON.stringify(payload), now, now],
    );
  }

  async listAudit(namespace: string, kind: string): Promise<AuditEntry[]> {
    const rows = await this.rows(
      `SELECT * FROM audit_records
        WHERE namespace = $1 AND kind = $2
        ORDER BY created_at ASC, id ASC`,
      [namespace, kind],
    );
    return rows.map(auditRecord);
  }
}

/**
 * Fail-closed store used when `DATABASE_URL` is absent outside `NODE_ENV=test`.
 * Product paths must never silently run against a mock.
 */
export class DisabledStore implements ApiStore {
  readonly kind = "disabled" as const;
  readonly durable = false;

  private fail(): never {
    throw new AppError(
      "not_configured",
      "PostgreSQL is not configured. Set DATABASE_URL to enable durable storage.",
    );
  }

  async health(): Promise<StoreHealth> {
    return {
      status: "unavailable",
      latencyMs: null,
      error: "DATABASE_URL is not set.",
    };
  }

  async close(): Promise<void> {}

  async insertOnboarding(): Promise<void> { this.fail(); }
  async getOnboarding(): Promise<OnboardingRecord | null> { this.fail(); }
  async updateOnboarding(): Promise<OnboardingRecord> { this.fail(); }
  async listOnboarding(): Promise<OnboardingRecord[]> { this.fail(); }
  async upsertAgent(): Promise<void> { this.fail(); }
  async getAgent(): Promise<AgentRecord | null> { this.fail(); }
  async listAgents(): Promise<AgentRecord[]> { this.fail(); }
  async upsertRequest(): Promise<void> { this.fail(); }
  async getRequest(): Promise<RequestRecord | null> { this.fail(); }
  async listRequests(): Promise<RequestRecord[]> { this.fail(); }
  async upsertOffer(): Promise<void> { this.fail(); }
  async getOffer(): Promise<OfferRecord | null> { this.fail(); }
  async listOffers(): Promise<OfferRecord[]> { this.fail(); }
  async upsertLoan(): Promise<void> { this.fail(); }
  async getLoan(): Promise<LoanRecord | null> { this.fail(); }
  async listLoans(): Promise<LoanRecord[]> { this.fail(); }
  async insertDecision(): Promise<void> { this.fail(); }
  async findDecisionByHash(): Promise<DecisionRecord | null> { this.fail(); }
  async getDecision(): Promise<DecisionRecord | null> { this.fail(); }
  async listDecisions(): Promise<DecisionRecord[]> { this.fail(); }
  async latestDecisionFor(): Promise<DecisionRecord | null> { this.fail(); }
  async countDecisionsSince(): Promise<number> { this.fail(); }
  async recordAgentSeen(): Promise<void> { this.fail(); }
  async insertFaucetClaim(): Promise<void> { this.fail(); }
  async reserveFaucetClaim(): Promise<FaucetReservation> { this.fail(); }
  async completeFaucetClaim(): Promise<void> { this.fail(); }
  async releaseFaucetClaim(): Promise<void> { this.fail(); }
  async getFaucetClaim(): Promise<FaucetClaim | null> { this.fail(); }
  async listFaucetClaims(): Promise<FaucetClaim[]> { this.fail(); }
  async putAudit(): Promise<void> { this.fail(); }
  async listAudit(): Promise<AuditEntry[]> { this.fail(); }
}

export function createStore(
  databaseUrl: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
): ApiStore {
  const url = (databaseUrl ?? "").trim();
  if (url.length > 0) return new PostgresStore(url);
  if ((env.NODE_ENV ?? process.env.NODE_ENV) === "test") return new MemoryStore();
  return new DisabledStore();
}
