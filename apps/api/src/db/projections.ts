import { z } from "zod";
import type { Hex } from "viem";
import type {
  AgentRow,
  ChainEventRow,
  InstallmentRow,
  LoanRow,
  OfferRow,
  RequestRow,
  Store,
} from "./store.ts";

/**
 * Event projection (plan `30b-data-indexer-outbox.md` §4).
 *
 * Every handler is a pure function of the decoded event: it reads no chain and
 * no projection row, and it writes absolute values with a monotonic block guard.
 * A replay therefore produces the same rows (`INV-D01`). The batch transaction
 * in `projectBatch` is the only caller that enqueues HCS messages and advances
 * the cursor (`INV-D02`).
 */

const ATOMIC = /^(0|[1-9][0-9]{0,77})$/;
const ADDRESS = /^0x[0-9a-f]{40}$/;
const HASH = /^0x[0-9a-f]{64}$/;
const DECIMAL = /^[0-9]+$/;

const atomicValue = z
  .union([z.string(), z.number(), z.bigint()])
  .transform((value) => String(value))
  .pipe(z.string().regex(ATOMIC, "expected base-unit integer string"));

const chainSeconds = z
  .union([z.number(), z.string()])
  .transform((value) => Number(value))
  .pipe(z.number().int().positive());

const blockNumber = z
  .union([z.number(), z.string(), z.bigint()])
  .transform((value) => String(value))
  .pipe(z.string().regex(DECIMAL, "expected non-negative block number"));

const address = z.string().regex(ADDRESS, "expected lowercase 0x address");
const hash = z.string().regex(HASH, "expected lowercase 0x hash");

const requestStatus = z.enum(["OPEN", "ACCEPTED", "CANCELLED", "EXPIRED"]);
const offerStatus = z.enum([
  "RESERVED",
  "ACCEPTED",
  "CANCELLED",
  "REJECTED",
  "EXPIRED",
  "RELEASED",
  "REPLACED",
]);
const loanStatus = z.enum(["ACTIVE", "REPAID", "DEFAULTED", "LIQUIDATED"]);
const agentStatus = z.enum(["PENDING", "ACTIVE", "PAUSED", "RETIRED"]);

/** The registry emits the enum as uint8; the projections store names. */
const AGENT_STATUS_BY_INDEX: Record<number, "PENDING" | "ACTIVE" | "PAUSED" | "RETIRED"> = {
  0: "PENDING",
  1: "ACTIVE",
  2: "PAUSED",
  3: "RETIRED",
};

const agentStatusFromChain = z
  .union([agentStatus, z.number().int().min(0).max(3), z.string().regex(/^[0-3]$/).transform(Number)])
  .transform((value) => (typeof value === "string" && !/^[0-3]$/.test(value) ? value : AGENT_STATUS_BY_INDEX[Number(value)]!));

const requestCreated = z
  .object({
    requestId: atomicValue,
    borrower: address,
    principal: atomicValue,
    months: z.number().int().min(1).max(120),
    maxAprBps: z.number().int().min(0).max(100_000),
    maxEmi: atomicValue,
    maxCollateral: atomicValue,
    termsHash: hash,
    expiresAt: chainSeconds,
  })
  .strict();

const offerTerms = {
  requestId: atomicValue,
  agentId: atomicValue,
  vaultAddress: address,
  principal: atomicValue,
  aprBps: z.number().int().min(0).max(100_000),
  emi: atomicValue,
  total: atomicValue,
  collateral: atomicValue,
  termsHash: hash,
  expiresAt: chainSeconds,
} as const;

const offerSubmitted = z
  .object({ offerId: atomicValue, ...offerTerms })
  .strict();

const offerStatusChanged = z
  .object({
    offerId: atomicValue,
    status: offerStatus,
    replacedByOfferId: atomicValue.optional(),
  })
  .strict();

const offerReplaced = z
  .object({ previousOfferId: atomicValue, offerId: atomicValue, ...offerTerms })
  .strict();

