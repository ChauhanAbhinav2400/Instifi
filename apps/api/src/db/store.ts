import { AppError } from "../errors.ts";

/**
 * Data store port shared by the API, the indexer, the relay and the HCS mirror.
 *
 * PostgreSQL is the product persistence layer (plan `30-data.md`). The in-memory
 * implementation exists for tests only: `openStore()` refuses to hand it out
 * outside `NODE_ENV=test` when `DATABASE_URL` is absent. All writes are absolute
 * upserts with a monotonic block guard, so projecting the same event twice yields
 * the same row (`INV-D01`).
 */

export type StoreKind = "postgres" | "memory" | "disabled";

export interface QueryResult {
  rowCount: number;
  rows: Array<Record<string, unknown>>;
}

/** One row of the raw `chain_events` table. */
export interface ChainEventRow {
  chainId: number;
  txHash: string;
  logIndex: number;
  blockNumber: string;
  blockHash: string;
  blockTime: number;
  contractAddress: string;
  eventName: string;
  topic0: string;
  payload: Record<string, unknown>;
}

export interface CursorRow {
  chainId: number;
  stream: string;
  blockNumber: string;
  blockHash: string | null;
  finalizedBlock: string;
  status: "OK" | "DEGRADED" | "STALLED";
  lastError: string | null;
}

export interface RequestRow {
  chainId: number;
  requestId: string;
  borrower: string;
  principal: string;
  months: number;
  maxAprBps: number;
  maxEmi: string;
  maxCollateral: string;
  termsHash: string;
  status: string;
  expiresAt: number;
  loanId: string | null;
  createdTxHash: string;
  createdBlock: string;
  createdLogIndex: number;
  updatedBlock: string;
}

export interface OfferRow {
  chainId: number;
  offerId: string;
  requestId: string;
  agentId: string;
  vaultAddress: string;
  principal: string;
  aprBps: number;
  emi: string;
  total: string;
  collateral: string;
  termsHash: string;
  status: string;
  expiresAt: number;
  replacedByOfferId: string | null;
  txHash: string;
  blockNumber: string;
  logIndex: number;
  updatedBlock: string;
}

export interface LoanRow {
  chainId: number;
  loanId: string;
  requestId: string;
  offerId: string;
  agentId: string;
  borrower: string;
  vaultAddress: string;
  principal: string;
  aprBps: number;
  emi: string;
  total: string;
  collateral: string;
  installmentCount: number;
  principalPaid: string;
  interestPaid: string;
  paidTotal: string;
  paidCount: number;
  recovery: string;
  badDebt: string;
  status: string;
  startedAt: number;
  nextDueAt: number;
  defaultedAt: number | null;
  liquidatedAt: number | null;
  createdTxHash: string;
  createdBlock: string;
  updatedBlock: string;
}

export interface InstallmentRow {
  chainId: number;
  loanId: string;
  installmentIndex: number;
  principalDue: string;
  interestDue: string;
  amountDue: string;
  amountPaid: string;
  dueAt: number;
  paidAt: number | null;
  txHash: string | null;
  updatedBlock: string;
}

export interface AgentRow {
  chainId: number;
  agentId: string;
  operatorAddress: string;
  runtimeAddress: string;
  vaultAddress: string;
  previousRuntime: string | null;
  metadataUri: string;
  metadataHash: string;
  policyHash: string;
  ensName: string | null;
  identityId: string | null;
  status: string;
  registeredTxHash: string;
  registeredBlock: string;
  updatedBlock: string;
}

export interface VaultSnapshotRow {
  chainId: number;
  vaultAddress: string;
  blockNumber: string;
  logIndex: number;
  agentId: string | null;
  eventName: string;
  availableLiquidity: string;
  totalReserved: string;
  totalDisbursed: string;
  principalRepaid: string;
  interestReceived: string;
  totalDeposits: string;
  totalWithdrawals: string;
}

export const OUTBOX_KINDS = ["HCS_MARKET", "HCS_DECISION", "HCS_ECONOMICS"] as const;
export type OutboxKind = (typeof OUTBOX_KINDS)[number];

/**
 * Storage statuses from `30a-data-schema.md` §2.11. The relay vocabulary in
 * `30b` maps onto them as PREPARED -> PENDING (or LEASED while in flight),
 * SUBMITTED -> SUBMITTED, CONFIRMED -> CONFIRMED, and
 * RECONCILIATION_REQUIRED -> DEAD (or a stale lease that reconciliation owns).
 */
export type OutboxStatus = "PENDING" | "LEASED" | "SUBMITTED" | "CONFIRMED" | "DEAD";

