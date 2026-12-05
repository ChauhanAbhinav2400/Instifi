import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

/**
 * Drizzle type source for the schema in plan `30a-data-schema.md`.
 *
 * Money and on-chain ids are `numeric(78,0)` and therefore `string` in
 * TypeScript — never `.$type<number>()`. Chain time is `bigint` seconds;
 * ingestion time is `timestamptz`. The migrations in `./migrations` are the
 * execution authority; this file repeats the constraints so the generated types
 * and any future `drizzle-kit` diff stay honest.
 */

const atomic = (name: string) => numeric(name, { precision: 78, scale: 0 });
const chainTime = (name: string) => bigint(name, { mode: "bigint" });
const ingestedAt = (name: string) => timestamp(name, { withTimezone: true }).notNull().defaultNow();
const address = (name: string) => text(name);

const ADDRESS = /^0x[0-9a-f]{40}$/.source;
const HASH = /^0x[0-9a-f]{64}$/.source;

export const schemaMigrations = pgTable(
  "schema_migrations",
  {
    version: text("version").notNull(),
    name: text("name").notNull(),
    checksum: text("checksum").notNull(),
    appliedAt: ingestedAt("applied_at"),
    durationMs: integer("duration_ms").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.version], name: "schema_migrations_pkey" }),
    check("schema_migrations_version_check", sql`${t.version} ~ '^[0-9]{4}$'`),
    check("schema_migrations_duration_check", sql`${t.durationMs} >= 0`),
  ],
);

export const agents = pgTable(
  "agents",
  {
    chainId: integer("chain_id").notNull(),
    agentId: atomic("agent_id").notNull(),
    operatorAddress: address("operator_address").notNull(),
    runtimeAddress: address("runtime_address").notNull(),
    vaultAddress: address("vault_address").notNull(),
    previousRuntime: address("previous_runtime"),
    metadataUri: text("metadata_uri").notNull(),
    metadataHash: text("metadata_hash").notNull(),
    policyHash: text("policy_hash").notNull(),
    ensName: text("ens_name"),
    identityId: atomic("identity_id"),
    status: text("status").notNull().default("PENDING"),
    registeredTxHash: text("registered_tx_hash").notNull(),
    registeredBlock: atomic("registered_block").notNull(),
    updatedBlock: atomic("updated_block").notNull(),
    name: text("name"),
    description: text("description"),
    onboardingId: text("onboarding_id"),
    consentDeadline: chainTime("consent_deadline"),
    registeredAt: chainTime("registered_at"),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    createdAt: ingestedAt("created_at"),
    updatedAt: ingestedAt("updated_at"),
  },
  (t) => [
    primaryKey({ columns: [t.chainId, t.agentId], name: "agents_pkey" }),
    check("agents_operator_check", sql`${t.operatorAddress} ~ '${sql.raw(ADDRESS)}'`),
    check("agents_runtime_check", sql`${t.runtimeAddress} ~ '${sql.raw(ADDRESS)}'`),
    check("agents_vault_check", sql`${t.vaultAddress} ~ '${sql.raw(ADDRESS)}'`),
    check("agents_tx_check", sql`${t.registeredTxHash} ~ '${sql.raw(HASH)}'`),
    check("agents_metadata_hash_check", sql`${t.metadataHash} ~ '${sql.raw(HASH)}'`),
    check("agents_policy_hash_check", sql`${t.policyHash} ~ '${sql.raw(HASH)}'`),
    check("agents_separation_check", sql`${t.runtimeAddress} <> ${t.operatorAddress}`),
    check("agents_runtime_not_vault_check", sql`${t.runtimeAddress} <> ${t.vaultAddress}`),
    check("agents_status_check", sql`${t.status} IN ('PENDING','ACTIVE','PAUSED','RETIRED')`),
    check("agents_identity_check", sql`${t.identityId} IS NULL OR ${t.identityId} > 0`),
    check(
      "agents_metadata_uri_check",
      sql`length(${t.metadataUri}) BETWEEN 1 AND 2048`,
    ),
    uniqueIndex("agents_runtime_key").on(t.chainId, t.runtimeAddress),
    index("agents_status_idx").on(t.chainId, t.status, t.updatedBlock.desc()),
    index("agents_operator_idx").on(t.chainId, t.operatorAddress),
  ],
);