// Mirrors the OfferAccepted log, which also carries the request, the new loan
// and the borrower. Strict mode rejected those until the indexer started
// projecting real logs.
const offerAccepted = z
  .object({
    offerId: atomicValue,
    requestId: atomicValue.optional(),
    loanId: atomicValue.optional(),
    borrower: address.optional(),
  })
  .strict();

const requestStatusChanged = z
  .object({
    requestId: atomicValue,
    status: requestStatus,
    loanId: atomicValue.nullish(),
  })
  .strict();

const scheduleEntry = z
  .object({
    index: z.number().int().min(1).max(120),
    principalDue: atomicValue,
    interestDue: atomicValue,
    dueAt: chainSeconds,
  })
  .strict();

const loanCreated = z
  .object({
    loanId: atomicValue,
    requestId: atomicValue,
    offerId: atomicValue,
    agentId: atomicValue,
    borrower: address,
    vaultAddress: address,
    principal: atomicValue,
    aprBps: z.number().int().min(0).max(100_000),
    emi: atomicValue,
    total: atomicValue,
    collateral: atomicValue,
    startedAt: chainSeconds,
    nextDueAt: chainSeconds,
    schedule: z.array(scheduleEntry).min(1).max(120),
  })
  .strict();

const installmentPaid = z
  .object({
    loanId: atomicValue,
    installmentIndex: z.number().int().min(1).max(120),
    amountPaid: atomicValue,
    principalPaid: atomicValue,
    interestPaid: atomicValue,
    paidTotal: atomicValue,
    paidCount: z.number().int().min(0).max(120),
    paidAt: chainSeconds,
    nextDueAt: chainSeconds,
    status: loanStatus.optional(),
  })
  .strict();

const loanStatusChanged = z
  .object({
    loanId: atomicValue,
    status: loanStatus,
    defaultedAt: chainSeconds.nullish(),
    liquidatedAt: chainSeconds.nullish(),
  })
  .strict();

const loanLiquidated = z
  .object({
    loanId: atomicValue,
    recovery: atomicValue,
    badDebt: atomicValue,
    liquidatedAt: chainSeconds,
  })
  .strict();

// Mirrors the AgentRegistered log in the registry ABI. The event carries the
// metadata URI hash, not the URI or the profile/policy hashes; those arrive with
// HashesSet and are filled by that projection.
const agentRegistered = z
  .object({
    agentId: atomicValue,
    operator: address,
    runtime: address,
    vault: address,
    metadataURIHash: hash,
    status: agentStatus.optional(),
  })
  .strict();

const agentStatusChanged = z
  .object({ agentId: atomicValue, status: agentStatusFromChain })
  .strict();

const runtimeRotated = z
  .object({
    agentId: atomicValue,
    newRuntime: address,
    previousRuntime: address,
  })
  .strict();

const agentProfileUpdated = z
  .object({
    agentId: atomicValue,
    metadataUri: z.string().min(1).max(2048),
    metadataHash: hash,
  })
  .strict();

const hashesSet = z
  .object({
    agentId: atomicValue.nullish(),
    operatorAddress: address.nullish(),
    metadataHash: hash,
    policyHash: hash,
    updatedAt: chainSeconds.optional(),
  })
  .strict()
  .refine((value) => Boolean(value.agentId) || Boolean(value.operatorAddress), {
    message: "HashesSet needs agentId or operatorAddress",
  });

const EVENT_SCHEMAS = {
  RequestCreated: requestCreated,
  OfferSubmitted: offerSubmitted,
  OfferStatusChanged: offerStatusChanged,
  OfferReplaced: offerReplaced,
  OfferAccepted: offerAccepted,
  RequestStatusChanged: requestStatusChanged,
  LoanCreated: loanCreated,
  InstallmentPaid: installmentPaid,
  LoanStatusChanged: loanStatusChanged,
  LoanLiquidated: loanLiquidated,
  AgentRegistered: agentRegistered,
  AgentStatusChanged: agentStatusChanged,
  RuntimeRotated: runtimeRotated,
  AgentProfileUpdated: agentProfileUpdated,
  HashesSet: hashesSet,
} as const;