export interface OutboxRow {
  id: number;
  chainId: number;
  kind: OutboxKind;
  dedupeKey: string;
  topicId: string | null;
  payload: Record<string, unknown>;
  status: OutboxStatus;
  attempts: number;
  availableAt: Date;
  leaseOwner: string | null;
  leaseExpiresAt: Date | null;
  transactionId: string | null;
  submittedAt: Date | null;
  confirmedAt: Date | null;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface HcsMessageRow {
  chainId: number;
  topicId: string;
  sequenceNumber: string;
  topicKind: string;
  consensusTimestamp: string;
  messageType: string | null;
  messageHash: string;
  payer: string | null;
  payload: Record<string, unknown>;
  isChunked: boolean;
}

export interface HcsCursorRow {
  chainId: number;
  topicId: string;
  topicKind: string;
  sequenceNumber: string;
  consensusTimestamp: string | null;
  status: "OK" | "DEGRADED" | "GAP";
  lastError: string | null;
}

export interface EnqueueOutboxInput {
  chainId: number;
  kind: OutboxKind;
  dedupeKey: string;
  topicId: string | null;
  payload: Record<string, unknown>;
}

export interface Store {
  readonly kind: StoreKind;
  /** True when the store has no usable backend and every call fails closed. */
  readonly disabled: boolean;

  execute(text: string, values?: readonly unknown[]): Promise<QueryResult>;
  query<T extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    values?: readonly unknown[],
  ): Promise<T[]>;
  transaction<T>(fn: (tx: Store) => Promise<T>): Promise<T>;
  close(): Promise<void>;
  health(): Promise<{ ok: boolean; detail: string | null }>;

  // chain events and the log cursor
  insertChainEvent(row: ChainEventRow): Promise<boolean>;
  /** tx hash of the AgentRegistered event for one permanent agent id. */
  findAgentRegistrationTx(chainId: number, agentId: string): Promise<string | null>;
  getCursor(chainId: number, stream: string): Promise<CursorRow | null>;
  seedCursor(row: CursorRow): Promise<void>;
  advanceCursor(row: CursorRow): Promise<void>;
  setCursorStatus(
    chainId: number,
    stream: string,
    status: CursorRow["status"],
    lastError: string | null,
  ): Promise<void>;
  rewindCursor(
    chainId: number,
    blockNumber: string,
    blockHash: string | null,
    finalizedBlock: string,
  ): Promise<void>;

  // projections
  upsertRequest(row: RequestRow): Promise<void>;
  setRequestStatus(
    chainId: number,
    requestId: string,
    status: string,
    loanId: string | null,
    updatedBlock: string,
  ): Promise<void>;
  getRequest(chainId: number, requestId: string): Promise<RequestRow | null>;

  upsertOffer(row: OfferRow): Promise<void>;
  setOfferStatus(
    chainId: number,
    offerId: string,
    status: string,
    replacedByOfferId: string | null,
    updatedBlock: string,
  ): Promise<void>;
  getOffer(chainId: number, offerId: string): Promise<OfferRow | null>;

  upsertLoan(row: LoanRow): Promise<void>;
  setLoanStatus(row: {
    chainId: number;
    loanId: string;
    status: string;
    defaultedAt: number | null;
    liquidatedAt: number | null;
    updatedBlock: string;
  }): Promise<void>;
  applyLoanPayment(row: {
    chainId: number;
    loanId: string;
    principalPaid: string;
    interestPaid: string;
    paidTotal: string;
    paidCount: number;
    nextDueAt: number;
    updatedBlock: string;
  }): Promise<void>;
  liquidateLoan(row: {
    chainId: number;
    loanId: string;
    recovery: string;
    badDebt: string;
    liquidatedAt: number;
    updatedBlock: string;
  }): Promise<void>;
  getLoan(chainId: number, loanId: string): Promise<LoanRow | null>;

  upsertInstallment(row: InstallmentRow): Promise<void>;
  payInstallment(row: {
    chainId: number;
    loanId: string;
    installmentIndex: number;
    amountPaid: string;
    paidAt: number;
    txHash: string;
    updatedBlock: string;
  }): Promise<void>;
  getInstallment(
    chainId: number,
    loanId: string,
    installmentIndex: number,
  ): Promise<InstallmentRow | null>;

  insertVaultSnapshot(row: VaultSnapshotRow): Promise<boolean>;

  upsertAgent(row: AgentRow): Promise<void>;
  updateAgentStatus(
    chainId: number,
    agentId: string,
    status: string,
    updatedBlock: string,
  ): Promise<void>;
  rotateRuntime(
    chainId: number,
    agentId: string,
    runtimeAddress: string,
    previousRuntime: string,
    updatedBlock: string,
  ): Promise<void>;
  updateAgentProfile(
    chainId: number,
    agentId: string,
    metadataUri: string,
    metadataHash: string,
    updatedBlock: string,
  ): Promise<void>;
  updateAgentHashes(row: {
    chainId: number;
    agentId: string | null;
    operatorAddress: string | null;
    metadataHash: string;
    policyHash: string;
    updatedBlock: string;
  }): Promise<number>;
  getAgent(chainId: number, agentId: string): Promise<AgentRow | null>;