export const requests = pgTable(
  "requests",
  {
    chainId: integer("chain_id").notNull(),
    requestId: atomic("request_id").notNull(),
    borrower: address("borrower").notNull(),
    principal: atomic("principal").notNull(),
    months: integer("months").notNull(),
    maxAprBps: integer("max_apr_bps").notNull(),
    maxEmi: atomic("max_emi").notNull(),
    maxCollateral: atomic("max_collateral").notNull(),
    termsHash: text("terms_hash").notNull(),
    status: text("status").notNull().default("OPEN"),
    expiresAt: chainTime("expires_at").notNull(),
    loanId: atomic("loan_id"),
    createdTxHash: text("created_tx_hash").notNull(),
    createdBlock: atomic("created_block").notNull(),
    createdLogIndex: integer("created_log_index").notNull(),
    updatedBlock: atomic("updated_block").notNull(),
    marketplace: address("marketplace").notNull().default("0x0000000000000000000000000000000000000000"),
    loanToken: address("loan_token").notNull().default("0x0000000000000000000000000000000000000000"),
    collateralToken: address("collateral_token").notNull().default("0x0000000000000000000000000000000000000000"),
    chainCreatedAt: chainTime("chain_created_at").notNull().default(sql`0`),
    createdAt: ingestedAt("created_at"),
    updatedAt: ingestedAt("updated_at"),
  },
  (t) => [
    primaryKey({ columns: [t.chainId, t.requestId], name: "requests_pkey" }),
    check("requests_borrower_check", sql`${t.borrower} ~ '${sql.raw(ADDRESS)}'`),
    check("requests_terms_hash_check", sql`${t.termsHash} ~ '${sql.raw(HASH)}'`),
    check("requests_tx_check", sql`${t.createdTxHash} ~ '${sql.raw(HASH)}'`),
    check("requests_principal_check", sql`${t.principal} > 0`),
    check("requests_months_check", sql`${t.months} BETWEEN 1 AND 120`),
    check("requests_apr_check", sql`${t.maxAprBps} BETWEEN 0 AND 100000`),
    check("requests_emi_check", sql`${t.maxEmi} > 0`),
    check("requests_collateral_check", sql`${t.maxCollateral} > 0`),
    check("requests_expiry_check", sql`${t.expiresAt} > 0`),
    check("requests_status_check", sql`${t.status} IN ('OPEN','ACCEPTED','CANCELLED','EXPIRED')`),
    check("requests_loan_check", sql`${t.loanId} IS NULL OR ${t.loanId} > 0`),
    index("requests_market_idx").on(t.chainId, t.status, t.expiresAt),
    index("requests_borrower_idx").on(t.chainId, t.borrower, t.createdBlock.desc()),
    uniqueIndex("requests_loan_key")
      .on(t.chainId, t.loanId)
      .where(sql`loan_id IS NOT NULL`),
  ],
);

export const offers = pgTable(
  "offers",
  {
    chainId: integer("chain_id").notNull(),
    offerId: atomic("offer_id").notNull(),
    requestId: atomic("request_id").notNull(),
    agentId: atomic("agent_id").notNull(),
    vaultAddress: address("vault_address").notNull(),
    principal: atomic("principal").notNull(),
    aprBps: integer("apr_bps").notNull(),
    emi: atomic("emi").notNull(),
    total: atomic("total").notNull(),
    collateral: atomic("collateral").notNull(),
    termsHash: text("terms_hash").notNull(),
    status: text("status").notNull().default("RESERVED"),
    expiresAt: chainTime("expires_at").notNull(),
    replacedByOfferId: atomic("replaced_by_offer_id"),
    txHash: text("tx_hash").notNull(),
    blockNumber: atomic("block_number").notNull(),
    logIndex: integer("log_index").notNull(),
    updatedBlock: atomic("updated_block").notNull(),
    agentAddress: address("agent_address").notNull().default("0x0000000000000000000000000000000000000000"),
    installmentCount: integer("installment_count").notNull().default(1),
    finalInstallment: atomic("final_installment").notNull().default(sql`0`),
    chainCreatedAt: chainTime("chain_created_at").notNull().default(sql`0`),
    createdAt: ingestedAt("created_at"),
    updatedAt: ingestedAt("updated_at"),
  },
  (t) => [
    primaryKey({ columns: [t.chainId, t.offerId], name: "offers_pkey" }),
    foreignKey({
      columns: [t.chainId, t.requestId],
      foreignColumns: [requests.chainId, requests.requestId],
      name: "offers_request_fkey",
    }),
    foreignKey({
      columns: [t.chainId, t.agentId],
      foreignColumns: [agents.chainId, agents.agentId],
      name: "offers_agent_fkey",
    }),
    check("offers_vault_check", sql`${t.vaultAddress} ~ '${sql.raw(ADDRESS)}'`),
    check("offers_terms_hash_check", sql`${t.termsHash} ~ '${sql.raw(HASH)}'`),
    check("offers_tx_check", sql`${t.txHash} ~ '${sql.raw(HASH)}'`),
    check("offers_principal_check", sql`${t.principal} > 0`),
    check("offers_apr_check", sql`${t.aprBps} BETWEEN 0 AND 100000`),
    check("offers_amounts_check", sql`${t.emi} > 0 AND ${t.total} > 0 AND ${t.collateral} > 0`),
    check("offers_total_check", sql`${t.total} >= ${t.principal}`),
    check("offers_expiry_check", sql`${t.expiresAt} > 0`),
    check(
      "offers_status_check",
      sql`${t.status} IN ('RESERVED','ACCEPTED','CANCELLED','REJECTED','EXPIRED','RELEASED','REPLACED')`,
    ),
    uniqueIndex("offers_active_per_agent_key")
      .on(t.chainId, t.requestId, t.agentId)
      .where(sql`status IN ('RESERVED','ACCEPTED')`),
    index("offers_request_idx").on(t.chainId, t.requestId, t.status),
    index("offers_agent_idx").on(t.chainId, t.agentId, t.status, t.updatedBlock.desc()),
    index("offers_expiry_idx")
      .on(t.chainId, t.expiresAt)
      .where(sql`status = 'RESERVED'`),
  ],
);

