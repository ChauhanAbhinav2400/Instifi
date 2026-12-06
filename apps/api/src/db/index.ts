import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { AppError } from "../errors.ts";
import { logPoolError } from "../log.ts";
import { PostgresStore } from "./postgres.ts";
import { openMemoryStore, type Store } from "./store.ts";
import { schema } from "./schema.ts";

/**
 * Store factory.
 *
 * PostgreSQL is the only product persistence layer (`INV-E01`). When
 * `DATABASE_URL` is absent the factory returns a disabled store that fails closed
 * with `not_configured` — except under `NODE_ENV=test`, where the in-memory
 * fixture is allowed for projection-logic tests.
 */

export interface OpenStoreOptions {
  databaseUrl?: string | null;
  env?: NodeJS.ProcessEnv;
  applicationName?: string;
}

export function createDb(url: string, applicationName = "instifi-api", ownsPool = false) {
  const pool = new pg.Pool({
    connectionString: url,
    max: 10,
    application_name: applicationName,
    statement_timeout: 15_000,
    idle_in_transaction_session_timeout: 10_000,
  });
  // A dropped idle connection is an event, not a reason to crash the process.
  pool.on("error", logPoolError(applicationName));
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const store = new PostgresStore(pool, pool, ownsPool);
  return { pool, db, store };
}

export function openStore(options: OpenStoreOptions = {}): Store {
  const env = options.env ?? process.env;
  const url = (options.databaseUrl ?? env.DATABASE_URL ?? "").trim();
  if (url.length > 0) {
    return createDb(url, options.applicationName ?? "instifi-api", true).store;
  }
  if ((env.NODE_ENV ?? process.env.NODE_ENV) === "test") {
    return openMemoryStore();
  }
  return new DisabledStore();
}

/**
 * Fail-closed store. Every operation, including `transaction`, throws a typed
 * `not_configured` error so no product path can silently use a mock.
 */
export class DisabledStore implements Store {
  async findAgentRegistrationTx(): Promise<string | null> { return null; }
  readonly kind = "disabled" as const;
  readonly disabled = true;

  private fail(): never {
    throw new AppError(
      "not_configured",
      "PostgreSQL is not configured. Set DATABASE_URL to enable durable storage.",
    );
  }

  async execute(): Promise<never> {
    this.fail();
  }
  async query(): Promise<never> {
    this.fail();
  }
  async transaction(): Promise<never> {
    this.fail();
  }
  async close(): Promise<void> {}
  async health(): Promise<{ ok: boolean; detail: string | null }> {
    return { ok: false, detail: "DATABASE_URL is not set" };
  }

  async insertChainEvent(): Promise<never> { this.fail(); }
  async getCursor(): Promise<never> { this.fail(); }
  async seedCursor(): Promise<never> { this.fail(); }
  async advanceCursor(): Promise<never> { this.fail(); }
  async setCursorStatus(): Promise<never> { this.fail(); }
  async rewindCursor(): Promise<never> { this.fail(); }

  async upsertRequest(): Promise<never> { this.fail(); }
  async setRequestStatus(): Promise<never> { this.fail(); }
  async getRequest(): Promise<never> { this.fail(); }
  async upsertOffer(): Promise<never> { this.fail(); }
  async setOfferStatus(): Promise<never> { this.fail(); }
  async getOffer(): Promise<never> { this.fail(); }
  async upsertLoan(): Promise<never> { this.fail(); }
  async setLoanStatus(): Promise<never> { this.fail(); }
  async applyLoanPayment(): Promise<never> { this.fail(); }
  async liquidateLoan(): Promise<never> { this.fail(); }
  async getLoan(): Promise<never> { this.fail(); }
  async upsertInstallment(): Promise<never> { this.fail(); }
  async payInstallment(): Promise<never> { this.fail(); }
  async getInstallment(): Promise<never> { this.fail(); }
  async insertVaultSnapshot(): Promise<never> { this.fail(); }

  async upsertAgent(): Promise<never> { this.fail(); }
  async updateAgentStatus(): Promise<never> { this.fail(); }
  async rotateRuntime(): Promise<never> { this.fail(); }
  async updateAgentProfile(): Promise<never> { this.fail(); }
  async updateAgentHashes(): Promise<never> { this.fail(); }
  async getAgent(): Promise<never> { this.fail(); }

  async enqueueOutbox(): Promise<never> { this.fail(); }
  async leaseOutbox(): Promise<never> { this.fail(); }
  async persistOutboxTransactionId(): Promise<never> { this.fail(); }
  async markOutboxSubmitted(): Promise<never> { this.fail(); }
  async confirmOutbox(): Promise<never> { this.fail(); }
  async failOutbox(): Promise<never> { this.fail(); }
  async releaseOutboxWithoutTransaction(): Promise<never> { this.fail(); }
  async reconcileOutbox(): Promise<never> { this.fail(); }
  async requeueOutbox(): Promise<never> { this.fail(); }
  async getOutbox(): Promise<never> { this.fail(); }
  async listOutbox(): Promise<never> { this.fail(); }

  async seedHcsCursor(): Promise<never> { this.fail(); }
  async getHcsCursor(): Promise<never> { this.fail(); }
  async insertHcsMessage(): Promise<never> { this.fail(); }
  async advanceHcsCursor(): Promise<never> { this.fail(); }
  async setHcsCursorStatus(): Promise<never> { this.fail(); }
  async listHcsMessages(): Promise<never> { this.fail(); }

  async putAudit(): Promise<never> { this.fail(); }
  async countRows(): Promise<never> { this.fail(); }
  async truncateAll(): Promise<never> { this.fail(); }
}

export * from "./store.ts";
export * from "./postgres.ts";
export * from "./schema.ts";
export * from "./migrate.ts";
export * from "./projections.ts";
export * from "./outbox.ts";
export * from "./hcs-mirror.ts";