  // outbox
  enqueueOutbox(row: EnqueueOutboxInput): Promise<{ id: number; inserted: boolean }>;
  leaseOutbox(input: {
    owner: string;
    limit: number;
    leaseSeconds: number;
  }): Promise<OutboxRow[]>;
  persistOutboxTransactionId(input: {
    id: number;
    owner: string;
    transactionId: string;
  }): Promise<boolean>;
  markOutboxSubmitted(input: { id: number; owner: string }): Promise<boolean>;
  confirmOutbox(input: { id: number; owner: string }): Promise<boolean>;
  failOutbox(input: {
    id: number;
    owner: string;
    error: string;
    maxAttempts: number;
  }): Promise<OutboxStatus>;
  releaseOutboxWithoutTransaction(input: { id: number; owner: string }): Promise<boolean>;
  reconcileOutbox(limit: number): Promise<OutboxRow[]>;
  requeueOutbox(input: { id: number; note: string }): Promise<boolean>;
  getOutbox(id: number): Promise<OutboxRow | null>;
  listOutbox(status?: OutboxStatus): Promise<OutboxRow[]>;

  // HCS mirror
  seedHcsCursor(row: HcsCursorRow): Promise<void>;
  getHcsCursor(chainId: number, topicId: string): Promise<HcsCursorRow | null>;
  insertHcsMessage(row: HcsMessageRow): Promise<boolean>;
  advanceHcsCursor(input: {
    chainId: number;
    topicId: string;
    fromSequence: string;
    toSequence: string;
    consensusTimestamp: string;
  }): Promise<boolean>;
  setHcsCursorStatus(input: {
    chainId: number;
    topicId: string;
    status: HcsCursorRow["status"];
    lastError: string | null;
  }): Promise<void>;
  /** Ascending by sequence; `newest` keeps the last `limit` rows, not the first. */
  listHcsMessages(input: {
    chainId: number;
    topicKind?: string;
    afterSequence?: string;
    limit: number;
    newest?: boolean;
  }): Promise<HcsMessageRow[]>;

  // audit and test helpers
  putAudit(
    namespace: string,
    kind: string,
    id: string,
    payload: Record<string, unknown>,
  ): Promise<void>;
  countRows(table: string): Promise<number>;
  truncateAll(): Promise<void>;
}

const blockGte = (left: string, right: string): boolean => BigInt(left) >= BigInt(right);
const blockLt = (left: string, right: string): boolean => BigInt(left) < BigInt(right);
const clone = <T>(value: T): T => structuredClone(value);

const byNumber = (a: { id: number }, b: { id: number }) => a.id - b.id;

export class MemoryStore implements Store {
  readonly kind = "memory" as const;
  readonly disabled = false;

  private events = new Map<string, ChainEventRow>();
  private cursors = new Map<string, CursorRow>();
  private requests = new Map<string, RequestRow>();
  private offers = new Map<string, OfferRow>();
  private loans = new Map<string, LoanRow>();
  private installments = new Map<string, InstallmentRow>();
  private agents = new Map<string, AgentRow>();
  private vaults = new Map<string, VaultSnapshotRow>();
  private outbox = new Map<number, OutboxRow>();
  private outboxSequence = 0;
  private hcsMessages = new Map<string, HcsMessageRow>();
  private hcsCursors = new Map<string, HcsCursorRow>();
  private audit = new Map<string, { payload: Record<string, unknown>; updatedAt: Date }>();

  async execute(text: string, values: readonly unknown[] = []): Promise<QueryResult> {
    // Raw SQL is not interpreted by the in-memory fixture. Tests use the typed
    // methods; production paths never reach this branch.
    throw new Error(`MemoryStore cannot execute raw SQL: ${text.slice(0, 60)} (${values.length} args)`);
  }

  async query<T extends Record<string, unknown>>(
    text: string,
    values: readonly unknown[] = [],
  ): Promise<T[]> {
    await this.execute(text, values);
    return [];
  }

  async transaction<T>(fn: (tx: Store) => Promise<T>): Promise<T> {
    const snapshot = this.snapshot();
    try {
      return await fn(this);
    } catch (error) {
      this.restore(snapshot);
      throw error;
    }
  }

  async close(): Promise<void> {}

  async health(): Promise<{ ok: boolean; detail: string | null }> {
    return { ok: true, detail: null };
  }

  // ---------------------------------------------------------------- events

  async insertChainEvent(row: ChainEventRow): Promise<boolean> {
    const key = `${row.chainId}:${row.txHash}:${row.logIndex}`;
    if (this.events.has(key)) return false;
    this.events.set(key, clone(row));
    return true;
  }

