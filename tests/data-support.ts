import pg from "pg";
import { after } from "node:test";
import {
  applyMigrations,
  assertSafeTestDatabaseUrl,
  type DecodedEvent,
  type ProjectedEventName,
  type SqlClient,
  type Store,
  createDb,
  openMemoryStore,
} from "../apps/api/src/db/index.ts";

/**
 * Shared fixtures for `tests/data-*.test.ts`.
 *
 * `DATABASE_URL` is optional: without it the suites run against the in-memory
 * store so projection logic stays testable. With it, the same cases also run on
 * PostgreSQL and exercise the real constraints.
 */

export const DATABASE_URL = process.env.DATABASE_URL?.trim() ? process.env.DATABASE_URL.trim() : null;

if (DATABASE_URL) assertSafeTestDatabaseUrl(DATABASE_URL);

export const CHAIN_ID = 296;

let eventCounter = 0;

const HEX = (byte: string) => `0x${byte.repeat(32)}`;
const ADDRESS = (byte: string) => `0x${byte.repeat(20)}`;

export const ADDRESSES = {
  borrower: ADDRESS("b1"),
  operator: ADDRESS("c1"),
  runtime: ADDRESS("d1"),
  vault: ADDRESS("e1"),
  otherAgent: ADDRESS("f1"),
} as const;

export interface EventOverrides {
  txHash?: string;
  logIndex?: number;
  blockNumber?: string;
  blockTime?: number;
  blockHash?: string;
  contractAddress?: string;
  chainId?: number;
}

export function makeEvent(
  eventName: ProjectedEventName,
  payload: Record<string, unknown>,
  overrides: EventOverrides = {},
): DecodedEvent {
  eventCounter += 1;
  const blockNumber = overrides.blockNumber ?? "100";
  return {
    chainId: overrides.chainId ?? CHAIN_ID,
    txHash: overrides.txHash ?? `0x${eventCounter.toString(16).padStart(64, "0")}`,
    logIndex: overrides.logIndex ?? eventCounter,
    blockNumber,
    blockHash: overrides.blockHash ?? `0x${(eventCounter + 500).toString(16).padStart(64, "0")}`,
    blockTime: overrides.blockTime ?? 1_700_000_000 + Number(blockNumber),
    contractAddress: overrides.contractAddress ?? ADDRESSES.vault,
    eventName,
    topic0: HEX("a1"),
    payload,
  };
}

// Mirrors the AgentRegistered log payload. The URI and the pinned hashes are
// off-chain or come from HashesSet, so the event only carries the URI hash.
export const AGENT = {
  agentId: "1",
  operator: ADDRESSES.operator,
  runtime: ADDRESSES.runtime,
  vault: ADDRESSES.vault,
  metadataURIHash: HEX("11"),
} as const;

export const REQUEST = {
  requestId: "10",
  borrower: ADDRESSES.borrower,
  principal: "1000000000",
  months: 3,
  maxAprBps: 1200,
  maxEmi: "343333334",
  maxCollateral: "5000000000000000000",
  termsHash: HEX("33"),
  expiresAt: 1_800_000_000,
} as const;

export const OFFER_TERMS = {
  requestId: REQUEST.requestId,
  agentId: AGENT.agentId,
  vaultAddress: AGENT.vault,
  principal: REQUEST.principal,
  aprBps: 950,
  emi: "343333334",
  total: "1030000000",
  collateral: "4000000000000000000",
  termsHash: HEX("44"),
  expiresAt: 1_790_000_000,
} as const;

export const SCHEDULE = [
  { index: 1, principalDue: "333000000", interestDue: "10000000", dueAt: 1_700_100_000 },
  { index: 2, principalDue: "333000000", interestDue: "10000000", dueAt: 1_700_200_000 },
  { index: 3, principalDue: "334000000", interestDue: "10000000", dueAt: 1_700_300_000 },
] as const;

export const LOAN = {
  loanId: "500",
  requestId: REQUEST.requestId,
  offerId: "21",
  agentId: AGENT.agentId,
  borrower: REQUEST.borrower,
  vaultAddress: AGENT.vault,
  principal: REQUEST.principal,
  aprBps: 950,
  emi: "343333334",
  total: "1030000000",
  collateral: OFFER_TERMS.collateral,
  startedAt: 1_700_000_100,
  nextDueAt: 1_700_100_000,
  schedule: SCHEDULE.map((entry) => ({ ...entry })),
} as const;

/**
 * A batch that exercises every entity: agent, request, submit/replace/accept,
 * a loan with a 3-row schedule, three payments and a terminal REPAID status.
 * `sum(schedule) == total`, `sum(principal) == principal` (`INV-F01`, `INV-F02`).
 */