export const loans = pgTable(
  "loans",
  {
    chainId: integer("chain_id").notNull(),
    loanId: atomic("loan_id").notNull(),
    requestId: atomic("request_id").notNull(),
    offerId: atomic("offer_id").notNull(),
    agentId: atomic("agent_id").notNull(),
    borrower: address("borrower").notNull(),
    vaultAddress: address("vault_address").notNull(),
    principal: atomic("principal").notNull(),
    aprBps: integer("apr_bps").notNull(),
    emi: atomic("emi").notNull(),
    total: atomic("total").notNull(),
    collateral: atomic("collateral").notNull(),
    installmentCount: integer("installment_count").notNull(),
    principalPaid: atomic("principal_paid").notNull().default("0"),
    interestPaid: atomic("interest_paid").notNull().default("0"),
    paidTotal: atomic("paid_total").notNull().default("0"),
    paidCount: integer("paid_count").notNull().default(0),
    recovery: atomic("recovery").notNull().default("0"),
    badDebt: atomic("bad_debt").notNull().default("0"),
    status: text("status").notNull().default("ACTIVE"),
    startedAt: chainTime("started_at").notNull(),
    nextDueAt: chainTime("next_due_at").notNull(),
    defaultedAt: chainTime("defaulted_at"),
    liquidatedAt: chainTime("liquidated_at"),
    createdTxHash: text("created_tx_hash").notNull(),
    createdBlock: atomic("created_block").notNull(),
    updatedBlock: atomic("updated_block").notNull(),
    loanToken: address("loan_token").notNull().default("0x0000000000000000000000000000000000000000"),
    collateralToken: address("collateral_token").notNull().default("0x0000000000000000000000000000000000000000"),
    finalInstallment: atomic("final_installment").notNull().default(sql`0`),
    graceSeconds: chainTime("grace_seconds").notNull().default(sql`0`),
    amountDue: atomic("amount_due").notNull().default(sql`0`),
    payments: jsonb("payments").notNull().default(sql`'[]'::jsonb`),
    recoveredPrincipal: atomic("recovered_principal"),
    recoveredInterest: atomic("recovered_interest"),
    liquidationTxHash: text("liquidation_tx_hash"),
    createdAt: ingestedAt("created_at"),
    updatedAt: ingestedAt("updated_at"),
  },
  (t) => [
    primaryKey({ columns: [t.chainId, t.loanId], name: "loans_pkey" }),
    foreignKey({
      columns: [t.chainId, t.requestId],
      foreignColumns: [requests.chainId, requests.requestId],
      name: "loans_request_fkey",
    }),
    foreignKey({
      columns: [t.chainId, t.offerId],
      foreignColumns: [offers.chainId, offers.offerId],
      name: "loans_offer_fkey",
    }),
    foreignKey({
      columns: [t.chainId, t.agentId],
      foreignColumns: [agents.chainId, agents.agentId],
      name: "loans_agent_fkey",
    }),
    unique("loans_request_key").on(t.chainId, t.requestId),
    unique("loans_offer_key").on(t.chainId, t.offerId),
    check("loans_borrower_check", sql`${t.borrower} ~ '${sql.raw(ADDRESS)}'`),
    check("loans_vault_check", sql`${t.vaultAddress} ~ '${sql.raw(ADDRESS)}'`),
    check("loans_tx_check", sql`${t.createdTxHash} ~ '${sql.raw(HASH)}'`),
    check(
      "loans_amounts_check",
      sql`${t.principal} > 0 AND ${t.total} > 0 AND ${t.collateral} > 0`,
    ),
    check("loans_total_check", sql`${t.total} >= ${t.principal}`),
    check("loans_count_check", sql`${t.installmentCount} BETWEEN 1 AND 120`),
    check(
      "loans_paid_count_check",
      sql`${t.paidCount} BETWEEN 0 AND ${t.installmentCount}`,
    ),
    check(
      "loans_principal_paid_check",
      sql`${t.principalPaid} BETWEEN 0 AND ${t.principal}`,
    ),
    check("loans_paid_total_check", sql`${t.paidTotal} BETWEEN 0 AND ${t.total}`),
    check("loans_interest_paid_check", sql`${t.interestPaid} BETWEEN 0 AND ${t.total}`),
    check("loans_recovery_check", sql`${t.recovery} >= 0 AND ${t.badDebt} >= 0`),
    check(
      "loans_status_check",
      sql`${t.status} IN ('ACTIVE','REPAID','DEFAULTED','LIQUIDATED')`,
    ),
    check(
      "loans_repaid_principal_check",
      sql`${t.status} <> 'REPAID' OR ${t.principalPaid} = ${t.principal}`,
    ),
    check(
      "loans_repaid_total_check",
      sql`${t.status} <> 'REPAID' OR ${t.paidTotal} = ${t.total}`,
    ),
    check(
      "loans_liquidation_identity_check",
      sql`${t.status} <> 'LIQUIDATED' OR ${t.recovery} + ${t.badDebt} = ${t.total} - ${t.paidTotal}`,
    ),
    index("loans_status_idx").on(t.chainId, t.status, t.nextDueAt),
    index("loans_borrower_idx").on(t.chainId, t.borrower, t.startedAt.desc()),
    index("loans_agent_idx").on(t.chainId, t.agentId, t.startedAt.desc()),
  ],
);