  async findAgentRegistrationTx(chainId: number, agentId: string): Promise<string | null> {
    let found: ChainEventRow | null = null;
    for (const event of this.events.values()) {
      if (event.chainId !== chainId) continue;
      if (event.eventName !== "AgentRegistered") continue;
      if (String(event.payload.agentId ?? "") !== agentId) continue;
      if (!found || event.blockNumber < found.blockNumber) found = event;
    }
    return found?.txHash ?? null;
  }

  async getCursor(chainId: number, stream: string): Promise<CursorRow | null> {
    const row = this.cursors.get(`${chainId}:${stream}`);
    return row ? clone(row) : null;
  }

  async seedCursor(row: CursorRow): Promise<void> {
    const key = `${row.chainId}:${row.stream}`;
    if (!this.cursors.has(key)) this.cursors.set(key, clone(row));
  }

  async advanceCursor(row: CursorRow): Promise<void> {
    this.cursors.set(`${row.chainId}:${row.stream}`, clone(row));
  }

  async setCursorStatus(
    chainId: number,
    stream: string,
    status: CursorRow["status"],
    lastError: string | null,
  ): Promise<void> {
    const row = this.cursors.get(`${chainId}:${stream}`);
    if (row) this.cursors.set(`${chainId}:${stream}`, { ...row, status, lastError });
  }

  async rewindCursor(
    chainId: number,
    blockNumber: string,
    blockHash: string | null,
    finalizedBlock: string,
  ): Promise<void> {
    const row = this.cursors.get(`${chainId}:logs`);
    if (!row) return;
    this.cursors.set(`${chainId}:logs`, {
      ...row,
      blockNumber,
      blockHash,
      finalizedBlock,
      status: "DEGRADED",
      lastError: `reorg detected at block ${blockNumber}`,
    });
  }

  // ----------------------------------------------------------- projections

  async upsertRequest(row: RequestRow): Promise<void> {
    const key = `${row.chainId}:${row.requestId}`;
    const existing = this.requests.get(key);
    if (existing && !blockLt(existing.updatedBlock, row.updatedBlock)) return;
    this.requests.set(key, clone(row));
  }

  async setRequestStatus(
    chainId: number,
    requestId: string,
    status: string,
    loanId: string | null,
    updatedBlock: string,
  ): Promise<void> {
    const key = `${chainId}:${requestId}`;
    const existing = this.requests.get(key);
    if (!existing || !blockGte(updatedBlock, existing.updatedBlock)) return;
    this.requests.set(key, {
      ...existing,
      status,
      loanId: loanId ?? existing.loanId,
      updatedBlock,
    });
  }

  async getRequest(chainId: number, requestId: string): Promise<RequestRow | null> {
    const row = this.requests.get(`${chainId}:${requestId}`);
    return row ? clone(row) : null;
  }

  async upsertOffer(row: OfferRow): Promise<void> {
    const key = `${row.chainId}:${row.offerId}`;
    const existing = this.offers.get(key);
    if (existing && !blockLt(existing.updatedBlock, row.updatedBlock)) return;
    if (row.status === "RESERVED" || row.status === "ACCEPTED") {
      for (const other of this.offers.values()) {
        if (
          other.chainId === row.chainId &&
          other.requestId === row.requestId &&
          other.agentId === row.agentId &&
          other.offerId !== row.offerId &&
          (other.status === "RESERVED" || other.status === "ACCEPTED")
        ) {
          throw new AppError(
            "duplicate_active_offer",
            `Agent ${row.agentId} already has an active offer on request ${row.requestId}.`,
          );
        }
      }
    }
    this.offers.set(key, clone(row));
  }

  async setOfferStatus(
    chainId: number,
    offerId: string,
    status: string,
    replacedByOfferId: string | null,
    updatedBlock: string,
  ): Promise<void> {
    const key = `${chainId}:${offerId}`;
    const existing = this.offers.get(key);
    if (!existing || !blockGte(updatedBlock, existing.updatedBlock)) return;
    this.offers.set(key, {
      ...existing,
      status,
      replacedByOfferId: replacedByOfferId ?? existing.replacedByOfferId,
      updatedBlock,
    });
  }

  async getOffer(chainId: number, offerId: string): Promise<OfferRow | null> {
    const row = this.offers.get(`${chainId}:${offerId}`);
    return row ? clone(row) : null;
  }

  async upsertLoan(row: LoanRow): Promise<void> {
    const key = `${row.chainId}:${row.loanId}`;
    const existing = this.loans.get(key);
    if (existing && !blockLt(existing.updatedBlock, row.updatedBlock)) return;
    this.loans.set(key, clone(row));
  }

