import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import pg from "pg";
import { applyMigrations, type SqlClient } from "../apps/api/src/db/index.ts";
import { AppError } from "../apps/api/src/errors.ts";
import { createStore, PostgresStore } from "../apps/api/src/store.ts";
import type {
  Address,
  AgentRecord,
  DecisionRecord,
  FaucetClaim,
  Hex,
  LoanRecord,
  OfferRecord,
  OnboardingRecord,
  RequestRecord,
} from "../apps/api/src/types.ts";

/**
 * `ApiStore` against PostgreSQL. The database is a scratch copy created from
 * `DATABASE_URL` and migrated with the real chain, so every constraint is in
 * play. Without `DATABASE_URL` the PostgreSQL cases are skipped and only the
 * fail-closed factory checks run.
 */

const DATABASE_URL = process.env.DATABASE_URL?.trim() ? process.env.DATABASE_URL.trim() : null;
const CHAIN_ID = 296;
const NOW = Math.floor(Date.now() / 1000);

const address = (byte: string): Address => `0x${byte.repeat(20)}` as Address;
const hash = (byte: string): Hex => `0x${byte.repeat(32)}` as Hex;
const unique = () => randomBytes(16).toString("hex");

let admin: pg.Client | null = null;
let databaseName: string | null = null;
let store: PostgresStore | null = null;

before(async () => {
  if (!DATABASE_URL) return;
  admin = new pg.Client({ connectionString: DATABASE_URL });
  await admin.connect();
  databaseName = `instifi_api_store_${process.pid}_${Date.now()}_test`;
  await admin.query(`CREATE DATABASE ${databaseName}`);
  const target = new URL(DATABASE_URL);
  target.pathname = `/${databaseName}`;

  const client = new pg.Client({
    connectionString: target.toString(),
    application_name: "instifi-api-store-migrate",
  });
  await client.connect();
  try {
    await applyMigrations(client as unknown as SqlClient);
  } finally {
    await client.end();
  }
  store = new PostgresStore(target.toString());
});