export const installments = pgTable(
  "installments",
  {
    chainId: integer("chain_id").notNull(),
    loanId: atomic("loan_id").notNull(),
    installmentIndex: integer("installment_index").notNull(),
    principalDue: atomic("principal_due").notNull(),
    interestDue: atomic("interest_due").notNull(),
    amountDue: atomic("amount_due").notNull(),
    amountPaid: atomic("amount_paid").notNull().default("0"),
    dueAt: chainTime("due_at").notNull(),
    paidAt: chainTime("paid_at"),
    txHash: text("tx_hash"),
    updatedBlock: atomic("updated_block").notNull(),
    graceEndsAt: chainTime("grace_ends_at").notNull().default(sql`0`),
    status: text("status").notNull().default("UPCOMING"),
  },
  (t) => [
    primaryKey({
      columns: [t.chainId, t.loanId, t.installmentIndex],
      name: "installments_pkey",
    }),
    foreignKey({
      columns: [t.chainId, t.loanId],
      foreignColumns: [loans.chainId, loans.loanId],
      name: "installments_loan_fkey",
    }).onDelete("cascade"),
    check("installments_index_check", sql`${t.installmentIndex} >= 1`),
    check("installments_principal_check", sql`${t.principalDue} >= 0`),
    check("installments_interest_check", sql`${t.interestDue} >= 0`),
    check("installments_sum_check", sql`${t.amountDue} = ${t.principalDue} + ${t.interestDue}`),
    check("installments_paid_check", sql`${t.amountPaid} BETWEEN 0 AND ${t.amountDue}`),
    check("installments_due_check", sql`${t.dueAt} > 0`),
    check("installments_tx_check", sql`${t.txHash} IS NULL OR ${t.txHash} ~ '${sql.raw(HASH)}'`),
    check("installments_paid_at_check", sql`${t.paidAt} IS NULL OR ${t.paidAt} > 0`),
    index("installments_unpaid_due_idx")
      .on(t.chainId, t.dueAt)
      .where(sql`paid_at IS NULL`),
    index("installments_loan_idx").on(t.chainId, t.loanId),
  ],
);

export const chainEvents = pgTable(
  "chain_events",
  {
    chainId: integer("chain_id").notNull(),
    txHash: text("tx_hash").notNull(),
    logIndex: integer("log_index").notNull(),
    blockNumber: atomic("block_number").notNull(),
    blockHash: text("block_hash").notNull(),
    blockTime: chainTime("block_time").notNull(),
    contractAddress: address("contract_address").notNull(),
    eventName: text("event_name").notNull(),
    topic0: text("topic0").notNull(),
    payload: jsonb("payload").notNull(),
    ingestedAt: ingestedAt("ingested_at"),
  },
  (t) => [
    primaryKey({ columns: [t.chainId, t.txHash, t.logIndex], name: "chain_events_pkey" }),
    check("chain_events_tx_check", sql`${t.txHash} ~ '${sql.raw(HASH)}'`),
    check("chain_events_block_hash_check", sql`${t.blockHash} ~ '${sql.raw(HASH)}'`),
    check("chain_events_address_check", sql`${t.contractAddress} ~ '${sql.raw(ADDRESS)}'`),
    check("chain_events_topic_check", sql`${t.topic0} ~ '${sql.raw(HASH)}'`),
    check("chain_events_log_index_check", sql`${t.logIndex} >= 0`),
    check("chain_events_block_check", sql`${t.blockNumber} >= 0`),
    check("chain_events_time_check", sql`${t.blockTime} > 0`),
    check("chain_events_payload_check", sql`jsonb_typeof(${t.payload}) = 'object'`),
    index("chain_events_block_idx").on(t.chainId, t.blockNumber),
    index("chain_events_name_idx").on(t.chainId, t.eventName, t.blockNumber),
  ],
);

export const indexerCursors = pgTable(
  "indexer_cursors",
  {
    chainId: integer("chain_id").notNull(),
    stream: text("stream").notNull(),
    blockNumber: atomic("block_number").notNull().default("0"),
    blockHash: text("block_hash"),
    finalizedBlock: atomic("finalized_block").notNull().default("0"),
    status: text("status").notNull().default("OK"),
    lastError: text("last_error"),
    updatedAt: ingestedAt("updated_at"),
  },
  (t) => [
    primaryKey({ columns: [t.chainId, t.stream], name: "indexer_cursors_pkey" }),
    check("indexer_cursors_stream_check", sql`${t.stream} IN ('logs')`),
    check("indexer_cursors_block_check", sql`${t.blockNumber} >= 0`),
    check("indexer_cursors_finalized_check", sql`${t.finalizedBlock} >= 0`),
    check(
      "indexer_cursors_hash_check",
      sql`${t.blockHash} IS NULL OR ${t.blockHash} ~ '${sql.raw(HASH)}'`,
    ),
    check(
      "indexer_cursors_status_check",
      sql`${t.status} IN ('OK','DEGRADED','STALLED')`,
    ),
  ],
);

