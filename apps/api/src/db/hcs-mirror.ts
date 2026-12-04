import type { HcsCursorRow, HcsMessageRow, Store } from "./store.ts";

/**
 * HCS mirror (plan `30b-data-indexer-outbox.md` §10-11).
 *
 * The mirror ingests one page per transaction and advances the cursor only while
 * the sequence is contiguous. A gap leaves the cursor untouched and marks the
 * topic GAP (`INV-D03`). Dedupe is the message primary key
 * `(chainId, topicId, sequenceNumber)`; `chainId:sequence` is the identity used
 * in logs and assertions.
 */

export type TopicKind = "market" | "decisions" | "economics";

export interface MirrorPageInput {
  chainId: number;
  topicId: string;
  topicKind: TopicKind;
  /** Messages as returned by the mirror, ascending or not. */
  messages: HcsMessageRow[];
}

export interface MirrorPageResult {
  inserted: number;
  advanced: number;
  cursor: string;
  status: HcsCursorRow["status"];
  expected: string;
  firstSeen: string | null;
  gap: boolean;
  error: string | null;
}

export function sequenceKey(chainId: number, sequence: string): string {
  return `${chainId}:${sequence}`;
}

/** Plan §11: retry a gap with 2s..60s backoff, then leave it for an operator. */
export function gapBackoffMs(attempt: number): number {
  return Math.min(2_000 * 2 ** Math.max(0, attempt), 60_000);
}

export async function seedHcsCursor(
  store: Store,
  input: { chainId: number; topicId: string; topicKind: TopicKind },
): Promise<void> {
  await store.seedHcsCursor({
    chainId: input.chainId,
    topicId: input.topicId,
    topicKind: input.topicKind,
    sequenceNumber: "0",
    consensusTimestamp: null,
    status: "OK",
    lastError: null,
  });
}

/**
 * Insert a mirror page and advance the cursor contiguously.
 *
 * - messages at or below the cursor are deduped (a replayed page is a no-op);
 * - a first message above `cursor + 1` is a gap: nothing is inserted and the
 *   cursor row becomes GAP;
 * - otherwise every contiguous message is inserted and the cursor advances to
 *   the last one.
 */
export async function mirrorMessagePage(
  store: Store,
  input: MirrorPageInput,
): Promise<MirrorPageResult> {
  const ordered = [...input.messages].sort(
    (left, right) => Number(BigInt(left.sequenceNumber) - BigInt(right.sequenceNumber)),
  );
  for (const message of ordered) {
    if (message.chainId !== input.chainId || message.topicId !== input.topicId) {
      throw new Error(
        `mirror page mixes topics: expected ${input.chainId}/${input.topicId}, got ${message.chainId}/${message.topicId}`,
      );
    }
  }
  if (ordered.some((message) => message.topicKind !== input.topicKind)) {
    throw new Error(`mirror page mixes topic kinds for ${input.topicId}`);
  }

  return store.transaction(async (tx) => {
    await tx.seedHcsCursor({
      chainId: input.chainId,
      topicId: input.topicId,
      topicKind: input.topicKind,
      sequenceNumber: "0",
      consensusTimestamp: null,
      status: "OK",
      lastError: null,
    });
    const cursor = await tx.getHcsCursor(input.chainId, input.topicId);
    if (!cursor) throw new Error(`mirror cursor missing after seed for ${input.topicId}`);

    const expected = (BigInt(cursor.sequenceNumber) + 1n).toString();
    const firstSeen = ordered[0]?.sequenceNumber ?? null;

    if (ordered.length === 0) {
      return {
        inserted: 0,
        advanced: 0,
        cursor: cursor.sequenceNumber,
        status: cursor.status,
        expected,
        firstSeen,
        gap: false,
        error: null,
      };
    }

    if (BigInt(firstSeen ?? "0") > BigInt(expected)) {
      const error = `expected ${expected}, first seen ${firstSeen}`;
      await tx.setHcsCursorStatus({
        chainId: input.chainId,
        topicId: input.topicId,
        status: "GAP",
        lastError: error,
      });
      return {
        inserted: 0,
        advanced: 0,
        cursor: cursor.sequenceNumber,
        status: "GAP" as const,
        expected,
        firstSeen,
        gap: true,
        error,
      };
    }

    let current = cursor.sequenceNumber;
    let inserted = 0;
    let advanced = 0;
    let timestamp = cursor.consensusTimestamp;
    let gapError: string | null = null;

    for (const message of ordered) {
      const sequence = message.sequenceNumber;
      if (BigInt(sequence) <= BigInt(current)) {
        // Already mirrored before a crash that lost the cursor advance.
        continue;
      }
      const nextExpected = (BigInt(current) + 1n).toString();
      if (BigInt(sequence) > BigInt(nextExpected)) {
        gapError = `expected ${nextExpected}, first seen ${sequence}`;
        break;
      }
      const fresh = await tx.insertHcsMessage(message);
      if (fresh) inserted += 1;
      const moved = await tx.advanceHcsCursor({
        chainId: input.chainId,
        topicId: input.topicId,
        fromSequence: current,
        toSequence: sequence,
        consensusTimestamp: message.consensusTimestamp,
      });
      if (!moved) {
        gapError = `cursor compare-and-set failed at ${current}`;
        break;
      }
      current = sequence;
      timestamp = message.consensusTimestamp;
      advanced += 1;
    }

    if (gapError) {
      await tx.setHcsCursorStatus({
        chainId: input.chainId,
        topicId: input.topicId,
        status: "GAP",
        lastError: gapError,
      });
      return {
        inserted,
        advanced,
        cursor: current,
        status: "GAP" as const,
        expected,
        firstSeen,
        gap: true,
        error: gapError,
      };
    }

    return {
      inserted,
      advanced,
      cursor: current,
      status: "OK" as const,
      expected,
      firstSeen,
      gap: false,
      error: null,
    };
  });
}

export interface MirrorTopicHealth {
  topicId: string;
  topicKind: string;
  sequenceNumber: string;
  status: HcsCursorRow["status"];
  lastError: string | null;
}

export interface MirrorHealth {
  ok: boolean;
  topics: MirrorTopicHealth[];
}

/** API health input: never report ok while any cursor is not OK. */
export async function mirrorHealth(
  store: Store,
  topics: Array<{ chainId: number; topicId: string }>,
): Promise<MirrorHealth> {
  const result: MirrorTopicHealth[] = [];
  for (const topic of topics) {
    const cursor = await store.getHcsCursor(topic.chainId, topic.topicId);
    if (!cursor) {
      result.push({
        topicId: topic.topicId,
        topicKind: "unknown",
        sequenceNumber: "0",
        status: "GAP",
        lastError: "cursor not seeded",
      });
      continue;
    }
    result.push({
      topicId: cursor.topicId,
      topicKind: cursor.topicKind,
      sequenceNumber: cursor.sequenceNumber,
      status: cursor.status,
      lastError: cursor.lastError,
    });
  }
  return { ok: result.every((topic) => topic.status === "OK"), topics: result };
}