  async setLoanStatus(row: {
    chainId: number;
    loanId: string;
    status: string;
    defaultedAt: number | null;
    liquidatedAt: number | null;
    updatedBlock: string;
  }): Promise<void> {
    const key = `${row.chainId}:${row.loanId}`;
    const existing = this.loans.get(key);
    if (!existing || !blockGte(row.updatedBlock, existing.updatedBlock)) return;
    this.loans.set(key, {
      ...existing,
      status: row.status,
      defaultedAt: row.defaultedAt ?? existing.defaultedAt,
      liquidatedAt: row.liquidatedAt ?? existing.liquidatedAt,
      updatedBlock: row.updatedBlock,
    });
  }

  async applyLoanPayment(row: {
    chainId: number;
    loanId: string;
    principalPaid: string;
    interestPaid: string;
    paidTotal: string;
    paidCount: number;
    nextDueAt: number;
    updatedBlock: string;
  }): Promise<void> {
    const key = `${row.chainId}:${row.loanId}`;
    const existing = this.loans.get(key);
    if (!existing || !blockGte(row.updatedBlock, existing.updatedBlock)) return;
    // Counters are cumulative on-chain values. A replay of an earlier payment
    // must not move `next_due_at` or the totals back.
    if (existing.paidCount > row.paidCount) return;
    this.loans.set(key, {
      ...existing,
      principalPaid: row.principalPaid,
      interestPaid: row.interestPaid,
      paidTotal: row.paidTotal,
      paidCount: row.paidCount,
      nextDueAt: row.nextDueAt,
      updatedBlock: row.updatedBlock,
    });
  }

  async liquidateLoan(row: {
    chainId: number;
    loanId: string;
    recovery: string;
    badDebt: string;
    liquidatedAt: number;
    updatedBlock: string;
  }): Promise<void> {
    const key = `${row.chainId}:${row.loanId}`;
    const existing = this.loans.get(key);
    if (!existing || !blockGte(row.updatedBlock, existing.updatedBlock)) return;
    this.loans.set(key, {
      ...existing,
      recovery: row.recovery,
      badDebt: row.badDebt,
      liquidatedAt: row.liquidatedAt,
      status: "LIQUIDATED",
      updatedBlock: row.updatedBlock,
    });
  }

  async getLoan(chainId: number, loanId: string): Promise<LoanRow | null> {
    const row = this.loans.get(`${chainId}:${loanId}`);
    return row ? clone(row) : null;
  }

  async upsertInstallment(row: InstallmentRow): Promise<void> {
    const key = `${row.chainId}:${row.loanId}:${row.installmentIndex}`;
    const existing = this.installments.get(key);
    // A schedule row is written once; a paid row is never rewritten (INV-F07).
    if (existing && (existing.paidAt !== null || !blockLt(existing.updatedBlock, row.updatedBlock))) {
      return;
    }
    this.installments.set(key, clone(row));
  }

  async payInstallment(row: {
    chainId: number;
    loanId: string;
    installmentIndex: number;
    amountPaid: string;
    paidAt: number;
    txHash: string;
    updatedBlock: string;
  }): Promise<void> {
    const key = `${row.chainId}:${row.loanId}:${row.installmentIndex}`;
    const existing = this.installments.get(key);
    if (!existing) {
      throw new AppError(
        "internal_error",
        `Installment ${row.installmentIndex} of loan ${row.loanId} is missing from the schedule.`,
      );
    }
    // Idempotent: the payment is the only writer of paid_at and amount_paid.
    if (existing.paidAt !== null) return;
    this.installments.set(key, {
      ...existing,
      amountPaid: row.amountPaid,
      paidAt: row.paidAt,
      txHash: row.txHash,
      updatedBlock: row.updatedBlock,
    });
  }

  async getInstallment(
    chainId: number,
    loanId: string,
    installmentIndex: number,
  ): Promise<InstallmentRow | null> {
    const row = this.installments.get(`${chainId}:${loanId}:${installmentIndex}`);
    return row ? clone(row) : null;
  }

  async insertVaultSnapshot(row: VaultSnapshotRow): Promise<boolean> {
    const key = `${row.chainId}:${row.vaultAddress}:${row.blockNumber}:${row.logIndex}`;
    if (this.vaults.has(key)) return false;
    this.vaults.set(key, clone(row));
    return true;
  }

  async upsertAgent(row: AgentRow): Promise<void> {
    const key = `${row.chainId}:${row.agentId}`;
    const existing = this.agents.get(key);
    if (existing && !blockLt(existing.updatedBlock, row.updatedBlock)) return;
    this.agents.set(key, clone(row));
  }

  async updateAgentStatus(
    chainId: number,
    agentId: string,
    status: string,
    updatedBlock: string,
  ): Promise<void> {
    const key = `${chainId}:${agentId}`;
    const existing = this.agents.get(key);
    if (!existing || !blockGte(updatedBlock, existing.updatedBlock)) return;
    this.agents.set(key, { ...existing, status, updatedBlock });
  }