export type ProjectedEventName = keyof typeof EVENT_SCHEMAS;

export const PROJECTED_EVENT_NAMES = Object.keys(EVENT_SCHEMAS) as ProjectedEventName[];

export interface DecodedEvent {
  chainId: number;
  txHash: string;
  logIndex: number;
  blockNumber: string;
  blockHash: string;
  blockTime: number;
  contractAddress: string;
  eventName: ProjectedEventName;
  topic0: string;
  payload: Record<string, unknown>;
}

export class ProjectionError extends Error {
  constructor(
    readonly eventName: string,
    message: string,
    readonly cause?: unknown,
  ) {
    super(`[${eventName}] ${message}`);
    this.name = "ProjectionError";
  }
}

const atomicAdd = (left: string, right: string): string =>
  (BigInt(left) + BigInt(right)).toString();

const zeroHash = `0x${"0".repeat(64)}` as Hex;

const parse = <T>(name: string, schema: z.ZodType<T>, payload: unknown): T => {
  const result = schema.safeParse(payload);
  if (!result.success) {
    throw new ProjectionError(name, `payload failed validation: ${result.error.message}`);
  }
  return result.data;
};

export function toChainEventRow(event: DecodedEvent): ChainEventRow {
  return {
    chainId: event.chainId,
    txHash: event.txHash,
    logIndex: event.logIndex,
    blockNumber: event.blockNumber,
    blockHash: event.blockHash,
    blockTime: event.blockTime,
    contractAddress: event.contractAddress,
    eventName: event.eventName,
    topic0: event.topic0,
    payload: event.payload,
  };
}

export function compareEvents(left: DecodedEvent, right: DecodedEvent): number {
  const byBlock = BigInt(left.blockNumber) - BigInt(right.blockNumber);
  if (byBlock !== 0n) return byBlock > 0n ? 1 : -1;
  return left.logIndex - right.logIndex;
}

/**
 * Project one decoded event. Idempotent: a replay rewrites the same absolute
 * values and the block guards in the store ignore a stale block.
 */