after(async () => {
  await store?.close();
  store = null;
  if (admin && databaseName) {
    await admin
      .query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`)
      .catch(() => undefined);
  }
  await admin?.end().catch(() => undefined);
  admin = null;
  databaseName = null;
});

function db(): PostgresStore {
  assert.ok(store, "PostgreSQL store is only available when DATABASE_URL is set");
  return store;
}

function onboardingRecord(overrides: Partial<OnboardingRecord> = {}): OnboardingRecord {
  return {
    id: unique(),
    chainId: CHAIN_ID,
    registry: address("a1"),
    status: "INVITED",
    operator: address("b1"),
    runtime: address("c1"),
    vault: address("d1"),
    profile: {
      name: "Round Trip Agent",
      description: "created by tests/data-api-store.test.ts",
      services: [],
      x402Support: false,
    },
    metadataURI: "https://api.instifi.test/round-trip.json",
    metadataHash: hash("e1"),
    policyHash: hash("f1"),
    deadline: NOW + 300,
    expiresAt: NOW + 900,
    digest: null,
    consent: null,
    agentId: null,
    txHash: null,
    hashTxHash: null,
    cancelledAt: null,
    registeredAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function agentRecord(agentId: string, byte: string): AgentRecord {
  return {
    agentId,
    chainId: CHAIN_ID,
    operator: address(`${byte}1`),
    runtime: address(`${byte}2`),
    vault: address(`${byte}3`),
    status: "ACTIVE",
    name: `Agent ${agentId}`,
    description: "upsert round trip",
    metadataURI: `https://api.instifi.test/agents/${agentId}.json`,
    metadataHash: hash(`${byte}4`),
    policyHash: hash(`${byte}5`),
    registeredAt: NOW,
    onboardingId: null,
    consentDeadline: NOW + 300,
    registrationTxHash: hash(`${byte}6`),
    lastDecision: null,
    accounting: null,
  };
}

function requestRecord(requestId: string, byte: string): RequestRecord {
  return {
    requestId,
    chainId: CHAIN_ID,
    marketplace: address(`${byte}1`),
    borrower: address(`${byte}2`),
    principal: "300",
    loanToken: address(`${byte}3`),
    collateralToken: address(`${byte}4`),
    durationMonths: 3,
    maxAprBps: 1_200,
    maxInstallment: "101",
    maxCollateral: "500",
    createdAt: NOW,
    expiresAt: NOW + 3_600,
    termsHash: hash(`${byte}5`),
    status: "OPEN",
    loanId: null,
    createdTxHash: hash(`${byte}6`),
  };
}

function offerRecord(requestId: string, offerId: string, agentId: string, byte: string): OfferRecord {
  return {
    offerId,
    requestId,
    agentId,
    agentAddress: address(`${byte}1`),
    vault: address(`${byte}2`),
    aprBps: 950,
    installmentCount: 3,
    installment: "101",
    finalInstallment: "101",
    totalRepayment: "303",
    collateral: "500",
    reservedAmount: "300",
    expiresAt: NOW + 1_800,
    status: "RESERVED",
    termsHash: hash(`${byte}3`),
    createdAt: NOW,
    txHash: hash(`${byte}4`),
  };
}

function loanRecord(
  requestId: string,
  offerId: string,
  agentId: string,
  byte: string,
): LoanRecord {
  return {
    loanId: `${byte}7`,
    requestId,
    offerId,
    agentId,
    chainId: CHAIN_ID,
    borrower: address(`${byte}2`),
    vault: address(`${byte}8`),
    loanToken: address(`${byte}3`),
    collateralToken: address(`${byte}4`),
    principal: "300",
    aprBps: 950,
    installmentCount: 3,
    installment: "101",
    finalInstallment: "101",
    total: "303",
    collateral: "500",
    paidCount: 0,
    paid: "0",
    principalPaid: "0",
    interestPaid: "0",
    outstandingPrincipal: "300",
    outstandingObligation: "303",
    startedAt: NOW,
    nextDue: NOW + 30,
    amountDue: "101",
    graceSeconds: 60,
    status: "ACTIVE",
    recovery: null,
    badDebt: null,
    recoveredPrincipal: null,
    recoveredInterest: null,
    liquidatedAt: null,
    liquidationTxHash: null,
    schedule: [1, 2, 3].map((index) => ({
      index,
      principal: "100",
      interest: "1",
      amount: "101",
      dueAt: NOW + index * 30,
      graceEndsAt: NOW + index * 30 + 60,
      paidAt: null,
      status: "UPCOMING" as const,
      txHash: null,
    })),
    payments: [],
  };
}

test("createStore fails closed without DATABASE_URL outside NODE_ENV=test", async () => {
  const disabled = createStore(null, {});
  assert.equal(disabled.kind, "disabled");
  assert.equal(disabled.durable, false);

  const health = await disabled.health();
  assert.equal(health.status, "unavailable");
  assert.match(health.error ?? "", /DATABASE_URL/);

  await assert.rejects(
    () => disabled.listAgents(),
    (error: unknown) => error instanceof AppError && error.code === "not_configured",
  );
  await assert.rejects(
    () => disabled.insertFaucetClaim({} as FaucetClaim),
    (error: unknown) => error instanceof AppError && error.code === "not_configured",
  );
  await disabled.close();
});

test("createStore keeps the in-memory fixture under NODE_ENV=test", async () => {
  const memory = createStore(null, { NODE_ENV: "test" });
  assert.equal(memory.kind, "memory");
  assert.equal(memory.durable, false);
  await memory.close();
});

test("createStore uses PostgreSQL whenever DATABASE_URL is set", { skip: !DATABASE_URL }, async () => {
  const created = createStore(DATABASE_URL, { NODE_ENV: "production" });
  assert.equal(created.kind, "postgres");
  assert.equal(created.durable, true);
  const health = await created.health();
  assert.equal(health.status, "ok");
  await created.close();
});

test("postgres health reports ok", { skip: !DATABASE_URL }, async () => {
  const health = await db().health();
  assert.equal(health.status, "ok");
  assert.equal(health.error, null);
  assert.ok(typeof health.latencyMs === "number" && health.latencyMs >= 0);
});

test("onboarding insert, read, update and list round trip", { skip: !DATABASE_URL }, async () => {
  const record = onboardingRecord();
  await db().insertOnboarding(record);

  const read = await db().getOnboarding(record.id);
  assert.ok(read);
  assert.equal(read.id, record.id);
  assert.equal(read.operator, record.operator);
  assert.equal(read.runtime, record.runtime);
  assert.equal(read.vault, record.vault);
  assert.equal(read.profile.name, record.profile.name);
  assert.equal(read.expiresAt, record.expiresAt);
  assert.equal(read.status, "INVITED");

  const digest = hash("aa");
  const updated = await db().updateOnboarding(record.id, {
    status: "JOINED",
    digest,
    updatedAt: NOW + 1,
  });
  assert.equal(updated.status, "JOINED");
  assert.equal(updated.digest, digest);

  const reread = await db().getOnboarding(record.id);
  assert.equal(reread?.status, "JOINED");
  assert.equal(reread?.digest, digest);

  const listed = await db().listOnboarding();
  assert.ok(listed.some((entry) => entry.id === record.id));

  await assert.rejects(
    () => db().insertOnboarding(record),
    (error: unknown) => error instanceof AppError && error.code === "conflict",
  );
});

test("onboarding confirm can reference the agent before it is upserted", { skip: !DATABASE_URL }, async () => {
  const record = onboardingRecord({
    registry: address("a2"),
    operator: address("b2"),
    runtime: address("c2"),
    vault: address("d2"),
    metadataHash: hash("e2"),
    policyHash: hash("f2"),
  });
  await db().insertOnboarding(record);
  const consent = `0x${"2".repeat(130)}` as Hex;
  await db().updateOnboarding(record.id, {
    status: "CONSENTED",
    consent,
    updatedAt: NOW + 1,
  });

  const agentId = "44";
  const txHash = hash("41");
  const registered = await db().updateOnboarding(record.id, {
    status: "REGISTERED",
    agentId,
    txHash,
    registeredAt: NOW + 2,
    updatedAt: NOW + 2,
  });
  assert.equal(registered.status, "REGISTERED");
  assert.equal(registered.agentId, agentId);

  await db().upsertAgent({ ...agentRecord(agentId, "4"), registeredAt: NOW + 2 });
  const agent = await db().getAgent(agentId);
  assert.ok(agent);
  assert.equal(agent.onboardingId, record.id);
  const reread = await db().getOnboarding(record.id);
  assert.equal(reread?.status, "REGISTERED");
  assert.equal(reread?.txHash, txHash);
});

test("agent, request, offer and loan upsert then read", { skip: !DATABASE_URL }, async () => {
  const agent = agentRecord("42", "1");
  await db().upsertAgent(agent);
  await db().upsertAgent({ ...agent, name: "Renamed Agent" });

  const storedAgent = await db().getAgent(agent.agentId);
  assert.ok(storedAgent);
  assert.equal(storedAgent.name, "Renamed Agent");
  assert.equal(storedAgent.operator, agent.operator);
  assert.equal(storedAgent.runtime, agent.runtime);
  assert.equal(storedAgent.registrationTxHash, agent.registrationTxHash);
  assert.equal(storedAgent.status, "ACTIVE");
  assert.ok((await db().listAgents()).some((entry) => entry.agentId === agent.agentId));

  const request = requestRecord("1001", "2");
  await db().upsertRequest(request);
  await db().upsertRequest({ ...request, maxAprBps: 1_100, status: "FUNDED" });

  const storedRequest = await db().getRequest(request.requestId);
  assert.ok(storedRequest);
  assert.equal(storedRequest.maxAprBps, 1_100);
  assert.equal(storedRequest.status, "FUNDED");
  assert.equal(storedRequest.marketplace, request.marketplace);
  assert.equal(storedRequest.loanToken, request.loanToken);
  assert.equal(storedRequest.createdAt, request.createdAt);
  assert.ok((await db().listRequests()).some((entry) => entry.requestId === request.requestId));

  const offer = offerRecord(request.requestId, "2001", agent.agentId, "3");
  await db().upsertOffer(offer);
  const storedOffer = await db().getOffer(offer.offerId);
  assert.ok(storedOffer);
  assert.equal(storedOffer.requestId, request.requestId);
  assert.equal(storedOffer.agentAddress, offer.agentAddress);
  assert.equal(storedOffer.installmentCount, 3);
  assert.equal(storedOffer.finalInstallment, "101");
  assert.equal(storedOffer.reservedAmount, "300");
  assert.equal(storedOffer.createdAt, offer.createdAt);
  assert.ok((await db().listOffers()).some((entry) => entry.offerId === offer.offerId));

  const loan = loanRecord(request.requestId, offer.offerId, agent.agentId, "4");
  await db().upsertLoan(loan);
  const storedLoan = await db().getLoan(loan.loanId);
  assert.ok(storedLoan);
  assert.equal(storedLoan.requestId, loan.requestId);
  assert.equal(storedLoan.offerId, loan.offerId);
  assert.equal(storedLoan.loanToken, loan.loanToken);
  assert.equal(storedLoan.finalInstallment, "101");
  assert.equal(storedLoan.graceSeconds, 60);
  assert.equal(storedLoan.amountDue, "101");
  assert.equal(storedLoan.schedule.length, 3);
  assert.equal(storedLoan.schedule[0].graceEndsAt, loan.schedule[0].graceEndsAt);
  assert.equal(storedLoan.schedule[0].status, "UPCOMING");
  assert.equal(storedLoan.payments.length, 0);
  assert.ok((await db().listLoans()).some((entry) => entry.loanId === loan.loanId));
});

test("decisions dedupe by payload hash", { skip: !DATABASE_URL }, async () => {
  const agent = agentRecord("43", "2");
  await db().upsertAgent(agent);

  const decision: DecisionRecord = {
    decisionId: randomUUID(),
    decisionHash: hash("22"),
    chainId: CHAIN_ID,
    registry: address("23"),
    agentId: agent.agentId,
    runtime: agent.runtime,
    requestId: null,
    kind: "ONBOARDED",
    action: "ONBOARD",
    terms: null,
    policyHash: agent.policyHash as Hex,
    oracle: null,
    observedAt: NOW,
    txHash: null,
    reason: "dedupe round trip",
    signature: `0x${"1".repeat(130)}` as Hex,
    signatureHash: hash("24"),
    receivedAt: NOW,
    source: "API",
    hcs: null,
  };

  await db().insertDecision(decision);
  const byHash = await db().findDecisionByHash(decision.decisionHash);
  assert.ok(byHash);
  assert.equal(byHash.decisionId, decision.decisionId);
  assert.equal(byHash.reason, decision.reason);
  assert.equal(byHash.source, "API");

  const byId = await db().getDecision(decision.decisionId);
  assert.ok(byId);
  assert.equal(byId.decisionHash, decision.decisionHash);

  await db().insertDecision(decision);
  await db().insertDecision({
    ...decision,
    decisionId: randomUUID(),
    signatureHash: hash("25"),
  });

  const listed = await db().listDecisions();
  assert.equal(listed.filter((entry) => entry.decisionHash === decision.decisionHash).length, 1);
});

test("faucet claims keep the cooldown window", { skip: !DATABASE_URL }, async () => {
  const claim: FaucetClaim = {
    address: address("31"),
    chainId: CHAIN_ID,
    claimedAt: NOW,
    tokenAddress: address("30"),
    amountAtomic: "10000000000",
    transactionId: "faucet-first",
    collateralTransactionId: hash("32"),
    cooldownEndsAt: NOW + 600,
  };
  await db().insertFaucetClaim(claim);

  const first = await db().getFaucetClaim(claim.address);
  assert.ok(first);
  assert.equal(first.claimedAt, claim.claimedAt);
  assert.equal(first.cooldownEndsAt, claim.cooldownEndsAt);
  assert.equal(first.transactionId, claim.transactionId);

  await db().insertFaucetClaim({
    ...claim,
    claimedAt: NOW + 601,
    transactionId: "faucet-second",
    cooldownEndsAt: NOW + 1_201,
  });
  const second = await db().getFaucetClaim(claim.address);
  assert.equal(second?.transactionId, "faucet-second");
  assert.equal(second?.claimedAt, NOW + 601);
});

test("audit records upsert and list", { skip: !DATABASE_URL }, async () => {
  const id = unique();
  await db().putAudit("onboarding", "invite", id, { step: 1 });
  await db().putAudit("onboarding", "invite", id, { step: 2 });

  const entries = await db().listAudit("onboarding", "invite");
  const entry = entries.find((row) => row.id === id);
  assert.ok(entry);
  assert.deepEqual(entry.payload, { step: 2 });
  assert.ok(entry.createdAt > 0);
  assert.ok(entry.updatedAt >= entry.createdAt);

  const empty = await db().listAudit("missing", "invite");
  assert.equal(empty.length, 0);
});
test("faucet reservations are atomic, partial claims resume, failures release", { skip: !DATABASE_URL }, async () => {
  const base: FaucetClaim = {
    address: address("41"),
    chainId: CHAIN_ID,
    claimedAt: NOW,
    tokenAddress: address("30"),
    amountAtomic: "10000000000",
    transactionId: "",
    collateralTransactionId: "" as Hex,
    cooldownEndsAt: NOW + 600,
  };

  // Concurrent claims for one address: exactly one takes the window.
  const outcomes = await Promise.all(
    Array.from({ length: 5 }, () => db().reserveFaucetClaim({ ...base })),
  );
  assert.equal(outcomes.filter((outcome) => outcome.kind === "reserved").length, 1);

  // A failure that delivered nothing gives the window back.
  await db().releaseFaucetClaim({ ...base, collateralTransactionId: null });
  assert.equal(await db().getFaucetClaim(base.address), null);

  // A failure after the collateral mint keeps the window as PARTIAL ...
  const again = await db().reserveFaucetClaim({ ...base });
  assert.equal(again.kind, "reserved");
  await db().releaseFaucetClaim({ ...base, collateralTransactionId: hash("42") });
  const partial = await db().getFaucetClaim(base.address);
  assert.equal(partial?.status, "PARTIAL");
  assert.equal(partial?.collateralTransactionId, hash("42"));

  // ... which a retry resumes (once) with the delivered collateral id.
  const [resumed, blocked] = await Promise.all([
    db().reserveFaucetClaim({ ...base, claimedAt: NOW + 5 }),
    db().reserveFaucetClaim({ ...base, claimedAt: NOW + 5 }),
  ]);
  const kinds = [resumed.kind, blocked.kind].sort();
  assert.deepEqual(kinds, ["cooldown", "reserved"]);
  const winner = resumed.kind === "reserved" ? resumed : blocked;
  assert.ok(winner.kind === "reserved");
  assert.equal(winner.claimedAt, NOW);
  assert.equal(winner.collateralTransactionId, hash("42"));

  await db().completeFaucetClaim({
    ...base,
    transactionId: "faucet-loan",
    collateralTransactionId: hash("42"),
    cooldownEndsAt: NOW + 605,
  });
  const sent = await db().getFaucetClaim(base.address);
  assert.equal(sent?.status, "SENT");
  assert.equal(sent?.transactionId, "faucet-loan");
  const cooldown = await db().reserveFaucetClaim({ ...base, claimedAt: NOW + 10 });
  assert.equal(cooldown.kind, "cooldown");
  assert.ok((await db().listFaucetClaims()).some((claim) => claim.address === base.address));
});
