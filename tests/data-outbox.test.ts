import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_OUTBOX_ATTEMPTS,
  outboxDiagnostics,
  processOutboxRow,
  reconcileRelay,
  relayState,
  requeueDeadOutbox,
  runRelayPass,
  type OutboxTransport,
  type SubmitResult,
  type SubmitStatus,
} from "../apps/api/src/db/index.ts";
import { CHAIN_ID, backends, createTestStore, type TestStore } from "./data-support.ts";

class FakeTransport implements OutboxTransport {
  submitStatus: SubmitStatus = "SUCCESS";
  receiptStatus: SubmitStatus = "SUCCESS";
  readonly submitted: string[] = [];
  readonly receipts: string[] = [];
  private counter = 0;

  newTransactionId(): string {
    this.counter += 1;
    return `0.0.1234@${1_700_000_000 + this.counter}.000000000`;
  }

  async submit(input: { transactionId: string }): Promise<SubmitResult> {
    this.submitted.push(input.transactionId);
    return { status: this.submitStatus };
  }

  async receipt(transactionId: string): Promise<SubmitResult> {
    this.receipts.push(transactionId);
    return { status: this.receiptStatus };
  }
}

async function enqueue(store: TestStore["store"], dedupeKey = "296:0xabc:0") {
  return store.enqueueOutbox({
    chainId: CHAIN_ID,
    kind: "HCS_MARKET",
    dedupeKey,
    topicId: "0.0.5005",
    payload: { type: "market.event", dedupeKey },
  });
}

async function expireLease(store: TestStore["store"], backend: string, id: number) {
  if (backend === "postgres") {
    await store.execute(
      `UPDATE outbox SET lease_expires_at = now() - interval '1 second' WHERE id = $1`,
      [id],
    );
  }
}

async function makeAvailable(store: TestStore["store"], backend: string, id: number) {
  if (backend === "postgres") {
    await store.execute(`UPDATE outbox SET available_at = now() - interval '1 second' WHERE id = $1`, [id]);
    return;
  }
  const rows = (store as unknown as { outbox: Map<number, { availableAt: Date }> }).outbox;
  const row = rows.get(id)!;
  rows.set(id, { ...row, availableAt: new Date(Date.now() - 1_000) });
}