export async function projectEvent(store: Store, event: DecodedEvent): Promise<void> {
  const block = event.blockNumber;
  switch (event.eventName) {
    case "RequestCreated": {
      const payload = parse("RequestCreated", requestCreated, event.payload);
      const row: RequestRow = {
        chainId: event.chainId,
        requestId: payload.requestId,
        borrower: payload.borrower,
        principal: payload.principal,
        months: payload.months,
        maxAprBps: payload.maxAprBps,
        maxEmi: payload.maxEmi,
        maxCollateral: payload.maxCollateral,
        termsHash: payload.termsHash,
        status: "OPEN",
        expiresAt: payload.expiresAt,
        loanId: null,
        createdTxHash: event.txHash,
        createdBlock: block,
        createdLogIndex: event.logIndex,
        updatedBlock: block,
      };
      await store.upsertRequest(row);
      return;
    }
    case "RequestStatusChanged": {
      const payload = parse("RequestStatusChanged", requestStatusChanged, event.payload);
      await store.setRequestStatus(
        event.chainId,
        payload.requestId,
        payload.status,
        payload.loanId ?? null,
        block,
      );
      return;
    }
    case "OfferSubmitted": {
      const payload = parse("OfferSubmitted", offerSubmitted, event.payload);
      const row: OfferRow = {
        chainId: event.chainId,
        offerId: payload.offerId,
        requestId: payload.requestId,
        agentId: payload.agentId,
        vaultAddress: payload.vaultAddress,
        principal: payload.principal,
        aprBps: payload.aprBps,
        emi: payload.emi,
        total: payload.total,
        collateral: payload.collateral,
        termsHash: payload.termsHash,
        status: "RESERVED",
        expiresAt: payload.expiresAt,
        replacedByOfferId: null,
        txHash: event.txHash,
        blockNumber: block,
        logIndex: event.logIndex,
        updatedBlock: block,
      };
      await store.upsertOffer(row);
      return;
    }
    case "OfferStatusChanged": {
      const payload = parse("OfferStatusChanged", offerStatusChanged, event.payload);
      await store.setOfferStatus(
        event.chainId,
        payload.offerId,
        payload.status,
        payload.replacedByOfferId ?? null,
        block,
      );
      return;
    }
    case "OfferReplaced": {
      const payload = parse("OfferReplaced", offerReplaced, event.payload);
      // Order matters: the partial unique index rejects the new active offer
      // until the previous one is REPLACED (`INV-F05`).
      await store.setOfferStatus(
        event.chainId,
        payload.previousOfferId,
        "REPLACED",
        payload.offerId,
        block,
      );
      const row: OfferRow = {
        chainId: event.chainId,
        offerId: payload.offerId,
        requestId: payload.requestId,
        agentId: payload.agentId,
        vaultAddress: payload.vaultAddress,
        principal: payload.principal,
        aprBps: payload.aprBps,
        emi: payload.emi,
        total: payload.total,
        collateral: payload.collateral,
        termsHash: payload.termsHash,
        status: "RESERVED",
        expiresAt: payload.expiresAt,
        replacedByOfferId: null,
        txHash: event.txHash,
        blockNumber: block,
        logIndex: event.logIndex,
        updatedBlock: block,
      };
      await store.upsertOffer(row);
      return;
    }
    case "OfferAccepted": {
      const payload = parse("OfferAccepted", offerAccepted, event.payload);
      await store.setOfferStatus(event.chainId, payload.offerId, "ACCEPTED", null, block);
      return;
    }
    case "LoanCreated": {
      const payload = parse("LoanCreated", loanCreated, event.payload);
      const scheduleTotal = payload.schedule.reduce(
        (sum, entry) => atomicAdd(sum, atomicAdd(entry.principalDue, entry.interestDue)),
        "0",
      );
      if (scheduleTotal !== payload.total) {
        // INV-F02: a schedule whose rows do not sum to `total` is not projectable.
        throw new ProjectionError(
          "LoanCreated",
          `schedule sums to ${scheduleTotal} but loan total is ${payload.total}`,
        );
      }
      const rows: InstallmentRow[] = payload.schedule
        .map((entry) => ({
          chainId: event.chainId,
          loanId: payload.loanId,
          installmentIndex: entry.index,
          principalDue: entry.principalDue,
          interestDue: entry.interestDue,
          amountDue: atomicAdd(entry.principalDue, entry.interestDue),
          amountPaid: "0",
          dueAt: entry.dueAt,
          paidAt: null,
          txHash: null,
          updatedBlock: block,
        }))
        .sort((left, right) => left.installmentIndex - right.installmentIndex);
      for (let expected = 1; expected <= rows.length; expected += 1) {
        if (rows[expected - 1]?.installmentIndex !== expected) {
          throw new ProjectionError(
            "LoanCreated",
            `schedule indices must be contiguous starting at 1 (missing ${expected})`,
          );
        }
      }
      const row: LoanRow = {
        chainId: event.chainId,
        loanId: payload.loanId,
        requestId: payload.requestId,
        offerId: payload.offerId,
        agentId: payload.agentId,
        borrower: payload.borrower,
        vaultAddress: payload.vaultAddress,
        principal: payload.principal,
        aprBps: payload.aprBps,
        emi: payload.emi,
        total: payload.total,
        collateral: payload.collateral,
        installmentCount: rows.length,
        principalPaid: "0",
        interestPaid: "0",
        paidTotal: "0",
        paidCount: 0,
        recovery: "0",
        badDebt: "0",
        status: "ACTIVE",
        startedAt: payload.startedAt,
        nextDueAt: payload.nextDueAt,
        defaultedAt: null,
        liquidatedAt: null,
        createdTxHash: event.txHash,
        createdBlock: block,
        updatedBlock: block,
      };
      await store.upsertLoan(row);
      for (const installment of rows) await store.upsertInstallment(installment);
      await store.setRequestStatus(event.chainId, payload.requestId, "ACCEPTED", payload.loanId, block);
      return;
    }
    case "InstallmentPaid": {
      const payload = parse("InstallmentPaid", installmentPaid, event.payload);
      await store.payInstallment({
        chainId: event.chainId,
        loanId: payload.loanId,
        installmentIndex: payload.installmentIndex,
        amountPaid: payload.amountPaid,
        paidAt: payload.paidAt,
        txHash: event.txHash,
        updatedBlock: block,
      });
      await store.applyLoanPayment({
        chainId: event.chainId,
        loanId: payload.loanId,
        principalPaid: payload.principalPaid,
        interestPaid: payload.interestPaid,
        paidTotal: payload.paidTotal,
        paidCount: payload.paidCount,
        nextDueAt: payload.nextDueAt,
        updatedBlock: block,
      });
      return;
    }
    case "LoanStatusChanged": {
      const payload = parse("LoanStatusChanged", loanStatusChanged, event.payload);
      await store.setLoanStatus({
        chainId: event.chainId,
        loanId: payload.loanId,
        status: payload.status,
        defaultedAt: payload.defaultedAt ?? null,
        liquidatedAt: payload.liquidatedAt ?? null,
        updatedBlock: block,
      });
      return;
    }
    case "LoanLiquidated": {
      const payload = parse("LoanLiquidated", loanLiquidated, event.payload);
      await store.liquidateLoan({
        chainId: event.chainId,
        loanId: payload.loanId,
        recovery: payload.recovery,
        badDebt: payload.badDebt,
        liquidatedAt: payload.liquidatedAt,
        updatedBlock: block,
      });
      return;
    }
    case "AgentRegistered": {
      const payload = parse("AgentRegistered", agentRegistered, event.payload);
      const row: AgentRow = {
        chainId: event.chainId,
        agentId: payload.agentId,
        operatorAddress: payload.operator,
        runtimeAddress: payload.runtime,
        vaultAddress: payload.vault,
        previousRuntime: null,
        // The URI itself is off-chain; the store requires a non-empty placeholder
        // until hydrateAgent joins the real one from the onboarding record.
        metadataUri: "https://instifi.local/agent",
        // Real hashes come from HashesSet; the event only commits to the URI.
        metadataHash: zeroHash,
        policyHash: zeroHash,
        ensName: null,
        identityId: null,
        status: payload.status ?? "ACTIVE",
        registeredTxHash: event.txHash,
        registeredBlock: block,
        updatedBlock: block,
      };
      await store.upsertAgent(row);
      return;
    }
    case "AgentStatusChanged": {
      const payload = parse("AgentStatusChanged", agentStatusChanged, event.payload);
      await store.updateAgentStatus(event.chainId, payload.agentId, payload.status, block);
      return;
    }
    case "RuntimeRotated": {
      const payload = parse("RuntimeRotated", runtimeRotated, event.payload);
      await store.rotateRuntime(
        event.chainId,
        payload.agentId,
        payload.newRuntime,
        payload.previousRuntime,
        block,
      );
      return;
    }
    case "AgentProfileUpdated": {
      const payload = parse("AgentProfileUpdated", agentProfileUpdated, event.payload);
      await store.updateAgentProfile(
        event.chainId,
        payload.agentId,
        payload.metadataUri,
        payload.metadataHash,
        block,
      );
      return;
    }
    case "HashesSet": {
      const payload = parse("HashesSet", hashesSet, event.payload);
      const updated = await store.updateAgentHashes({
        chainId: event.chainId,
        agentId: payload.agentId ?? null,
        operatorAddress: payload.operatorAddress ?? null,
        metadataHash: payload.metadataHash,
        policyHash: payload.policyHash,
        updatedBlock: block,
      });
      if (updated === 0) {
        throw new ProjectionError(
          "HashesSet",
          "no agent matched HashesSet; refusing to skip the event silently",
        );
      }
      return;
    }
    default: {
      const exhaustive: never = event.eventName;
      throw new ProjectionError(String(exhaustive), "no handler for event");
    }
  }
}

