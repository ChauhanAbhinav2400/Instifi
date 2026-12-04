import test from "node:test";
import assert from "node:assert/strict";
import {
  gapBackoffMs,
  mirrorHealth,
  mirrorMessagePage,
  seedHcsCursor,
  sequenceKey,
  type HcsMessageRow,
} from "../apps/api/src/db/index.ts";
import { CHAIN_ID, backends, createTestStore } from "./data-support.ts";

const TOPIC = "0.0.5005";

function message(sequence: string, timestamp?: string): HcsMessageRow {
  const seconds = String(1_700_000_000 + Number(sequence)).padStart(10, "0");
  return {
    chainId: CHAIN_ID,
    topicId: TOPIC,
    sequenceNumber: sequence,
    topicKind: "market",
    consensusTimestamp: timestamp ?? `${seconds}.000000000`,
    messageType: "market.event",
    messageHash: `0x${sequence.padStart(2, "0").repeat(32)}`,
    payer: "0.0.1234",
    payload: { sequence },
    isChunked: false,
  };
}

for (const backend of backends()) {
  test(`INV-D03 hcs cursor advances contiguously [${backend}]`, async () => {
    const { store, cleanup } = await createTestStore(backend);
    try {
      await seedHcsCursor(store, { chainId: CHAIN_ID, topicId: TOPIC, topicKind: "market" });
      const first = await mirrorMessagePage(store, {
        chainId: CHAIN_ID,
        topicId: TOPIC,
        topicKind: "market",
        messages: [message("1"), message("2"), message("3")],
      });
      assert.equal(first.gap, false);
      assert.equal(first.inserted, 3);
      assert.equal(first.advanced, 3);
      assert.equal(first.cursor, "3");
      assert.equal(await store.countRows("hcs_messages"), 3);
    } finally {
      await cleanup();
    }
  });

  test(`INV-D03 hcs cursor gap does not advance and is reported [${backend}]`, async () => {
    const { store, cleanup } = await createTestStore(backend);
    try {
      await seedHcsCursor(store, { chainId: CHAIN_ID, topicId: TOPIC, topicKind: "market" });
      await mirrorMessagePage(store, {
        chainId: CHAIN_ID,
        topicId: TOPIC,
        topicKind: "market",
        messages: [message("1"), message("2")],
      });

      const gap = await mirrorMessagePage(store, {
        chainId: CHAIN_ID,
        topicId: TOPIC,
        topicKind: "market",
        messages: [message("4"), message("5")],
      });
      assert.equal(gap.gap, true);
      assert.equal(gap.status, "GAP");
      assert.equal(gap.expected, "3");
      assert.equal(gap.firstSeen, "4");
      assert.equal(gap.cursor, "2");
      assert.equal(gap.inserted, 0);
      assert.match(gap.error ?? "", /expected 3, first seen 4/);

      const cursor = await store.getHcsCursor(CHAIN_ID, TOPIC);
      assert.equal(cursor?.sequenceNumber, "2");
      assert.equal(cursor?.status, "GAP");
      assert.equal(await store.countRows("hcs_messages"), 2);

      const health = await mirrorHealth(store, [{ chainId: CHAIN_ID, topicId: TOPIC }]);
      assert.equal(health.ok, false);
      assert.equal(health.topics[0].status, "GAP");
    } finally {
      await cleanup();
    }
  });

  test(`INV-D03 filling the gap resumes and becomes OK [${backend}]`, async () => {
    const { store, cleanup } = await createTestStore(backend);
    try {
      await seedHcsCursor(store, { chainId: CHAIN_ID, topicId: TOPIC, topicKind: "market" });
      await mirrorMessagePage(store, {
        chainId: CHAIN_ID,
        topicId: TOPIC,
        topicKind: "market",
        messages: [message("1"), message("2")],
      });
      await mirrorMessagePage(store, {
        chainId: CHAIN_ID,
        topicId: TOPIC,
        topicKind: "market",
        messages: [message("4")],
      });

      const resumed = await mirrorMessagePage(store, {
        chainId: CHAIN_ID,
        topicId: TOPIC,
        topicKind: "market",
        messages: [message("3"), message("4"), message("5")],
      });
      assert.equal(resumed.gap, false);
      assert.equal(resumed.cursor, "5");
      assert.equal(resumed.advanced, 3);
      assert.equal(await store.countRows("hcs_messages"), 5);

      const cursor = await store.getHcsCursor(CHAIN_ID, TOPIC);
      assert.equal(cursor?.status, "OK");
      assert.equal(cursor?.lastError, null);
      const health = await mirrorHealth(store, [{ chainId: CHAIN_ID, topicId: TOPIC }]);
      assert.equal(health.ok, true);
    } finally {
      await cleanup();
    }
  });

  test(`dedupe by chainId:sequence keeps a replayed page a no-op [${backend}]`, async () => {
    const { store, cleanup } = await createTestStore(backend);
    try {
      await seedHcsCursor(store, { chainId: CHAIN_ID, topicId: TOPIC, topicKind: "market" });
      const page = [message("1"), message("2")];
      await mirrorMessagePage(store, {
        chainId: CHAIN_ID,
        topicId: TOPIC,
        topicKind: "market",
        messages: page,
      });
      const replay = await mirrorMessagePage(store, {
        chainId: CHAIN_ID,
        topicId: TOPIC,
        topicKind: "market",
        messages: page,
      });
      assert.equal(replay.inserted, 0);
      assert.equal(replay.advanced, 0);
      assert.equal(replay.cursor, "2");
      assert.equal(await store.countRows("hcs_messages"), 2);
      assert.equal(sequenceKey(CHAIN_ID, "2"), "296:2");
    } finally {
      await cleanup();
    }
  });

  test(`a crash after insert but before cursor advance is repaired [${backend}]`, async () => {
    const { store, cleanup } = await createTestStore(backend);
    try {
      await seedHcsCursor(store, { chainId: CHAIN_ID, topicId: TOPIC, topicKind: "market" });
      // Simulate the message row landing while the cursor stayed at 0.
      await store.insertHcsMessage(message("1"));
      const repaired = await mirrorMessagePage(store, {
        chainId: CHAIN_ID,
        topicId: TOPIC,
        topicKind: "market",
        messages: [message("1")],
      });
      assert.equal(repaired.inserted, 0, "already present");
      assert.equal(repaired.advanced, 1, "cursor catches up");
      assert.equal(repaired.cursor, "1");
    } finally {
      await cleanup();
    }
  });

  test("gap backoff is 2s..60s", () => {
    assert.equal(gapBackoffMs(0), 2_000);
    assert.equal(gapBackoffMs(1), 4_000);
    assert.equal(gapBackoffMs(5), 60_000);
    assert.equal(gapBackoffMs(50), 60_000);
  });
}