export const onboardingRecords = pgTable(
  "onboarding_records",
  {
    id: text("id").notNull(),
    chainId: integer("chain_id").notNull(),
    status: text("status").notNull().default("INVITED"),
    registry: address("registry").notNull(),
    operatorAddress: address("operator_address").notNull(),
    runtimeAddress: address("runtime_address").notNull(),
    vault: address("vault").notNull().default("0x0000000000000000000000000000000000000000"),
    profile: jsonb("profile").notNull(),
    metadataUri: text("metadata_uri").notNull(),
    metadataHash: text("metadata_hash").notNull(),
    policyHash: text("policy_hash").notNull(),
    deadline: chainTime("deadline").notNull(),
    expiresAt: chainTime("expires_at").notNull().default(sql`0`),
    digest: text("digest"),
    consentSignature: text("consent_signature"),
    agentId: atomic("agent_id"),
    txHash: text("tx_hash"),
    hashTxHash: text("hash_tx_hash"),
    cancelledAt: chainTime("cancelled_at"),
    registeredAt: chainTime("registered_at"),
    createdAt: ingestedAt("created_at"),
    updatedAt: ingestedAt("updated_at"),
  },
  (t) => [
    primaryKey({ columns: [t.id], name: "onboarding_records_pkey" }),
    check("onboarding_records_id_check", sql`${t.id} ~ '^[a-f0-9]{32}$'`),
    foreignKey({
      columns: [t.chainId, t.agentId],
      foreignColumns: [agents.chainId, agents.agentId],
      name: "onboarding_records_agent_fkey",
    }),
    check("onboarding_records_registry_check", sql`${t.registry} ~ '${sql.raw(ADDRESS)}'`),
    check(
      "onboarding_records_operator_check",
      sql`${t.operatorAddress} ~ '${sql.raw(ADDRESS)}'`,
    ),
    check(
      "onboarding_records_runtime_check",
      sql`${t.runtimeAddress} ~ '${sql.raw(ADDRESS)}'`,
    ),
    check(
      "onboarding_records_metadata_hash_check",
      sql`${t.metadataHash} ~ '${sql.raw(HASH)}'`,
    ),
    check(
      "onboarding_records_policy_hash_check",
      sql`${t.policyHash} ~ '${sql.raw(HASH)}'`,
    ),
    check("onboarding_records_profile_check", sql`jsonb_typeof(${t.profile}) = 'object'`),
    check("onboarding_records_deadline_check", sql`${t.deadline} > 0`),
    check(
      "onboarding_records_status_check",
      sql`${t.status} IN ('INVITED','JOINED','CONSENTED','REGISTERED','EXPIRED','CANCELLED')`,
    ),
    check(
      "onboarding_records_separation_check",
      sql`${t.runtimeAddress} <> ${t.operatorAddress}`,
    ),
    check(
      "onboarding_records_registered_agent_check",
      sql`${t.status} <> 'REGISTERED' OR ${t.agentId} IS NOT NULL`,
    ),
    check(
      "onboarding_records_consent_check",
      sql`${t.status} NOT IN ('CONSENTED','REGISTERED') OR ${t.consentSignature} IS NOT NULL`,
    ),
    uniqueIndex("onboarding_records_active_runtime_key")
      .on(t.chainId, t.runtimeAddress)
      .where(sql`status IN ('INVITED','JOINED','CONSENTED')`),
    index("onboarding_records_deadline_idx").on(t.chainId, t.status, t.deadline),
    uniqueIndex("onboarding_records_agent_key")
      .on(t.chainId, t.agentId)
      .where(sql`agent_id IS NOT NULL`),
  ],
);

export const decisions = pgTable(
  "decisions",
  {
    id: text("id").notNull(),
    chainId: integer("chain_id").notNull(),
    agentId: atomic("agent_id").notNull(),
    runtimeAddress: address("runtime_address").notNull(),
    signer: address("signer").notNull(),
    decisionKind: text("decision_kind").notNull(),
    requestId: atomic("request_id"),
    offerId: atomic("offer_id"),
    payload: jsonb("payload").notNull(),
    payloadHash: text("payload_hash").notNull(),
    signature: text("signature").notNull(),
    signatureHash: text("signature_hash").notNull().default("0x0000000000000000000000000000000000000000000000000000000000000000"),
    source: text("source").notNull().default("API"),
    decidedAt: chainTime("decided_at").notNull(),
    verified: boolean("verified").notNull().default(true),
    hcsTopicId: text("hcs_topic_id"),
    hcsSequence: atomic("hcs_sequence"),
    hcsConsensusTimestamp: text("hcs_consensus_timestamp"),
    receivedAt: ingestedAt("received_at"),
  },
  (t) => [
    primaryKey({ columns: [t.id], name: "decisions_pkey" }),
    foreignKey({
      columns: [t.chainId, t.agentId],
      foreignColumns: [agents.chainId, agents.agentId],
      name: "decisions_agent_fkey",
    }),
    check("decisions_id_check", sql`${t.id} ~ '^[a-f0-9]{64}$'`),
    check("decisions_runtime_check", sql`${t.runtimeAddress} ~ '${sql.raw(ADDRESS)}'`),
    check("decisions_signer_check", sql`${t.signer} ~ '${sql.raw(ADDRESS)}'`),
    check("decisions_signer_is_runtime_check", sql`${t.signer} = ${t.runtimeAddress}`),
    check("decisions_payload_hash_check", sql`${t.payloadHash} ~ '${sql.raw(HASH)}'`),
    check("decisions_signature_check", sql`${t.signature} ~ '^0x[0-9a-f]{130}$'`),
    check("decisions_payload_check", sql`jsonb_typeof(${t.payload}) = 'object'`),
    check(
      "decisions_kind_check",
      sql`${t.decisionKind} IN ('OFFER_SUBMIT','OFFER_REPLACE','OFFER_CANCEL','HOLD','EXIT')`,
    ),
    check(
      "decisions_request_check",
      sql`${t.decisionKind} NOT IN ('OFFER_SUBMIT','OFFER_REPLACE','OFFER_CANCEL') OR ${t.requestId} IS NOT NULL`,
    ),
    check(
      "decisions_offer_check",
      sql`${t.decisionKind} NOT IN ('OFFER_REPLACE','OFFER_CANCEL') OR ${t.offerId} IS NOT NULL`,
    ),
    check("decisions_time_check", sql`${t.decidedAt} > 0`),
    uniqueIndex("decisions_replay_key").on(t.chainId, t.signer, t.payloadHash),
    index("decisions_agent_idx").on(t.chainId, t.agentId, t.decidedAt.desc()),
    index("decisions_request_idx").on(t.chainId, t.requestId, t.decidedAt.desc()),
    index("decisions_hcs_idx")
      .on(t.chainId, t.hcsSequence)
      .where(sql`hcs_sequence IS NOT NULL`),
  ],
);