export interface BatchInput {
  chainId: number;
  events: DecodedEvent[];
  from: string;
  to: string;
  safeHead: string;
  stream?: string;
  marketTopicId?: string | null;
  /** Enqueue one HCS_MARKET outbox row per event (default true). */
  enqueueOutbox?: boolean;
  /** Cursor block hash after the batch; defaults to the last event's hash. */
  blockHash?: string | null;
}

export interface BatchResult {
  inserted: number;
  projected: number;
  outboxInserted: number;
  deduped: number;
  from: string;
  to: string;
  safeHead: string;
}

/**
 * One transaction per block range: insert events, project, enqueue outbox, and
 * advance the cursor last. A crash before the cursor write replays the range.
 */
export async function projectBatch(store: Store, input: BatchInput): Promise<BatchResult> {
  const from = BigInt(input.from);
  const to = BigInt(input.to);
  const safeHead = BigInt(input.safeHead);
  if (to < from) throw new ProjectionError("batch", `invalid range ${input.from}..${input.to}`);
  if (safeHead < to) {
    throw new ProjectionError("batch", `range ${input.from}..${input.to} exceeds safeHead ${input.safeHead}`);
  }
  for (const event of input.events) {
    if (event.chainId !== input.chainId) {
      throw new ProjectionError(event.eventName, `chain ${event.chainId} does not match batch chain`);
    }
    const block = BigInt(event.blockNumber);
    if (block < from || block > to) {
      throw new ProjectionError(
        event.eventName,
        `event block ${event.blockNumber} is outside ${input.from}..${input.to}`,
      );
    }
  }

  const ordered = [...input.events].sort(compareEvents);
  const stream = input.stream ?? "logs";
  const enqueue = input.enqueueOutbox ?? true;
  const chainId = input.chainId;

  return store.transaction(async (tx) => {
    let inserted = 0;
    let outboxInserted = 0;
    let deduped = 0;

    for (const event of ordered) {
      const fresh = await tx.insertChainEvent(toChainEventRow(event));
      if (fresh) inserted += 1;
      else deduped += 1;

      // The projection runs for every event, including a duplicate: a crashed
      // batch may have stored the event but not its projection rows.
      await projectEvent(tx, event);

      if (enqueue) {
        const result = await tx.enqueueOutbox({
          chainId,
          kind: "HCS_MARKET",
          dedupeKey: `${chainId}:${event.txHash}:${event.logIndex}`,
          topicId: input.marketTopicId ?? null,
          payload: {
            type: "market.event",
            chainId,
            eventName: event.eventName,
            txHash: event.txHash,
            logIndex: event.logIndex,
            blockNumber: event.blockNumber,
            blockTime: event.blockTime,
            payload: event.payload,
          },
        });
        if (result.inserted) outboxInserted += 1;
      }
    }

    const last = ordered.at(-1);
    const cursorBlock = to.toString();
    const cursor: Parameters<Store["advanceCursor"]>[0] = {
      chainId,
      stream,
      blockNumber: cursorBlock,
      blockHash: input.blockHash ?? last?.blockHash ?? null,
      finalizedBlock: input.safeHead,
      status: "OK",
      lastError: null,
    };
    await tx.advanceCursor(cursor);

    return {
      inserted,
      projected: ordered.length,
      outboxInserted,
      deduped,
      from: input.from,
      to: input.to,
      safeHead: input.safeHead,
    };
  });
}

/** Seed the cursor at `deploymentBlock - 1` before the first batch. */
export async function seedIndexerCursor(
  store: Store,
  input: { chainId: number; deploymentBlock: string; stream?: string },
): Promise<void> {
  const deployment = BigInt(input.deploymentBlock);
  if (deployment <= 0n) throw new ProjectionError("cursor", "deploymentBlock must be positive");
  const previous = (deployment - 1n).toString();
  await store.seedCursor({
    chainId: input.chainId,
    stream: input.stream ?? "logs",
    blockNumber: previous,
    blockHash: null,
    finalizedBlock: previous,
    status: "OK",
    lastError: null,
  });
}