export function fixtureEvents(): DecodedEvent[] {
  return [
    makeEvent("AgentRegistered", { ...AGENT }, { blockNumber: "100", logIndex: 0 }),
    makeEvent("RequestCreated", { ...REQUEST }, { blockNumber: "100", logIndex: 1 }),
    makeEvent(
      "OfferSubmitted",
      { offerId: "20", ...OFFER_TERMS },
      { blockNumber: "101", logIndex: 0 },
    ),
    makeEvent(
      "OfferReplaced",
      { previousOfferId: "20", offerId: "21", ...OFFER_TERMS },
      { blockNumber: "102", logIndex: 0 },
    ),
    makeEvent("OfferAccepted", { offerId: "21" }, { blockNumber: "103", logIndex: 0 }),
    makeEvent(
      "RequestStatusChanged",
      { requestId: REQUEST.requestId, status: "ACCEPTED", loanId: LOAN.loanId },
      { blockNumber: "103", logIndex: 1 },
    ),
    makeEvent("LoanCreated", { ...LOAN }, { blockNumber: "104", logIndex: 0 }),
    makeEvent(
      "InstallmentPaid",
      {
        loanId: LOAN.loanId,
        installmentIndex: 1,
        amountPaid: "343000000",
        principalPaid: "333000000",
        interestPaid: "10000000",
        paidTotal: "343000000",
        paidCount: 1,
        paidAt: 1_700_100_500,
        nextDueAt: 1_700_200_000,
      },
      { blockNumber: "105", logIndex: 0 },
    ),
    makeEvent(
      "InstallmentPaid",
      {
        loanId: LOAN.loanId,
        installmentIndex: 2,
        amountPaid: "343000000",
        principalPaid: "666000000",
        interestPaid: "20000000",
        paidTotal: "686000000",
        paidCount: 2,
        paidAt: 1_700_200_500,
        nextDueAt: 1_700_300_000,
      },
      { blockNumber: "106", logIndex: 0 },
    ),
    makeEvent(
      "InstallmentPaid",
      {
        loanId: LOAN.loanId,
        installmentIndex: 3,
        amountPaid: "344000000",
        principalPaid: "1000000000",
        interestPaid: "30000000",
        paidTotal: "1030000000",
        paidCount: 3,
        paidAt: 1_700_300_500,
        nextDueAt: 1_700_300_000,
      },
      { blockNumber: "107", logIndex: 0 },
    ),
    makeEvent(
      "LoanStatusChanged",
      { loanId: LOAN.loanId, status: "REPAID", defaultedAt: null, liquidatedAt: null },
      { blockNumber: "108", logIndex: 0 },
    ),
  ];
}

export interface TestStore {
  store: Store;
  label: string;
  cleanup(): Promise<void>;
}

/**
 * One migrated database per test file (plan `30-data.md` §9). Node's test runner
 * executes files in parallel, so sharing one database would let `TRUNCATE` in one
 * file race another. The database is created on first use and dropped by the
 * file-level `after` hook below.
 */
let fileDatabaseUrl: string | null = null;
let fileDatabaseName: string | null = null;
let fileAdmin: pg.Client | null = null;

async function ensureFileDatabase(): Promise<string> {
  if (fileDatabaseUrl) return fileDatabaseUrl;
  if (!DATABASE_URL) throw new Error("DATABASE_URL is required for the postgres backend");
  const name = `instifi_t_${process.pid}_${Date.now()}_${Math.floor(Math.random() * 1e6)}_test`;
  const admin = new pg.Client({ connectionString: DATABASE_URL });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  const url = new URL(DATABASE_URL);
  url.pathname = `/${name}`;
  const target = url.toString();
  const client = new pg.Client({ connectionString: target });
  await client.connect();
  try {
    await applyMigrations(client as unknown as SqlClient);
  } finally {
    await client.end();
  }
  fileDatabaseUrl = target;
  fileDatabaseName = name;
  fileAdmin = admin;
  return target;
}

after(async () => {
  if (fileAdmin && fileDatabaseName) {
    await fileAdmin
      .query(`DROP DATABASE IF EXISTS ${fileDatabaseName} WITH (FORCE)`)
      .catch(() => undefined);
  }
  await fileAdmin?.end().catch(() => undefined);
  fileAdmin = null;
  fileDatabaseName = null;
  fileDatabaseUrl = null;
});

export async function createTestStore(label: "memory" | "postgres"): Promise<TestStore> {
  if (label === "memory") {
    const store = openMemoryStore();
    await store.truncateAll();
    return {
      store,
      label: "memory",
      cleanup: async () => {
        await store.truncateAll();
      },
    };
  }
  const url = await ensureFileDatabase();
  const { pool, store } = createDb(url, "instifi-test");
  await store.truncateAll();
  return {
    store,
    label: "postgres",
    cleanup: async () => {
      await store.truncateAll();
      await pool.end();
    },
  };
}

export function backends(): Array<"memory" | "postgres"> {
  return DATABASE_URL ? ["memory", "postgres"] : ["memory"];
}

export async function qualifiedTableCounts(store: Store) {
  return {
    events: await store.countRows("chain_events"),
    requests: await store.countRows("requests"),
    offers: await store.countRows("offers"),
    loans: await store.countRows("loans"),
    installments: await store.countRows("installments"),
    agents: await store.countRows("agents"),
    outbox: await store.countRows("outbox"),
  };
}

/** Admin connection used by the migration round-trip test. */
export async function withTempDatabase<T>(
  fn: (url: string) => Promise<T>,
): Promise<T> {
  if (!DATABASE_URL) throw new Error("DATABASE_URL is required");
  assertSafeTestDatabaseUrl(DATABASE_URL);
  const admin = new pg.Client({ connectionString: DATABASE_URL });
  const name = `instifi_migrate_${Date.now()}_${Math.floor(Math.random() * 1e6)}_test`;
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    const target = new URL(DATABASE_URL);
    target.pathname = `/${name}`;
    return await fn(target.toString());
  } finally {
    await admin
      .query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)
      .catch(() => undefined);
    await admin.end().catch(() => undefined);
  }
}