  async rotateRuntime(
    chainId: number,
    agentId: string,
    runtimeAddress: string,
    previousRuntime: string,
    updatedBlock: string,
  ): Promise<void> {
    const key = `${chainId}:${agentId}`;
    const existing = this.agents.get(key);
    if (!existing || !blockGte(updatedBlock, existing.updatedBlock)) return;
    this.agents.set(key, { ...existing, runtimeAddress, previousRuntime, updatedBlock });
  }

  async updateAgentProfile(
    chainId: number,
    agentId: string,
    metadataUri: string,
    metadataHash: string,
    updatedBlock: string,
  ): Promise<void> {
    const key = `${chainId}:${agentId}`;
    const existing = this.agents.get(key);
    if (!existing || !blockGte(updatedBlock, existing.updatedBlock)) return;
    this.agents.set(key, { ...existing, metadataUri, metadataHash, updatedBlock });
  }

  async updateAgentHashes(row: {
    chainId: number;
    agentId: string | null;
    operatorAddress: string | null;
    metadataHash: string;
    policyHash: string;
    updatedBlock: string;
  }): Promise<number> {
    let updated = 0;
    for (const [key, agent] of this.agents) {
      if (agent.chainId !== row.chainId) continue;
      const matches = row.agentId
        ? agent.agentId === row.agentId
        : row.operatorAddress
          ? agent.operatorAddress === row.operatorAddress
          : false;
      if (!matches || !blockGte(row.updatedBlock, agent.updatedBlock)) continue;
      this.agents.set(key, {
        ...agent,
        metadataHash: row.metadataHash,
        policyHash: row.policyHash,
        updatedBlock: row.updatedBlock,
      });
      updated += 1;
    }
    return updated;
  }

  async getAgent(chainId: number, agentId: string): Promise<AgentRow | null> {
    const row = this.agents.get(`${chainId}:${agentId}`);
    return row ? clone(row) : null;
  }

  // ---------------------------------------------------------------- outbox

  async enqueueOutbox(row: EnqueueOutboxInput): Promise<{ id: number; inserted: boolean }> {
    const key = `${row.kind}:${row.dedupeKey}`;
    for (const existing of this.outbox.values()) {
      if (`${existing.kind}:${existing.dedupeKey}` === key) {
        return { id: existing.id, inserted: false };
      }
    }
    const now = new Date();
    this.outboxSequence += 1;
    const id = this.outboxSequence;
    this.outbox.set(id, {
      id,
      chainId: row.chainId,
      kind: row.kind,
      dedupeKey: row.dedupeKey,
      topicId: row.topicId,
      payload: clone(row.payload),
      status: "PENDING",
      attempts: 0,
      availableAt: now,
      leaseOwner: null,
      leaseExpiresAt: null,
      transactionId: null,
      submittedAt: null,
      confirmedAt: null,
      lastError: null,
      createdAt: now,
      updatedAt: now,
    });
    return { id, inserted: true };
  }

  async leaseOutbox(input: {
    owner: string;
    limit: number;
    leaseSeconds: number;
  }): Promise<OutboxRow[]> {
    const now = new Date();
    const eligible = [...this.outbox.values()]
      .filter(
        (row) =>
          (row.status === "PENDING" && row.availableAt <= now) ||
          (row.status === "LEASED" && row.leaseExpiresAt !== null && row.leaseExpiresAt < now),
      )
      .sort((a, b) => a.availableAt.getTime() - b.availableAt.getTime() || byNumber(a, b))
      .slice(0, Math.max(0, input.limit));
    const claimed: OutboxRow[] = [];
    for (const row of eligible) {
      const next: OutboxRow = {
        ...row,
        status: "LEASED",
        leaseOwner: input.owner,
        leaseExpiresAt: new Date(now.getTime() + input.leaseSeconds * 1000),
        attempts: row.attempts + 1,
        updatedAt: now,
      };
      this.outbox.set(row.id, next);
      claimed.push(clone(next));
    }
    return claimed;
  }

  async persistOutboxTransactionId(input: {
    id: number;
    owner: string;
    transactionId: string;
  }): Promise<boolean> {
    const row = this.outbox.get(input.id);
    if (!row || row.status !== "LEASED" || row.leaseOwner !== input.owner) return false;
    const now = new Date();
    this.outbox.set(input.id, {
      ...row,
      transactionId: input.transactionId,
      submittedAt: row.submittedAt ?? now,
      updatedAt: now,
    });
    return true;
  }

