import type { QueryResult as PgQueryResult } from "pg";
import type {
  AgentRow,
  ChainEventRow,
  CursorRow,
  EnqueueOutboxInput,
  HcsCursorRow,
  HcsMessageRow,
  InstallmentRow,
  LoanRow,
  OfferRow,
  OutboxKind,
  OutboxRow,
  OutboxStatus,
  QueryResult,
  RequestRow,
  Store,
  VaultSnapshotRow,
} from "./store.ts";

/** Minimal query surface shared by `pg.Pool` and `pg.PoolClient`. */
export interface PgQueryable {
  query(text: string, values?: readonly unknown[]): Promise<PgQueryResult>;
}

export interface PgPoolLike extends PgQueryable {
  connect(): Promise<PgQueryable & { release(): void }>;
  end(): Promise<void>;
}

const str = (value: unknown): string => String(value ?? "");
const num = (value: unknown): number => Number(value ?? 0);
const nullableStr = (value: unknown): string | null =>
  value === null || value === undefined ? null : String(value);
const date = (value: unknown): Date =>
  value instanceof Date ? value : new Date(String(value ?? Date.now()));
const nullableDate = (value: unknown): Date | null =>
  value === null || value === undefined ? null : date(value);
const json = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

function cursorRow(row: Record<string, unknown>): CursorRow {
  return {
    chainId: num(row.chain_id),
    stream: str(row.stream),
    blockNumber: str(row.block_number),
    blockHash: nullableStr(row.block_hash),
    finalizedBlock: str(row.finalized_block),
    status: str(row.status) as CursorRow["status"],
    lastError: nullableStr(row.last_error),
  };
}

function requestRow(row: Record<string, unknown>): RequestRow {
  return {
    chainId: num(row.chain_id),
    requestId: str(row.request_id),
    borrower: str(row.borrower),
    principal: str(row.principal),
    months: num(row.months),
    maxAprBps: num(row.max_apr_bps),
    maxEmi: str(row.max_emi),
    maxCollateral: str(row.max_collateral),
    termsHash: str(row.terms_hash),
    status: str(row.status),
    expiresAt: num(row.expires_at),
    loanId: nullableStr(row.loan_id),
    createdTxHash: str(row.created_tx_hash),
    createdBlock: str(row.created_block),
    createdLogIndex: num(row.created_log_index),
    updatedBlock: str(row.updated_block),
  };
}

function offerRow(row: Record<string, unknown>): OfferRow {
  return {
    chainId: num(row.chain_id),
    offerId: str(row.offer_id),
    requestId: str(row.request_id),
    agentId: str(row.agent_id),
    vaultAddress: str(row.vault_address),
    principal: str(row.principal),
    aprBps: num(row.apr_bps),
    emi: str(row.emi),
    total: str(row.total),
    collateral: str(row.collateral),
    termsHash: str(row.terms_hash),
    status: str(row.status),
    expiresAt: num(row.expires_at),
    replacedByOfferId: nullableStr(row.replaced_by_offer_id),
    txHash: str(row.tx_hash),
    blockNumber: str(row.block_number),
    logIndex: num(row.log_index),
    updatedBlock: str(row.updated_block),
  };
}

function loanRow(row: Record<string, unknown>): LoanRow {
  return {
    chainId: num(row.chain_id),
    loanId: str(row.loan_id),
    requestId: str(row.request_id),
    offerId: str(row.offer_id),
    agentId: str(row.agent_id),
    borrower: str(row.borrower),
    vaultAddress: str(row.vault_address),
    principal: str(row.principal),
    aprBps: num(row.apr_bps),
    emi: str(row.emi),
    total: str(row.total),
    collateral: str(row.collateral),
    installmentCount: num(row.installment_count),
    principalPaid: str(row.principal_paid),
    interestPaid: str(row.interest_paid),
    paidTotal: str(row.paid_total),
    paidCount: num(row.paid_count),
    recovery: str(row.recovery),
    badDebt: str(row.bad_debt),
    status: str(row.status),
    startedAt: num(row.started_at),
    nextDueAt: num(row.next_due_at),
    defaultedAt: row.defaulted_at === null ? null : num(row.defaulted_at),
    liquidatedAt: row.liquidated_at === null ? null : num(row.liquidated_at),
    createdTxHash: str(row.created_tx_hash),
    createdBlock: str(row.created_block),
    updatedBlock: str(row.updated_block),
  };
}

function installmentRow(row: Record<string, unknown>): InstallmentRow {
  return {
    chainId: num(row.chain_id),
    loanId: str(row.loan_id),
    installmentIndex: num(row.installment_index),
    principalDue: str(row.principal_due),
    interestDue: str(row.interest_due),
    amountDue: str(row.amount_due),
    amountPaid: str(row.amount_paid),
    dueAt: num(row.due_at),
    paidAt: row.paid_at === null ? null : num(row.paid_at),
    txHash: nullableStr(row.tx_hash),
    updatedBlock: str(row.updated_block),
  };
}