for (const backend of backends()) {
  test(`INV-D02 outbox dedupes enqueue by kind and key [${backend}]`, async () => {
    const { store, cleanup } = await createTestStore(backend);
    try {
      const first = await enqueue(store);
      const second = await enqueue(store);
      assert.equal(first.inserted, true);
      assert.equal(second.inserted, false);
      assert.equal(second.id, first.id);
      assert.equal(await store.countRows("outbox"), 1);
    } finally {
      await cleanup();
    }
  });

  test(`INV-D02 outbox crash recovery reuses the stored transaction id [${backend}]`, async () => {
    const { store, cleanup } = await createTestStore(backend);
    try {
      const { id } = await enqueue(store);
      const leaseSeconds = backend === "postgres" ? 30 : -1;

      // Relay A persists the client-chosen transaction id, then "crashes" before
      // submitting. The row stays LEASED with the id written.
      const [claimedByA] = await store.leaseOutbox({
        owner: "relay-a",
        limit: 1,
        leaseSeconds,
      });
      assert.ok(claimedByA);
      const transactionId = "0.0.1234@1700000000.000000000";
      assert.equal(
        await store.persistOutboxTransactionId({ id, owner: "relay-a", transactionId }),
        true,
      );
      const afterCrash = await store.getOutbox(id);
      assert.equal(afterCrash?.status, "LEASED");
      assert.equal(afterCrash?.attempts, 1);
      assert.equal(afterCrash?.transactionId, transactionId);

      await expireLease(store, backend, id);

      // Relay B reclaims, sees the stored id, queries the receipt and confirms.
      const transport = new FakeTransport();
      const [claimedByB] = await store.leaseOutbox({
        owner: "relay-b",
        limit: 1,
        leaseSeconds: 30,
      });
      assert.ok(claimedByB);
      assert.equal(claimedByB.attempts, 2);

      const outcome = await processOutboxRow(store, {
        row: claimedByB,
        owner: "relay-b",
        transport,
      });
      assert.equal(outcome, "confirmed", "the message was not submitted twice");
      assert.deepEqual(transport.submitted, []);

      const confirmed = await store.getOutbox(id);
      assert.equal(confirmed?.status, "CONFIRMED");
      assert.equal(confirmed?.transactionId, transactionId);
      assert.equal(confirmed?.confirmedAt instanceof Date, true);
    } finally {
      await cleanup();
    }
  });

  test(`INV-D02 relay pass submits once and confirms [${backend}]`, async () => {
    const { store, cleanup } = await createTestStore(backend);
    try {
      await enqueue(store, "296:0xdef:0");
      const transport = new FakeTransport();
      const pass = await runRelayPass(store, { owner: "relay-a", transport });
      assert.equal(pass.leased, 1);
      assert.equal(pass.confirmed, 1);
      assert.equal(transport.submitted.length, 1);
      const rows = await store.listOutbox();
      assert.equal(rows[0].status, "CONFIRMED");
      assert.equal(rows[0].attempts, 1);
    } finally {
      await cleanup();
    }
  });

  test(`INV-D02 failed submit backs off then dies and can be requeued [${backend}]`, async () => {
    const { store, cleanup } = await createTestStore(backend);
    try {
      const { id } = await enqueue(store);
      await store.leaseOutbox({ owner: "relay-a", limit: 1, leaseSeconds: 30 });
      const status = await store.failOutbox({
        id,
        owner: "relay-a",
        error: "receipt failed",
        maxAttempts: MAX_OUTBOX_ATTEMPTS,
      });
      assert.equal(status, "PENDING");
      const retry = await store.getOutbox(id);
      assert.equal(retry?.attempts, 1);
      assert.equal(retry?.lastError, "receipt failed");
      assert.ok(retry && retry.availableAt.getTime() > Date.now() - 1_000);

      // Exhaust the budget on a second row.
      const second = await enqueue(store, "296:0xfff:0");
      await store.leaseOutbox({ owner: "relay-a", limit: 1, leaseSeconds: 30 });
      const deadStatus = await store.failOutbox({
        id: second.id,
        owner: "relay-a",
        error: "boom",
        maxAttempts: 1,
      });
      assert.equal(deadStatus, "DEAD");
      assert.equal(relayState("DEAD"), "RECONCILIATION_REQUIRED");

      const requeued = await requeueDeadOutbox(store, {
        id: second.id,
        note: "fixed topic id",
        actor: "operator@test",
      });
      assert.equal(requeued, true);
      const after = await store.getOutbox(second.id);
      assert.equal(after?.status, "PENDING");
      assert.equal(await store.countRows("audit_records"), 1);
    } finally {
      await cleanup();
    }
  });

  test(`INV-D02 confirm is fenced by the lease owner [${backend}]`, async () => {
    const { store, cleanup } = await createTestStore(backend);
    try {
      const { id } = await enqueue(store);
      await store.leaseOutbox({ owner: "relay-a", limit: 1, leaseSeconds: 30 });
      assert.equal(await store.confirmOutbox({ id, owner: "relay-b" }), false);
      assert.equal(await store.confirmOutbox({ id, owner: "relay-a" }), false, "no tx id yet");
      await store.persistOutboxTransactionId({
        id,
        owner: "relay-a",
        transactionId: "0.0.1234@1700000000.000000000",
      });
      assert.equal(await store.confirmOutbox({ id, owner: "relay-b" }), false);
      assert.equal(await store.confirmOutbox({ id, owner: "relay-a" }), true);
      assert.equal(await store.confirmOutbox({ id, owner: "relay-a" }), false, "already final");
    } finally {
      await cleanup();
    }
  });

  test(`INV-D02 reconciliation resolves a stale submitted row [${backend}]`, async () => {
    const { store, cleanup } = await createTestStore(backend);
    try {
      const { id } = await enqueue(store);
      await store.leaseOutbox({
        owner: "relay-a",
        limit: 1,
        leaseSeconds: backend === "postgres" ? 30 : -1,
      });
      await store.persistOutboxTransactionId({
        id,
        owner: "relay-a",
        transactionId: "0.0.9999@1700000000.000000000",
      });
      await store.markOutboxSubmitted({ id, owner: "relay-a" });
      if (backend === "postgres") {
        await store.execute(
          `UPDATE outbox SET submitted_at = now() - interval '5 minutes' WHERE id = $1`,
          [id],
        );
      }
      const stale = await store.reconcileOutbox(10);
      assert.equal(stale.length, 1);

      const transport = new FakeTransport();
      const result = await reconcileRelay(store, { transport });
      assert.equal(result.confirmed, 1);
      const row = await store.getOutbox(id);
      assert.equal(row?.status, "CONFIRMED");
      const diagnostics = await outboxDiagnostics(store);
      assert.equal(diagnostics.confirmed, 1);
      assert.equal(diagnostics.dead, 0);
    } finally {
      await cleanup();
    }
  });

  test(`SKIP LOCKED gives one row to one relay only [${backend}]`, async () => {
    const { store, cleanup } = await createTestStore(backend);
    try {
      await enqueue(store, "296:0xa1:0");
      await enqueue(store, "296:0xa2:0");
      const first = await store.leaseOutbox({ owner: "relay-a", limit: 2, leaseSeconds: 30 });
      assert.equal(first.length, 2);
      const second = await store.leaseOutbox({ owner: "relay-b", limit: 2, leaseSeconds: 30 });
      assert.equal(second.length, 0);
    } finally {
      await cleanup();
    }
  });

  test(`a definite failure clears the transaction id so the retry uses a fresh one [${backend}]`, async () => {
    const { store, cleanup } = await createTestStore(backend);
    try {
      const { id } = await enqueue(store, "296:0xb1:0");
      const transport = new FakeTransport();

      // Attempt 1: the network rejects the submit outright.
      transport.submitStatus = "FAILED";
      const first = await runRelayPass(store, { owner: "relay-a", transport });
      assert.equal(first.retryScheduled, 1);
      const afterSubmitFail = await store.getOutbox(id);
      assert.equal(afterSubmitFail?.status, "PENDING");
      assert.equal(afterSubmitFail?.transactionId, null);

      // Attempt 2: a fresh id is generated and submitted; consensus reports a failure.
      await makeAvailable(store, backend, id);
      transport.submitStatus = "SUCCESS";
      transport.receiptStatus = "FAILED";
      const second = await runRelayPass(store, { owner: "relay-a", transport });
      assert.equal(second.retryScheduled, 1);
      assert.equal(transport.submitted.length, 2);
      assert.notEqual(transport.submitted[0], transport.submitted[1]);
      assert.equal((await store.getOutbox(id))?.transactionId, null);

      // Attempt 3: no stale-id receipt lookup; a third fresh id confirms.
      await makeAvailable(store, backend, id);
      transport.receiptStatus = "SUCCESS";
      const receiptsBefore = transport.receipts.length;
      const third = await runRelayPass(store, { owner: "relay-a", transport });
      assert.equal(third.confirmed, 1);
      assert.equal(new Set(transport.submitted).size, 3);
      assert.equal(transport.receipts.length, receiptsBefore + 1);
      const confirmed = await store.getOutbox(id);
      assert.equal(confirmed?.status, "CONFIRMED");
      assert.equal(confirmed?.transactionId, transport.submitted[2]);
    } finally {
      await cleanup();
    }
  });
}
