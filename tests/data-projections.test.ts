import test from "node:test";
import assert from "node:assert/strict";
import {
  ProjectionError,
  projectBatch,
  seedIndexerCursor,
  type DecodedEvent,
} from "../apps/api/src/db/index.ts";
import {
  ADDRESSES,
  CHAIN_ID,
  LOAN,
  REQUEST,
  backends,
  createTestStore,
  fixtureEvents,
  makeEvent,
  qualifiedTableCounts,
} from "./data-support.ts";

const RANGE = { from: "100", to: "110", safeHead: "115", marketTopicId: "0.0.5005" };

for (const backend of backends()) {
  test(`INV-D01 replay is idempotent [${backend}]`, async () => {
    const { store, cleanup } = await createTestStore(backend);
    try {
      await seedIndexerCursor(store, { chainId: CHAIN_ID, deploymentBlock: "100" });
      const events = fixtureEvents();

      const first = await projectBatch(store, { chainId: CHAIN_ID, events, ...RANGE });
      assert.equal(first.inserted, events.length);
      assert.equal(first.projected, events.length);
      assert.equal(first.outboxInserted, events.length);

      const before = await qualifiedTableCounts(store);
      const loanBefore = await store.getLoan(CHAIN_ID, LOAN.loanId);
      assert.ok(loanBefore);

      const second = await projectBatch(store, { chainId: CHAIN_ID, events, ...RANGE });
      assert.equal(second.inserted, 0);
      assert.equal(second.deduped, events.length);
      assert.equal(second.projected, events.length);
      assert.equal(second.outboxInserted, 0);

      const after = await qualifiedTableCounts(store);
      assert.deepEqual(after, before);

      const loanAfter = await store.getLoan(CHAIN_ID, LOAN.loanId);
      assert.ok(loanAfter);
      assert.equal(loanAfter.paidTotal, loanBefore.paidTotal);
      assert.equal(loanAfter.principalPaid, loanBefore.principalPaid);
      assert.equal(loanAfter.paidCount, loanBefore.paidCount);
      assert.equal(loanAfter.nextDueAt, loanBefore.nextDueAt);

      // INV-F01 / INV-F02: the schedule conserves principal and total.
      assert.equal(loanAfter.principalPaid, loanAfter.principal);
      assert.equal(loanAfter.paidTotal, loanAfter.total);
      assert.equal(loanAfter.paidCount, loanAfter.installmentCount);
      assert.equal(loanAfter.status, "REPAID");

      const cursor = await store.getCursor(CHAIN_ID, "logs");
      assert.equal(cursor?.blockNumber, RANGE.to);
      assert.equal(cursor?.finalizedBlock, RANGE.safeHead);
      assert.equal(cursor?.status, "OK");
    } finally {
      await cleanup();
    }
  });

  test(`INV-D01 duplicate event still projects without changing rows [${backend}]`, async () => {
    const { store, cleanup } = await createTestStore(backend);
    try {
      await seedIndexerCursor(store, { chainId: CHAIN_ID, deploymentBlock: "100" });
      const events = fixtureEvents();
      await projectBatch(store, { chainId: CHAIN_ID, events, ...RANGE });
      const requestBefore = await store.getRequest(CHAIN_ID, REQUEST.requestId);
      assert.ok(requestBefore);

      const duplicate = events.filter((event) => event.eventName === "RequestCreated");
      assert.equal(duplicate.length, 1);
      const result = await projectBatch(store, {
        chainId: CHAIN_ID,
        events: duplicate,
        from: "100",
        to: "100",
        safeHead: "115",
      });
      assert.equal(result.inserted, 0);
      assert.equal(result.deduped, 1);

      assert.equal(await store.countRows("requests"), 1);
      const requestAfter = await store.getRequest(CHAIN_ID, REQUEST.requestId);
      assert.equal(requestAfter?.updatedBlock, requestBefore.updatedBlock);
      assert.equal(requestAfter?.principal, requestBefore.principal);
    } finally {
      await cleanup();
    }
  });

  test(`INV-F05 replace leaves one active offer [${backend}]`, async () => {
    const { store, cleanup } = await createTestStore(backend);
    try {
      await seedIndexerCursor(store, { chainId: CHAIN_ID, deploymentBlock: "100" });
      await projectBatch(store, { chainId: CHAIN_ID, events: fixtureEvents(), ...RANGE });

      const previous = await store.getOffer(CHAIN_ID, "20");
      const replacement = await store.getOffer(CHAIN_ID, "21");
      assert.equal(previous?.status, "REPLACED");
      assert.equal(previous?.replacedByOfferId, "21");
      assert.equal(replacement?.status, "ACCEPTED");
    } finally {
      await cleanup();
    }
  });

  test(`INV-D02 a failed projection rolls back the whole range [${backend}]`, async () => {
    const { store, cleanup } = await createTestStore(backend);
    try {
      await seedIndexerCursor(store, { chainId: CHAIN_ID, deploymentBlock: "100" });
      const agentEvent = makeEvent(
        "AgentRegistered",
        {
          agentId: "1",
          operatorAddress: ADDRESSES.operator,
          runtimeAddress: ADDRESSES.runtime,
          vaultAddress: ADDRESSES.vault,
          metadataUri: "ipfs://agent",
          metadataHash: "0x" + "11".repeat(32),
          policyHash: "0x" + "22".repeat(32),
        },
        { blockNumber: "100", logIndex: 0 },
      );
      const requestEvent = makeEvent("RequestCreated", { ...REQUEST }, { blockNumber: "100", logIndex: 1 });
      const offerEvent = makeEvent(
        "OfferSubmitted",
        {
          offerId: "20",
          requestId: REQUEST.requestId,
          agentId: "1",
          vaultAddress: "0x" + "e1".repeat(20),
          principal: REQUEST.principal,
          aprBps: 950,
          emi: "343333334",
          total: "1030000000",
          collateral: "4000000000000000000",
          termsHash: "0x" + "44".repeat(32),
          expiresAt: 1_790_000_000,
        },
        { blockNumber: "101", logIndex: 0 },
      );
      const brokenSchedule: DecodedEvent = makeEvent(
        "LoanCreated",
        { ...LOAN, offerId: "20", total: "2000000000" },
        { blockNumber: "102", logIndex: 0 },
      );

      await assert.rejects(
        () =>
          projectBatch(store, {
            chainId: CHAIN_ID,
            events: [agentEvent, requestEvent, offerEvent, brokenSchedule],
            from: "100",
            to: "110",
            safeHead: "115",
          }),
        ProjectionError,
      );

      const counts = await qualifiedTableCounts(store);
      assert.equal(counts.events, 0);
      assert.equal(counts.agents, 0);
      assert.equal(counts.requests, 0);
      assert.equal(counts.offers, 0);
      assert.equal(counts.loans, 0);
      assert.equal(counts.outbox, 0);
      const cursor = await store.getCursor(CHAIN_ID, "logs");
      assert.equal(cursor?.blockNumber, "99", "cursor stays before the failed range");
    } finally {
      await cleanup();
    }
  });

  test(`unknown event fails the batch instead of silently skipping [${backend}]`, async () => {
    const { store, cleanup } = await createTestStore(backend);
    try {
      await seedIndexerCursor(store, { chainId: CHAIN_ID, deploymentBlock: "100" });
      const bogus = {
        ...makeEvent("RequestCreated", { ...REQUEST }, { blockNumber: "100", logIndex: 0 }),
        eventName: "DefinitelyNotAnEvent",
      } as unknown as DecodedEvent;
      await assert.rejects(
        () =>
          projectBatch(store, {
            chainId: CHAIN_ID,
            events: [bogus],
            from: "100",
            to: "100",
            safeHead: "115",
          }),
        ProjectionError,
      );
      assert.equal(await store.countRows("chain_events"), 0);
    } finally {
      await cleanup();
    }
  });

  test(`a batch above safeHead is rejected [${backend}]`, async () => {
    const { store, cleanup } = await createTestStore(backend);
    try {
      await assert.rejects(
        () =>
          projectBatch(store, {
            chainId: CHAIN_ID,
            events: [],
            from: "100",
            to: "110",
            safeHead: "105",
          }),
        /exceeds safeHead/,
      );
    } finally {
      await cleanup();
    }
  });
}