function agentRow(row: Record<string, unknown>): AgentRow {
  return {
    chainId: num(row.chain_id),
    agentId: str(row.agent_id),
    operatorAddress: str(row.operator_address),
    runtimeAddress: str(row.runtime_address),
    vaultAddress: str(row.vault_address),
    previousRuntime: nullableStr(row.previous_runtime),
    metadataUri: str(row.metadata_uri),
    metadataHash: str(row.metadata_hash),
    policyHash: str(row.policy_hash),
    ensName: nullableStr(row.ens_name),
    identityId: nullableStr(row.identity_id),
    status: str(row.status),
    registeredTxHash: str(row.registered_tx_hash),
    registeredBlock: str(row.registered_block),
    updatedBlock: str(row.updated_block),
  };
}

function outboxRow(row: Record<string, unknown>): OutboxRow {
  return {
    id: num(row.id),
    chainId: num(row.chain_id),
    kind: str(row.kind) as OutboxKind,
    dedupeKey: str(row.dedupe_key),
    topicId: nullableStr(row.topic_id),
    payload: json(row.payload),
    status: str(row.status) as OutboxStatus,
    attempts: num(row.attempts),
    availableAt: date(row.available_at),
    leaseOwner: nullableStr(row.lease_owner),
    leaseExpiresAt: nullableDate(row.lease_expires_at),
    transactionId: nullableStr(row.transaction_id),
    submittedAt: nullableDate(row.submitted_at),
    confirmedAt: nullableDate(row.confirmed_at),
    lastError: nullableStr(row.last_error),
    createdAt: date(row.created_at),
    updatedAt: date(row.updated_at),
  };
}

function hcsCursorRow(row: Record<string, unknown>): HcsCursorRow {
  return {
    chainId: num(row.chain_id),
    topicId: str(row.topic_id),
    topicKind: str(row.topic_kind),
    sequenceNumber: str(row.sequence_number),
    consensusTimestamp: nullableStr(row.consensus_timestamp),
    status: str(row.status) as HcsCursorRow["status"],
    lastError: nullableStr(row.last_error),
  };
}

const TABLES = new Set([
  "schema_migrations",
  "agents",
  "requests",
  "offers",
  "loans",
  "installments",
  "chain_events",
  "indexer_cursors",
  "onboarding_records",
  "decisions",
  "hcs_messages",
  "hcs_mirror_cursors",
  "outbox",
  "vault_snapshots",
  "identity_snapshots",
  "economics_receipts",
  "faucet_claims",
  "audit_records",
]);

/**
 * PostgreSQL adapter. Reads and writes use prepared statements; no RPC or HCS
 * call ever happens inside `transaction` (plan `30-data.md` §7).
 */
export class PostgresStore implements Store {
  readonly kind = "postgres" as const;
  readonly disabled = false;

  constructor(
    private readonly executor: PgQueryable,
    private readonly pool: PgPoolLike | null = null,
    private readonly ownsPool = false,
  ) {}

  async execute(text: string, values: readonly unknown[] = []): Promise<QueryResult> {
    const result = await this.executor.query(text, [...values]);
    return {
      rowCount: result.rowCount ?? result.rows.length,
      rows: result.rows as Array<Record<string, unknown>>,
    };
  }

  async query<T extends Record<string, unknown>>(
    text: string,
    values: readonly unknown[] = [],
  ): Promise<T[]> {
    const result = await this.execute(text, values);
    return result.rows as T[];
  }