export const hcsMessages = pgTable(
  "hcs_messages",
  {
    chainId: integer("chain_id").notNull(),
    topicId: text("topic_id").notNull(),
    sequenceNumber: atomic("sequence_number").notNull(),
    topicKind: text("topic_kind").notNull(),
    consensusTimestamp: text("consensus_timestamp").notNull(),
    messageType: text("message_type"),
    messageHash: text("message_hash").notNull(),
    payer: text("payer"),
    payload: jsonb("payload").notNull(),
    isChunked: boolean("is_chunked").notNull().default(false),
    ingestedAt: ingestedAt("ingested_at"),
  },
  (t) => [
    primaryKey({
      columns: [t.chainId, t.topicId, t.sequenceNumber],
      name: "hcs_messages_pkey",
    }),
    check(
      "hcs_messages_topic_kind_check",
      sql`${t.topicKind} IN ('market','decisions','economics')`,
    ),
    check("hcs_messages_sequence_check", sql`${t.sequenceNumber} > 0`),
    check(
      "hcs_messages_timestamp_check",
      sql`${t.consensusTimestamp} ~ '^[0-9]{10}\\.[0-9]{9}$'`,
    ),
    check("hcs_messages_hash_check", sql`${t.messageHash} ~ '${sql.raw(HASH)}'`),
    check("hcs_messages_payload_check", sql`jsonb_typeof(${t.payload}) = 'object'`),
    uniqueIndex("hcs_messages_consensus_key").on(
      t.chainId,
      t.topicId,
      t.consensusTimestamp,
    ),
    index("hcs_messages_feed_idx").on(t.chainId, t.topicKind, t.sequenceNumber.desc()),
  ],
);

export const hcsMirrorCursors = pgTable(
  "hcs_mirror_cursors",
  {
    chainId: integer("chain_id").notNull(),
    topicId: text("topic_id").notNull(),
    topicKind: text("topic_kind").notNull(),
    sequenceNumber: atomic("sequence_number").notNull().default("0"),
    consensusTimestamp: text("consensus_timestamp"),
    status: text("status").notNull().default("OK"),
    lastError: text("last_error"),
    updatedAt: ingestedAt("updated_at"),
  },
  (t) => [
    primaryKey({ columns: [t.chainId, t.topicId], name: "hcs_mirror_cursors_pkey" }),
    check(
      "hcs_mirror_cursors_kind_check",
      sql`${t.topicKind} IN ('market','decisions','economics')`,
    ),
    check("hcs_mirror_cursors_sequence_check", sql`${t.sequenceNumber} >= 0`),
    check(
      "hcs_mirror_cursors_status_check",
      sql`${t.status} IN ('OK','DEGRADED','GAP')`,
    ),
  ],
);