  async markOutboxSubmitted(input: { id: number; owner: string }): Promise<boolean> {
    const row = this.outbox.get(input.id);
    if (!row || row.status !== "LEASED" || row.leaseOwner !== input.owner) return false;
    if (!row.transactionId) return false;
    const now = new Date();
    this.outbox.set(input.id, { ...row, status: "SUBMITTED", updatedAt: now });
    return true;
  }

  async confirmOutbox(input: { id: number; owner: string }): Promise<boolean> {
    const row = this.outbox.get(input.id);
    if (!row) return false;
    if (row.status !== "LEASED" && row.status !== "SUBMITTED") return false;
    if (row.leaseOwner !== input.owner) return false;
    if (!row.transactionId) return false;
    const now = new Date();
    this.outbox.set(input.id, {
      ...row,
      status: "CONFIRMED",
      confirmedAt: now,
      leaseOwner: null,
      leaseExpiresAt: null,
      lastError: null,
      updatedAt: now,
    });
    return true;
  }

  async failOutbox(input: {
    id: number;
    owner: string;
    error: string;
    maxAttempts: number;
  }): Promise<OutboxStatus> {
    const row = this.outbox.get(input.id);
    if (!row) return "DEAD";
    if (row.status !== "LEASED" && row.status !== "SUBMITTED") return row.status;
    if (row.leaseOwner !== input.owner) return row.status;
    const dead = row.attempts >= input.maxAttempts;
    const now = new Date();
    const backoffSeconds = Math.min(Math.pow(2, row.attempts) * 5, 600);
    const next: OutboxRow = {
      ...row,
      status: dead ? "DEAD" : "PENDING",
      leaseOwner: null,
      leaseExpiresAt: null,
      // A definite failure burns this transaction id; the next attempt must
      // generate a fresh one instead of resubmitting it until it expires.
      transactionId: null,
      submittedAt: null,
      lastError: input.error,
      availableAt: new Date(now.getTime() + backoffSeconds * 1000),
      updatedAt: now,
    };
    this.outbox.set(input.id, next);
    return next.status;
  }

  async releaseOutboxWithoutTransaction(input: { id: number; owner: string }): Promise<boolean> {
    const row = this.outbox.get(input.id);
    if (!row) return false;
    if (row.status !== "LEASED" && row.status !== "SUBMITTED") return false;
    if (row.leaseOwner !== input.owner) return false;
    if (row.transactionId) return false;
    this.outbox.set(input.id, {
      ...row,
      status: "PENDING",
      leaseOwner: null,
      leaseExpiresAt: null,
      updatedAt: new Date(),
    });
    return true;
  }

  async reconcileOutbox(limit: number): Promise<OutboxRow[]> {
    const now = new Date();
    const twoMinutesAgo = new Date(now.getTime() - 120_000);
    return [...this.outbox.values()]
      .filter(
        (row) =>
          (row.status === "LEASED" || row.status === "SUBMITTED") &&
          ((row.leaseExpiresAt !== null && row.leaseExpiresAt < now) ||
            (row.submittedAt !== null && row.submittedAt < twoMinutesAgo)),
      )
      .sort(byNumber)
      .slice(0, limit)
      .map(clone);
  }

  async requeueOutbox(input: { id: number; note: string }): Promise<boolean> {
    const row = this.outbox.get(input.id);
    if (!row || row.status !== "DEAD") return false;
    const now = new Date();
    this.outbox.set(input.id, {
      ...row,
      status: "PENDING",
      availableAt: now,
      lastError: `requeued: ${input.note}`,
      updatedAt: now,
    });
    return true;
  }

  async getOutbox(id: number): Promise<OutboxRow | null> {
    const row = this.outbox.get(id);
    return row ? clone(row) : null;
  }

  async listOutbox(status?: OutboxStatus): Promise<OutboxRow[]> {
    return [...this.outbox.values()]
      .filter((row) => (status ? row.status === status : true))
      .sort(byNumber)
      .map(clone);
  }

  // ------------------------------------------------------------ HCS mirror

  async seedHcsCursor(row: HcsCursorRow): Promise<void> {
    const key = `${row.chainId}:${row.topicId}`;
    if (!this.hcsCursors.has(key)) this.hcsCursors.set(key, clone(row));
  }

  async getHcsCursor(chainId: number, topicId: string): Promise<HcsCursorRow | null> {
    const row = this.hcsCursors.get(`${chainId}:${topicId}`);
    return row ? clone(row) : null;
  }

  async insertHcsMessage(row: HcsMessageRow): Promise<boolean> {
    const key = `${row.chainId}:${row.topicId}:${row.sequenceNumber}`;
    if (this.hcsMessages.has(key)) return false;
    for (const existing of this.hcsMessages.values()) {
      if (
        existing.chainId === row.chainId &&
        existing.topicId === row.topicId &&
        existing.consensusTimestamp === row.consensusTimestamp
      ) {
        return false;
      }
    }
    this.hcsMessages.set(key, clone(row));
    return true;
  }