  async transaction<T>(fn: (tx: Store) => Promise<T>): Promise<T> {
    if (!this.pool) throw new Error("nested transactions are not supported");
    const client = await this.pool.connect();
    const tx = new PostgresStore(client);
    try {
      await client.query("BEGIN");
      const result = await fn(tx);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    // A store created by `openStore` owns its pool; a store created by
    // `createDb` leaves the pool to the caller.
    if (this.ownsPool && this.pool) await this.pool.end();
  }

  async health(): Promise<{ ok: boolean; detail: string | null }> {
    try {
      await this.executor.query("SELECT 1");
      return { ok: true, detail: null };
    } catch (error) {
      return { ok: false, detail: (error as Error).message };
    }
  }

  // ---------------------------------------------------------------- events

  async findAgentRegistrationTx(chainId: number, agentId: string): Promise<string | null> {
    const rows = await this.query<{ tx_hash: string }>(
      `SELECT tx_hash FROM chain_events
        WHERE chain_id = $1 AND event_name = 'AgentRegistered' AND payload->>'agentId' = $2
        ORDER BY block_number ASC
        LIMIT 1`,
      [chainId, agentId],
    );
    return rows[0]?.tx_hash ?? null;
  }

  async insertChainEvent(row: ChainEventRow): Promise<boolean> {
    // `ON CONFLICT DO NOTHING` returns no row for a duplicate, so `rowCount` is
    // the duplicate flag. (The plan's `RETURNING (xmax = 0)` only works with
    // `DO UPDATE`; the outcome is the same.)
    const result = await this.execute(
      `INSERT INTO chain_events
         (chain_id, tx_hash, log_index, block_number, block_hash, block_time,
          contract_address, event_name, topic0, payload)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)
       ON CONFLICT (chain_id, tx_hash, log_index) DO NOTHING`,
      [
        row.chainId,
        row.txHash,
        row.logIndex,
        row.blockNumber,
        row.blockHash,
        row.blockTime,
        row.contractAddress,
        row.eventName,
        row.topic0,
        JSON.stringify(row.payload),
      ],
    );
    return result.rowCount > 0;
  }

  async getCursor(chainId: number, stream: string): Promise<CursorRow | null> {
    const rows = await this.query(
      `SELECT chain_id, stream, block_number, block_hash, finalized_block, status, last_error
         FROM indexer_cursors WHERE chain_id = $1 AND stream = $2`,
      [chainId, stream],
    );
    return rows[0] ? cursorRow(rows[0]) : null;
  }

  async seedCursor(row: CursorRow): Promise<void> {
    await this.execute(
      `INSERT INTO indexer_cursors
         (chain_id, stream, block_number, block_hash, finalized_block, status)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (chain_id, stream) DO NOTHING`,
      [row.chainId, row.stream, row.blockNumber, row.blockHash, row.finalizedBlock, row.status],
    );
  }

  async advanceCursor(row: CursorRow): Promise<void> {
    await this.execute(
      `UPDATE indexer_cursors
          SET block_number = $3, block_hash = $4, finalized_block = $5,
              status = 'OK', last_error = NULL, updated_at = now()
        WHERE chain_id = $1 AND stream = $2`,
      [row.chainId, row.stream, row.blockNumber, row.blockHash, row.finalizedBlock],
    );
  }

  async setCursorStatus(
    chainId: number,
    stream: string,
    status: CursorRow["status"],
    lastError: string | null,
  ): Promise<void> {
    await this.execute(
      `UPDATE indexer_cursors SET status = $3, last_error = $4, updated_at = now()
        WHERE chain_id = $1 AND stream = $2`,
      [chainId, stream, status, lastError],
    );
  }

  async rewindCursor(
    chainId: number,
    blockNumber: string,
    blockHash: string | null,
    finalizedBlock: string,
  ): Promise<void> {
    await this.execute(
      `UPDATE indexer_cursors
          SET block_number = $2, block_hash = $3, finalized_block = $4,
              status = 'DEGRADED',
              last_error = 'reorg detected at block ' || $2,
              updated_at = now()
        WHERE chain_id = $1 AND stream = 'logs'`,
      [chainId, blockNumber, blockHash, finalizedBlock],
    );
  }

  // ----------------------------------------------------------- projections

  async upsertRequest(row: RequestRow): Promise<void> {
    await this.execute(
      `INSERT INTO requests
         (chain_id, request_id, borrower, principal, months, max_apr_bps, max_emi,
          max_collateral, terms_hash, status, expires_at, loan_id, created_tx_hash,
          created_block, created_log_index, updated_block)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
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
         loan_id = COALESCE(requests.loan_id, excluded.loan_id),
         updated_block = excluded.updated_block,
         updated_at = now()
       WHERE requests.updated_block < excluded.updated_block`,
      [
        row.chainId,
        row.requestId,
        row.borrower,
        row.principal,
        row.months,
        row.maxAprBps,
        row.maxEmi,
        row.maxCollateral,
        row.termsHash,
        row.status,
        row.expiresAt,
        row.loanId,
        row.createdTxHash,
        row.createdBlock,
        row.createdLogIndex,
        row.updatedBlock,
      ],
    );
  }

  async setRequestStatus(
    chainId: number,
    requestId: string,
    status: string,
    loanId: string | null,
    updatedBlock: string,
  ): Promise<void> {
    await this.execute(
      `UPDATE requests
          SET status = $3, loan_id = COALESCE($4, loan_id),
              updated_block = $5, updated_at = now()
        WHERE chain_id = $1 AND request_id = $2 AND updated_block <= $5`,
      [chainId, requestId, status, loanId, updatedBlock],
    );
  }

  async getRequest(chainId: number, requestId: string): Promise<RequestRow | null> {
    const rows = await this.query(
      `SELECT * FROM requests WHERE chain_id = $1 AND request_id = $2`,
      [chainId, requestId],
    );
    return rows[0] ? requestRow(rows[0]) : null;
  }

  async upsertOffer(row: OfferRow): Promise<void> {
    await this.execute(
      `INSERT INTO offers
         (chain_id, offer_id, request_id, agent_id, vault_address, principal, apr_bps,
          emi, total, collateral, terms_hash, status, expires_at, replaced_by_offer_id,
          tx_hash, block_number, log_index, updated_block)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
       ON CONFLICT (chain_id, offer_id) DO UPDATE SET
         status = excluded.status,
         updated_block = excluded.updated_block,
         updated_at = now()
       WHERE offers.updated_block < excluded.updated_block`,
      [
        row.chainId,
        row.offerId,
        row.requestId,
        row.agentId,
        row.vaultAddress,
        row.principal,
        row.aprBps,
        row.emi,
        row.total,
        row.collateral,
        row.termsHash,
        row.status,
        row.expiresAt,
        row.replacedByOfferId,
        row.txHash,
        row.blockNumber,
        row.logIndex,
        row.updatedBlock,
      ],
    );
  }

  async setOfferStatus(
    chainId: number,
    offerId: string,
    status: string,
    replacedByOfferId: string | null,
    updatedBlock: string,
  ): Promise<void> {
    await this.execute(
      `UPDATE offers
          SET status = $3,
              replaced_by_offer_id = COALESCE($4, replaced_by_offer_id),
              updated_block = $5, updated_at = now()
        WHERE chain_id = $1 AND offer_id = $2 AND updated_block <= $5`,
      [chainId, offerId, status, replacedByOfferId, updatedBlock],
    );
  }

  async getOffer(chainId: number, offerId: string): Promise<OfferRow | null> {
    const rows = await this.query(`SELECT * FROM offers WHERE chain_id = $1 AND offer_id = $2`, [
      chainId,
      offerId,
    ]);
    return rows[0] ? offerRow(rows[0]) : null;
  }

  async upsertLoan(row: LoanRow): Promise<void> {
    await this.execute(
      `INSERT INTO loans
         (chain_id, loan_id, request_id, offer_id, agent_id, borrower, vault_address,
          principal, apr_bps, emi, total, collateral, installment_count,
          principal_paid, interest_paid, paid_total, paid_count, recovery, bad_debt,
          status, started_at, next_due_at, defaulted_at, liquidated_at,
          created_tx_hash, created_block, updated_block)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,
               $20,$21,$22,$23,$24,$25,$26,$27)
       ON CONFLICT (chain_id, loan_id) DO UPDATE SET
         principal_paid = excluded.principal_paid,
         interest_paid = excluded.interest_paid,
         paid_total = excluded.paid_total,
         paid_count = excluded.paid_count,
         recovery = excluded.recovery,
         bad_debt = excluded.bad_debt,
         status = excluded.status,
         next_due_at = excluded.next_due_at,
         defaulted_at = excluded.defaulted_at,
         liquidated_at = excluded.liquidated_at,
         updated_block = excluded.updated_block,
         updated_at = now()
       WHERE loans.updated_block < excluded.updated_block`,
      [
        row.chainId,
        row.loanId,
        row.requestId,
        row.offerId,
        row.agentId,
        row.borrower,
        row.vaultAddress,
        row.principal,
        row.aprBps,
        row.emi,
        row.total,
        row.collateral,
        row.installmentCount,
        row.principalPaid,
        row.interestPaid,
        row.paidTotal,
        row.paidCount,
        row.recovery,
        row.badDebt,
        row.status,
        row.startedAt,
        row.nextDueAt,
        row.defaultedAt,
        row.liquidatedAt,
        row.createdTxHash,
        row.createdBlock,
        row.updatedBlock,
      ],
    );
    // A loan hydrated from chain state first carries the zero placeholder hash.
    // Fill in the real creation hash when its event is indexed, without letting
    // an older event overwrite the payment fields guarded above.
    await this.execute(
      `UPDATE loans SET created_tx_hash = $3, updated_at = now()
        WHERE chain_id = $1 AND loan_id = $2
          AND created_tx_hash = '0x0000000000000000000000000000000000000000000000000000000000000000'
          AND $3 <> '0x0000000000000000000000000000000000000000000000000000000000000000'`,
      [row.chainId, row.loanId, row.createdTxHash],
    );
  }

  async setLoanStatus(row: {
    chainId: number;
    loanId: string;
    status: string;
    defaultedAt: number | null;
    liquidatedAt: number | null;
    updatedBlock: string;
  }): Promise<void> {
    await this.execute(
      `UPDATE loans
          SET status = $3,
              defaulted_at = COALESCE($4, defaulted_at),
              liquidated_at = COALESCE($5, liquidated_at),
              updated_block = $6, updated_at = now()
        WHERE chain_id = $1 AND loan_id = $2 AND updated_block <= $6`,
      [row.chainId, row.loanId, row.status, row.defaultedAt, row.liquidatedAt, row.updatedBlock],
    );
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
    await this.execute(
      `UPDATE loans
          SET principal_paid = $3, interest_paid = $4, paid_total = $5, paid_count = $6,
              next_due_at = $7, updated_block = $8, updated_at = now()
        WHERE chain_id = $1 AND loan_id = $2 AND updated_block <= $8
          AND paid_count <= $6`,
      [
        row.chainId,
        row.loanId,
        row.principalPaid,
        row.interestPaid,
        row.paidTotal,
        row.paidCount,
        row.nextDueAt,
        row.updatedBlock,
      ],
    );
  }

  async liquidateLoan(row: {
    chainId: number;
    loanId: string;
    recovery: string;
    badDebt: string;
    liquidatedAt: number;
    updatedBlock: string;
  }): Promise<void> {
    await this.execute(
      `UPDATE loans
          SET recovery = $3, bad_debt = $4, liquidated_at = $5, status = 'LIQUIDATED',
              updated_block = $6, updated_at = now()
        WHERE chain_id = $1 AND loan_id = $2 AND updated_block <= $6
        RETURNING loan_id`,
      [row.chainId, row.loanId, row.recovery, row.badDebt, row.liquidatedAt, row.updatedBlock],
    );
  }

  async getLoan(chainId: number, loanId: string): Promise<LoanRow | null> {
    const rows = await this.query(`SELECT * FROM loans WHERE chain_id = $1 AND loan_id = $2`, [
      chainId,
      loanId,
    ]);
    return rows[0] ? loanRow(rows[0]) : null;
  }

  async upsertInstallment(row: InstallmentRow): Promise<void> {
    await this.execute(
      `INSERT INTO installments
         (chain_id, loan_id, installment_index, principal_due, interest_due, amount_due,
          amount_paid, due_at, paid_at, tx_hash, updated_block)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT (chain_id, loan_id, installment_index) DO UPDATE SET
         principal_due = excluded.principal_due,
         interest_due = excluded.interest_due,
         amount_due = excluded.amount_due,
         amount_paid = excluded.amount_paid,
         due_at = excluded.due_at,
         paid_at = excluded.paid_at,
         tx_hash = excluded.tx_hash,
         updated_block = excluded.updated_block
       WHERE installments.updated_block < excluded.updated_block
         AND installments.paid_at IS NULL`,
      [
        row.chainId,
        row.loanId,
        row.installmentIndex,
        row.principalDue,
        row.interestDue,
        row.amountDue,
        row.amountPaid,
        row.dueAt,
        row.paidAt,
        row.txHash,
        row.updatedBlock,
      ],
    );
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
    const result = await this.execute(
      `UPDATE installments
          SET amount_paid = $4, paid_at = $5, tx_hash = $6, updated_block = $7
        WHERE chain_id = $1 AND loan_id = $2 AND installment_index = $3 AND paid_at IS NULL
        RETURNING installment_index`,
      [
        row.chainId,
        row.loanId,
        row.installmentIndex,
        row.amountPaid,
        row.paidAt,
        row.txHash,
        row.updatedBlock,
      ],
    );
    if (result.rowCount === 0) {
      // Distinguish "already paid" (idempotent replay) from "schedule missing".
      const existing = await this.getInstallment(row.chainId, row.loanId, row.installmentIndex);
      if (!existing) {
        throw new Error(
          `installment ${row.installmentIndex} of loan ${row.loanId} is missing from the schedule`,
        );
      }
    }
  }

  async getInstallment(
    chainId: number,
    loanId: string,
    installmentIndex: number,
  ): Promise<InstallmentRow | null> {
    const rows = await this.query(
      `SELECT * FROM installments
        WHERE chain_id = $1 AND loan_id = $2 AND installment_index = $3`,
      [chainId, loanId, installmentIndex],
    );
    return rows[0] ? installmentRow(rows[0]) : null;
  }

  async insertVaultSnapshot(row: VaultSnapshotRow): Promise<boolean> {
    const result = await this.execute(
      `INSERT INTO vault_snapshots
         (chain_id, vault_address, block_number, log_index, agent_id, event_name,
          available_liquidity, total_reserved, total_disbursed, principal_repaid,
          interest_received, total_deposits, total_withdrawals)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
       ON CONFLICT (chain_id, vault_address, block_number, log_index) DO NOTHING`,
      [
        row.chainId,
        row.vaultAddress,
        row.blockNumber,
        row.logIndex,
        row.agentId,
        row.eventName,
        row.availableLiquidity,
        row.totalReserved,
        row.totalDisbursed,
        row.principalRepaid,
        row.interestReceived,
        row.totalDeposits,
        row.totalWithdrawals,
      ],
    );
    return result.rowCount > 0;
  }

  async upsertAgent(row: AgentRow): Promise<void> {
    await this.execute(
      `INSERT INTO agents
         (chain_id, agent_id, operator_address, runtime_address, vault_address,
          previous_runtime, metadata_uri, metadata_hash, policy_hash, ens_name,
          identity_id, status, registered_tx_hash, registered_block, updated_block)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
       ON CONFLICT (chain_id, agent_id) DO UPDATE SET
         operator_address = excluded.operator_address,
         runtime_address = excluded.runtime_address,
         vault_address = excluded.vault_address,
         previous_runtime = excluded.previous_runtime,
         metadata_uri = excluded.metadata_uri,
         metadata_hash = excluded.metadata_hash,
         policy_hash = excluded.policy_hash,
         ens_name = excluded.ens_name,
         identity_id = excluded.identity_id,
         status = excluded.status,
         updated_block = excluded.updated_block,
         updated_at = now()
       WHERE agents.updated_block < excluded.updated_block`,
      [
        row.chainId,
        row.agentId,
        row.operatorAddress,
        row.runtimeAddress,
        row.vaultAddress,
        row.previousRuntime,
        row.metadataUri,
        row.metadataHash,
        row.policyHash,
        row.ensName,
        row.identityId,
        row.status,
        row.registeredTxHash,
        row.registeredBlock,
        row.updatedBlock,
      ],
    );
  }

  async updateAgentStatus(
    chainId: number,
    agentId: string,
    status: string,
    updatedBlock: string,
  ): Promise<void> {
    await this.execute(
      `UPDATE agents SET status = $3, updated_block = $4, updated_at = now()
        WHERE chain_id = $1 AND agent_id = $2 AND updated_block <= $4`,
      [chainId, agentId, status, updatedBlock],
    );
  }

  async rotateRuntime(
    chainId: number,
    agentId: string,
    runtimeAddress: string,
    previousRuntime: string,
    updatedBlock: string,
  ): Promise<void> {
    await this.execute(
      `UPDATE agents
          SET runtime_address = $3, previous_runtime = $4,
              updated_block = $5, updated_at = now()
        WHERE chain_id = $1 AND agent_id = $2 AND updated_block <= $5`,
      [chainId, agentId, runtimeAddress, previousRuntime, updatedBlock],
    );
  }

  async updateAgentProfile(
    chainId: number,
    agentId: string,
    metadataUri: string,
    metadataHash: string,
    updatedBlock: string,
  ): Promise<void> {
    await this.execute(
      `UPDATE agents
          SET metadata_uri = $3, metadata_hash = $4,
              updated_block = $5, updated_at = now()
        WHERE chain_id = $1 AND agent_id = $2 AND updated_block <= $5`,
      [chainId, agentId, metadataUri, metadataHash, updatedBlock],
    );
  }

  async updateAgentHashes(row: {
    chainId: number;
    agentId: string | null;
    operatorAddress: string | null;
    metadataHash: string;
    policyHash: string;
    updatedBlock: string;
  }): Promise<number> {
    const result = await this.execute(
      `UPDATE agents
          SET metadata_hash = $4, policy_hash = $5,
              updated_block = $6, updated_at = now()
        WHERE chain_id = $1
          AND (($2::numeric IS NOT NULL AND agent_id = $2)
            OR ($3::text IS NOT NULL AND operator_address = $3))
          AND updated_block <= $6`,
      [
        row.chainId,
        row.agentId,
        row.operatorAddress,
        row.metadataHash,
        row.policyHash,
        row.updatedBlock,
      ],
    );
    return result.rowCount;
  }

  async getAgent(chainId: number, agentId: string): Promise<AgentRow | null> {
    const rows = await this.query(`SELECT * FROM agents WHERE chain_id = $1 AND agent_id = $2`, [
      chainId,
      agentId,
    ]);
    return rows[0] ? agentRow(rows[0]) : null;
  }

  // ---------------------------------------------------------------- outbox

  async enqueueOutbox(row: EnqueueOutboxInput): Promise<{ id: number; inserted: boolean }> {
    const inserted = await this.execute(
      `INSERT INTO outbox (chain_id, kind, dedupe_key, topic_id, payload)
       VALUES ($1,$2,$3,$4,$5::jsonb)
       ON CONFLICT (kind, dedupe_key) DO NOTHING
       RETURNING id`,
      [row.chainId, row.kind, row.dedupeKey, row.topicId, JSON.stringify(row.payload)],
    );
    if (inserted.rowCount > 0) {
      return { id: num(inserted.rows[0].id), inserted: true };
    }
    const existing = await this.query(`SELECT id FROM outbox WHERE kind = $1 AND dedupe_key = $2`, [
      row.kind,
      row.dedupeKey,
    ]);
    return { id: num(existing[0]?.id), inserted: false };
  }

  async leaseOutbox(input: {
    owner: string;
    limit: number;
    leaseSeconds: number;
  }): Promise<OutboxRow[]> {
    const rows = await this.query(
      `WITH candidates AS (
         SELECT id FROM outbox
          WHERE (status = 'PENDING' AND available_at <= now())
             OR (status = 'LEASED' AND lease_expires_at < now())
          ORDER BY available_at, id
          LIMIT $2
          FOR UPDATE SKIP LOCKED
       )
       UPDATE outbox o
          SET status = 'LEASED', lease_owner = $1,
              lease_expires_at = now() + make_interval(secs => $3),
              attempts = o.attempts + 1, updated_at = now()
         FROM candidates c
        WHERE o.id = c.id
        RETURNING o.*`,
      [input.owner, Math.max(1, input.limit), Math.max(1, input.leaseSeconds)],
    );
    return rows.map(outboxRow).sort((a, b) => a.id - b.id);
  }

  async persistOutboxTransactionId(input: {
    id: number;
    owner: string;
    transactionId: string;
  }): Promise<boolean> {
    const result = await this.execute(
      `UPDATE outbox
          SET transaction_id = $3, submitted_at = COALESCE(submitted_at, now()),
              updated_at = now()
        WHERE id = $1 AND status = 'LEASED' AND lease_owner = $2
        RETURNING id`,
      [input.id, input.owner, input.transactionId],
    );
    return result.rowCount > 0;
  }

  async markOutboxSubmitted(input: { id: number; owner: string }): Promise<boolean> {
    const result = await this.execute(
      `UPDATE outbox
          SET status = 'SUBMITTED', updated_at = now()
        WHERE id = $1 AND status = 'LEASED' AND lease_owner = $2
          AND transaction_id IS NOT NULL
        RETURNING id`,
      [input.id, input.owner],
    );
    return result.rowCount > 0;
  }

  async confirmOutbox(input: { id: number; owner: string }): Promise<boolean> {
    const result = await this.execute(
      `UPDATE outbox
          SET status = 'CONFIRMED', confirmed_at = now(),
              lease_owner = NULL, lease_expires_at = NULL, last_error = NULL,
              updated_at = now()
        WHERE id = $1 AND status IN ('LEASED','SUBMITTED') AND lease_owner = $2
          AND transaction_id IS NOT NULL
        RETURNING id`,
      [input.id, input.owner],
    );
    return result.rowCount > 0;
  }

  async failOutbox(input: {
    id: number;
    owner: string;
    error: string;
    maxAttempts: number;
  }): Promise<OutboxStatus> {
    const result = await this.execute(
      `UPDATE outbox
          SET status = CASE WHEN attempts >= $4 THEN 'DEAD' ELSE 'PENDING' END,
              lease_owner = NULL, lease_expires_at = NULL,
              -- A definite failure burns this transaction id; the next attempt
              -- generates a fresh one (only an UNKNOWN outcome reuses it).
              transaction_id = NULL, submitted_at = NULL,
              last_error = $3,
              available_at = now() + make_interval(secs => least(power(2, attempts) * 5, 600)),
              updated_at = now()
        WHERE id = $1 AND status IN ('LEASED','SUBMITTED') AND lease_owner = $2
        RETURNING status`,
      [input.id, input.owner, input.error, input.maxAttempts],
    );
    if (result.rowCount > 0) return str(result.rows[0].status) as OutboxStatus;
    const current = await this.getOutbox(input.id);
    return current?.status ?? "DEAD";
  }

  async releaseOutboxWithoutTransaction(input: { id: number; owner: string }): Promise<boolean> {
    const result = await this.execute(
      `UPDATE outbox
          SET status = 'PENDING', lease_owner = NULL, lease_expires_at = NULL, updated_at = now()
        WHERE id = $1 AND status IN ('LEASED','SUBMITTED') AND lease_owner = $2
          AND transaction_id IS NULL
        RETURNING id`,
      [input.id, input.owner],
    );
    return result.rowCount > 0;
  }

  async reconcileOutbox(limit: number): Promise<OutboxRow[]> {
    const rows = await this.query(
      `SELECT * FROM outbox
        WHERE status IN ('LEASED','SUBMITTED')
          AND (lease_expires_at < now() OR submitted_at < now() - interval '2 minutes')
        ORDER BY id
        LIMIT $1`,
      [Math.max(1, limit)],
    );
    return rows.map(outboxRow);
  }

  async requeueOutbox(input: { id: number; note: string }): Promise<boolean> {
    const result = await this.execute(
      `UPDATE outbox
          SET status = 'PENDING', available_at = now(),
              last_error = 'requeued: ' || $2, updated_at = now()
        WHERE id = $1 AND status = 'DEAD'
        RETURNING id`,
      [input.id, input.note],
    );
    return result.rowCount > 0;
  }

  async getOutbox(id: number): Promise<OutboxRow | null> {
    const rows = await this.query(`SELECT * FROM outbox WHERE id = $1`, [id]);
    return rows[0] ? outboxRow(rows[0]) : null;
  }

  async listOutbox(status?: OutboxStatus): Promise<OutboxRow[]> {
    const rows = status
      ? await this.query(`SELECT * FROM outbox WHERE status = $1 ORDER BY id`, [status])
      : await this.query(`SELECT * FROM outbox ORDER BY id`);
    return rows.map(outboxRow);
  }

  // ------------------------------------------------------------ HCS mirror

  async seedHcsCursor(row: HcsCursorRow): Promise<void> {
    await this.execute(
      `INSERT INTO hcs_mirror_cursors
         (chain_id, topic_id, topic_kind, sequence_number, status)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (chain_id, topic_id) DO NOTHING`,
      [row.chainId, row.topicId, row.topicKind, row.sequenceNumber, row.status],
    );
  }

  async getHcsCursor(chainId: number, topicId: string): Promise<HcsCursorRow | null> {
    const rows = await this.query(
      `SELECT * FROM hcs_mirror_cursors WHERE chain_id = $1 AND topic_id = $2`,
      [chainId, topicId],
    );
    return rows[0] ? hcsCursorRow(rows[0]) : null;
  }

  async insertHcsMessage(row: HcsMessageRow): Promise<boolean> {
    const result = await this.execute(
      `INSERT INTO hcs_messages
         (chain_id, topic_id, sequence_number, topic_kind, consensus_timestamp,
          message_type, message_hash, payer, payload, is_chunked)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10)
       ON CONFLICT DO NOTHING`,
      [
        row.chainId,
        row.topicId,
        row.sequenceNumber,
        row.topicKind,
        row.consensusTimestamp,
        row.messageType,
        row.messageHash,
        row.payer,
        JSON.stringify(row.payload),
        row.isChunked,
      ],
    );
    return result.rowCount > 0;
  }

  async advanceHcsCursor(input: {
    chainId: number;
    topicId: string;
    fromSequence: string;
    toSequence: string;
    consensusTimestamp: string;
  }): Promise<boolean> {
    const result = await this.execute(
      `UPDATE hcs_mirror_cursors
          SET sequence_number = $4, consensus_timestamp = $5,
              status = 'OK', last_error = NULL, updated_at = now()
        WHERE chain_id = $1 AND topic_id = $2 AND sequence_number = $3
        RETURNING topic_id`,
      [input.chainId, input.topicId, input.fromSequence, input.toSequence, input.consensusTimestamp],
    );
    return result.rowCount > 0;
  }

  async listHcsMessages(input: {
    chainId: number;
    topicKind?: string;
    afterSequence?: string;
    limit: number;
    newest?: boolean;
  }): Promise<HcsMessageRow[]> {
    const values: unknown[] = [input.chainId, input.afterSequence ?? "0", input.limit];
    const kind = input.topicKind ? " AND topic_kind = $4" : "";
    if (input.topicKind) values.push(input.topicKind);
    const rows = await this.query(
      `SELECT * FROM (
        SELECT * FROM hcs_messages
         WHERE chain_id = $1 AND sequence_number > $2${kind}
         ORDER BY sequence_number ${input.newest ? "DESC" : "ASC"}
         LIMIT $3
       ) AS page
       ORDER BY sequence_number ASC`,
      values,
    );
    return rows.map((row) => ({
      chainId: num(row.chain_id),
      topicId: str(row.topic_id),
      sequenceNumber: str(row.sequence_number),
      topicKind: str(row.topic_kind),
      consensusTimestamp: str(row.consensus_timestamp),
      messageType: nullableStr(row.message_type),
      messageHash: str(row.message_hash),
      payer: nullableStr(row.payer),
      payload:
        row.payload !== null && typeof row.payload === "object" && !Array.isArray(row.payload)
          ? (row.payload as Record<string, unknown>)
          : {},
      isChunked: Boolean(row.is_chunked),
    }));
  }

  async setHcsCursorStatus(input: {
    chainId: number;
    topicId: string;
    status: HcsCursorRow["status"];
    lastError: string | null;
  }): Promise<void> {
    await this.execute(
      `UPDATE hcs_mirror_cursors
          SET status = $3, last_error = $4, updated_at = now()
        WHERE chain_id = $1 AND topic_id = $2`,
      [input.chainId, input.topicId, input.status, input.lastError],
    );
  }

  // ------------------------------------------------------------ audit/tests

  async putAudit(
    namespace: string,
    kind: string,
    id: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    await this.execute(
      `INSERT INTO audit_records (namespace, kind, id, payload)
       VALUES ($1,$2,$3,$4::jsonb)
       ON CONFLICT (namespace, kind, id) DO UPDATE
         SET payload = excluded.payload, updated_at = now()`,
      [namespace, kind, id, JSON.stringify(payload)],
    );
  }

  async countRows(table: string): Promise<number> {
    if (!TABLES.has(table)) throw new Error(`unknown table ${table}`);
    const rows = await this.query(`SELECT count(*)::int AS count FROM ${table}`);
    return num(rows[0]?.count);
  }

  async truncateAll(): Promise<void> {
    await this.execute(
      `TRUNCATE installments, loans, offers, requests, vault_snapshots, chain_events,
                indexer_cursors, hcs_messages, hcs_mirror_cursors, outbox, decisions,
                onboarding_records, identity_snapshots, economics_receipts,
                faucet_claims, audit_records, agents
       RESTART IDENTITY CASCADE`,
    );
  }
}