export const outbox = pgTable(
  "outbox",
  {
    id: bigserial("id", { mode: "number" }).notNull(),
    chainId: integer("chain_id").notNull(),
    kind: text("kind").notNull(),
    dedupeKey: text("dedupe_key").notNull(),
    topicId: text("topic_id"),
    payload: jsonb("payload").notNull(),
    status: text("status").notNull().default("PENDING"),
    attempts: integer("attempts").notNull().default(0),
    availableAt: ingestedAt("available_at"),
    leaseOwner: text("lease_owner"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    transactionId: text("transaction_id"),
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    lastError: text("last_error"),
    createdAt: ingestedAt("created_at"),
    updatedAt: ingestedAt("updated_at"),
  },
  (t) => [
    primaryKey({ columns: [t.id], name: "outbox_pkey" }),
    unique("outbox_dedupe_key").on(t.kind, t.dedupeKey),
    check(
      "outbox_kind_check",
      sql`${t.kind} IN ('HCS_MARKET','HCS_DECISION','HCS_ECONOMICS')`,
    ),
    check(
      "outbox_status_check",
      sql`${t.status} IN ('PENDING','LEASED','SUBMITTED','CONFIRMED','DEAD')`,
    ),
    check("outbox_attempts_check", sql`${t.attempts} >= 0`),
    check("outbox_payload_check", sql`jsonb_typeof(${t.payload}) = 'object'`),
    check(
      "outbox_lease_check",
      sql`(${t.status} = 'LEASED' AND ${t.leaseOwner} IS NOT NULL AND ${t.leaseExpiresAt} IS NOT NULL) OR ${t.status} <> 'LEASED'`,
    ),
    check(
      "outbox_submitted_check",
      sql`${t.status} NOT IN ('SUBMITTED','CONFIRMED') OR ${t.transactionId} IS NOT NULL`,
    ),
    index("outbox_ready_idx")
      .on(t.availableAt, t.id)
      .where(sql`status = 'PENDING'`),
    index("outbox_lease_expiry_idx")
      .on(t.leaseExpiresAt)
      .where(sql`status = 'LEASED'`),
    index("outbox_dead_idx")
      .on(t.updatedAt.desc())
      .where(sql`status = 'DEAD'`),
    index("outbox_chain_idx").on(t.chainId, t.createdAt.desc()),
  ],
);

export const vaultSnapshots = pgTable(
  "vault_snapshots",
  {
    chainId: integer("chain_id").notNull(),
    vaultAddress: address("vault_address").notNull(),
    blockNumber: atomic("block_number").notNull(),
    logIndex: integer("log_index").notNull(),
    agentId: atomic("agent_id"),
    eventName: text("event_name").notNull(),
    availableLiquidity: atomic("available_liquidity").notNull(),
    totalReserved: atomic("total_reserved").notNull(),
    totalDisbursed: atomic("total_disbursed").notNull(),
    principalRepaid: atomic("principal_repaid").notNull(),
    interestReceived: atomic("interest_received").notNull(),
    totalDeposits: atomic("total_deposits").notNull(),
    totalWithdrawals: atomic("total_withdrawals").notNull(),
    capturedAt: ingestedAt("captured_at"),
  },
  (t) => [
    primaryKey({
      columns: [t.chainId, t.vaultAddress, t.blockNumber, t.logIndex],
      name: "vault_snapshots_pkey",
    }),
    foreignKey({
      columns: [t.chainId, t.agentId],
      foreignColumns: [agents.chainId, agents.agentId],
      name: "vault_snapshots_agent_fkey",
    }),
    check("vault_snapshots_address_check", sql`${t.vaultAddress} ~ '${sql.raw(ADDRESS)}'`),
    check(
      "vault_snapshots_values_check",
      sql`${t.availableLiquidity} >= 0 AND ${t.totalReserved} >= 0 AND ${t.totalDisbursed} >= 0 AND ${t.principalRepaid} >= 0 AND ${t.interestReceived} >= 0 AND ${t.totalDeposits} >= 0 AND ${t.totalWithdrawals} >= 0`,
    ),
    check("vault_snapshots_log_check", sql`${t.logIndex} >= 0`),
    index("vault_snapshots_latest_idx").on(
      t.chainId,
      t.vaultAddress,
      t.blockNumber.desc(),
      t.logIndex.desc(),
    ),
  ],
);

export const identitySnapshots = pgTable(
  "identity_snapshots",
  {
    chainId: integer("chain_id").notNull(),
    subjectAddress: address("subject_address").notNull(),
    subjectKind: text("subject_kind").notNull(),
    sourceBlock: atomic("source_block").notNull(),
    ensName: text("ens_name"),
    ensResolver: text("ens_resolver"),
    ensOwner: text("ens_owner"),
    identityId: atomic("identity_id"),
    identityRegistry: text("identity_registry"),
    verificationState: text("verification_state").notNull(),
    evidence: jsonb("evidence").notNull().default(sql`'{}'::jsonb`),
    capturedAt: ingestedAt("captured_at"),
  },
  (t) => [
    primaryKey({
      columns: [t.chainId, t.subjectAddress, t.sourceBlock],
      name: "identity_snapshots_pkey",
    }),
    check("identity_snapshots_address_check", sql`${t.subjectAddress} ~ '${sql.raw(ADDRESS)}'`),
    check("identity_snapshots_kind_check", sql`${t.subjectKind} IN ('AGENT','OPERATOR')`),
    check(
      "identity_snapshots_state_check",
      sql`${t.verificationState} IN ('NOT_CONFIGURED','UNVERIFIED','VERIFIED','FAILED')`,
    ),
    check("identity_snapshots_evidence_check", sql`jsonb_typeof(${t.evidence}) = 'object'`),
    check("identity_snapshots_source_check", sql`${t.sourceBlock} >= 0`),
    index("identity_snapshots_latest_idx").on(
      t.chainId,
      t.subjectAddress,
      t.sourceBlock.desc(),
    ),
  ],
);

export const economicsReceipts = pgTable(
  "economics_receipts",
  {
    id: text("id").notNull(),
    chainId: integer("chain_id"),
    account: address("account").notNull(),
    counterparty: text("counterparty"),
    direction: text("direction").notNull(),
    category: text("category").notNull(),
    classification: text("classification").notNull().default("UNCLASSIFIED"),
    asset: text("asset").notNull(),
    amountAtomic: atomic("amount_atomic").notNull(),
    transactionId: text("transaction_id"),
    eventIndex: integer("event_index").notNull().default(0),
    status: text("status").notNull().default("PENDING"),
    isVerified: boolean("is_verified").notNull().default(false),
    independenceEvidence: text("independence_evidence"),
    occurredAt: chainTime("occurred_at").notNull(),
    payload: jsonb("payload").notNull().default(sql`'{}'::jsonb`),
    createdAt: ingestedAt("created_at"),
  },
  (t) => [
    primaryKey({ columns: [t.id], name: "economics_receipts_pkey" }),
    check("economics_receipts_direction_check", sql`${t.direction} IN ('IN','OUT')`),
    check(
      "economics_receipts_category_check",
      sql`${t.category} IN ('REPORT_REVENUE','PAID_INPUT','BUDGET','FEE','INTEREST','LIQUIDATION_RECOVERY','OTHER')`,
    ),
    check(
      "economics_receipts_classification_check",
      sql`${t.classification} IN ('EXTERNAL','INTERNAL','UNCLASSIFIED')`,
    ),
    check(
      "economics_receipts_status_check",
      sql`${t.status} IN ('PENDING','SETTLED','FAILED')`,
    ),
    check("economics_receipts_amount_check", sql`${t.amountAtomic} >= 0`),
    check("economics_receipts_event_check", sql`${t.eventIndex} >= 0`),
    check("economics_receipts_time_check", sql`${t.occurredAt} > 0`),
    check("economics_receipts_payload_check", sql`jsonb_typeof(${t.payload}) = 'object'`),
    check(
      "economics_receipts_verified_check",
      sql`NOT ${t.isVerified} OR ${t.independenceEvidence} IS NOT NULL`,
    ),
    uniqueIndex("economics_receipts_chain_tx_key")
      .on(t.chainId, t.transactionId, t.eventIndex)
      .where(sql`transaction_id IS NOT NULL`),
    index("economics_receipts_summary_idx").on(
      t.chainId,
      t.category,
      t.classification,
      t.asset,
    ),
    index("economics_receipts_recent_idx").on(t.chainId, t.occurredAt.desc()),
  ],
);

export const faucetClaims = pgTable(
  "faucet_claims",
  {
    id: uuid("id").notNull().defaultRandom(),
    chainId: integer("chain_id").notNull(),
    account: address("account").notNull(),
    tokenAddress: address("token_address").notNull(),
    amountAtomic: atomic("amount_atomic").notNull(),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    status: text("status").notNull().default("PENDING"),
    idempotencyKey: text("idempotency_key"),
    txHash: text("tx_hash"),
    errorCode: text("error_code"),
    claimedAt: chainTime("claimed_at").notNull().default(sql`0`),
    transactionId: text("transaction_id"),
    collateralTransactionId: text("collateral_transaction_id"),
    cooldownEndsAt: chainTime("cooldown_ends_at").notNull().default(sql`0`),
    requestedAt: ingestedAt("requested_at"),
    sentAt: timestamp("sent_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.id], name: "faucet_claims_pkey" }),
    unique("faucet_claims_window_key").on(
      t.chainId,
      t.account,
      t.tokenAddress,
      t.windowStart,
    ),
    unique("faucet_claims_idempotency_key").on(t.idempotencyKey),
    check("faucet_claims_account_check", sql`${t.account} ~ '${sql.raw(ADDRESS)}'`),
    check("faucet_claims_token_check", sql`${t.tokenAddress} ~ '${sql.raw(ADDRESS)}'`),
    check("faucet_claims_amount_check", sql`${t.amountAtomic} > 0`),
    check("faucet_claims_status_check", sql`${t.status} IN ('PENDING','SENT','FAILED')`),
    check(
      "faucet_claims_tx_check",
      sql`${t.txHash} IS NULL OR ${t.txHash} ~ '${sql.raw(HASH)}'`,
    ),
    check(
      "faucet_claims_sent_check",
      sql`${t.status} <> 'SENT' OR (${t.txHash} IS NOT NULL AND ${t.sentAt} IS NOT NULL)`,
    ),
    index("faucet_claims_account_idx").on(t.chainId, t.account, t.requestedAt.desc()),
  ],
);

export const auditRecords = pgTable(
  "audit_records",
  {
    namespace: text("namespace").notNull(),
    kind: text("kind").notNull(),
    id: text("id").notNull(),
    payload: jsonb("payload").notNull(),
    createdAt: ingestedAt("created_at"),
    updatedAt: ingestedAt("updated_at"),
  },
  (t) => [
    primaryKey({ columns: [t.namespace, t.kind, t.id], name: "audit_records_pkey" }),
    check("audit_records_payload_check", sql`jsonb_typeof(${t.payload}) = 'object'`),
    index("audit_records_recent_idx").on(t.namespace, t.kind, t.updatedAt.desc()),
  ],
);

export const schema = {
  schemaMigrations,
  agents,
  requests,
  offers,
  loans,
  installments,
  chainEvents,
  indexerCursors,
  onboardingRecords,
  decisions,
  hcsMessages,
  hcsMirrorCursors,
  outbox,
  vaultSnapshots,
  identitySnapshots,
  economicsReceipts,
  faucetClaims,
  auditRecords,
};