  async advanceHcsCursor(input: {
    chainId: number;
    topicId: string;
    fromSequence: string;
    toSequence: string;
    consensusTimestamp: string;
  }): Promise<boolean> {
    const key = `${input.chainId}:${input.topicId}`;
    const row = this.hcsCursors.get(key);
    if (!row || row.sequenceNumber !== input.fromSequence) return false;
    this.hcsCursors.set(key, {
      ...row,
      sequenceNumber: input.toSequence,
      consensusTimestamp: input.consensusTimestamp,
      status: "OK",
      lastError: null,
    });
    return true;
  }


  async listHcsMessages(input: {
    chainId: number;
    topicKind?: string;
    afterSequence?: string;
    limit: number;
    newest?: boolean;
  }): Promise<HcsMessageRow[]> {
    const after = input.afterSequence ? BigInt(input.afterSequence) : 0n;
    const sorted = [...this.hcsMessages.values()]
      .filter((row) => row.chainId === input.chainId)
      .filter((row) => (input.topicKind ? row.topicKind === input.topicKind : true))
      .filter((row) => BigInt(row.sequenceNumber) > after)
      .sort((left, right) => Number(BigInt(left.sequenceNumber) - BigInt(right.sequenceNumber)));
    return (input.newest ? sorted.slice(-input.limit) : sorted.slice(0, input.limit))
      .map((row) => clone(row));
  }

  async setHcsCursorStatus(input: {
    chainId: number;
    topicId: string;
    status: HcsCursorRow["status"];
    lastError: string | null;
  }): Promise<void> {
    const key = `${input.chainId}:${input.topicId}`;
    const row = this.hcsCursors.get(key);
    if (row) this.hcsCursors.set(key, { ...row, status: input.status, lastError: input.lastError });
  }

  // ------------------------------------------------------------ audit/tests

  async putAudit(
    namespace: string,
    kind: string,
    id: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    this.audit.set(`${namespace}:${kind}:${id}`, { payload: clone(payload), updatedAt: new Date() });
  }

  async countRows(table: string): Promise<number> {
    switch (table) {
      case "chain_events":
        return this.events.size;
      case "requests":
        return this.requests.size;
      case "offers":
        return this.offers.size;
      case "loans":
        return this.loans.size;
      case "installments":
        return this.installments.size;
      case "agents":
        return this.agents.size;
      case "vault_snapshots":
        return this.vaults.size;
      case "outbox":
        return this.outbox.size;
      case "hcs_messages":
        return this.hcsMessages.size;
      case "audit_records":
        return this.audit.size;
      default:
        throw new Error(`unknown table ${table}`);
    }
  }

  async truncateAll(): Promise<void> {
    this.events.clear();
    this.cursors.clear();
    this.requests.clear();
    this.offers.clear();
    this.loans.clear();
    this.installments.clear();
    this.agents.clear();
    this.vaults.clear();
    this.outbox.clear();
    this.outboxSequence = 0;
    this.hcsMessages.clear();
    this.hcsCursors.clear();
    this.audit.clear();
  }

  private snapshot() {
    const copy = (map: Map<unknown, unknown>) =>
      new Map([...map.entries()].map(([key, value]) => [key, clone(value)]));
    return {
      events: copy(this.events),
      cursors: copy(this.cursors),
      requests: copy(this.requests),
      offers: copy(this.offers),
      loans: copy(this.loans),
      installments: copy(this.installments),
      agents: copy(this.agents),
      vaults: copy(this.vaults),
      outbox: copy(this.outbox),
      outboxSequence: this.outboxSequence,
      hcsMessages: copy(this.hcsMessages),
      hcsCursors: copy(this.hcsCursors),
      audit: copy(this.audit),
    };
  }

  private restore(snapshot: ReturnType<MemoryStore["snapshot"]>): void {
    const assign = (target: Map<unknown, unknown>, source: Map<unknown, unknown>) => {
      target.clear();
      for (const [key, value] of source) target.set(key, value);
    };
    assign(this.events, snapshot.events);
    assign(this.cursors, snapshot.cursors);
    assign(this.requests, snapshot.requests);
    assign(this.offers, snapshot.offers);
    assign(this.loans, snapshot.loans);
    assign(this.installments, snapshot.installments);
    assign(this.agents, snapshot.agents);
    assign(this.vaults, snapshot.vaults);
    assign(this.outbox, snapshot.outbox);
    this.outboxSequence = snapshot.outboxSequence;
    assign(this.hcsMessages, snapshot.hcsMessages);
    assign(this.hcsCursors, snapshot.hcsCursors);
    assign(this.audit, snapshot.audit);
  }
}

export function openMemoryStore(): MemoryStore {
  return new MemoryStore();
}