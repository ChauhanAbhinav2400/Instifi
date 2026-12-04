-- 0005_api_store: columns the HTTP API record model needs on the normalized
-- tables. The API stores onboarding invites, chain-derived market rows,
-- decisions and faucet claims; a few API-only fields had no column yet. No new
-- tables are added. Every new column is nullable or has a safe default so the
-- indexer projections and existing rows keep working.

-- onboarding_records: vault and registration bookkeeping.
ALTER TABLE onboarding_records
  ADD COLUMN IF NOT EXISTS vault text NOT NULL
    DEFAULT '0x0000000000000000000000000000000000000000',
  ADD COLUMN IF NOT EXISTS expires_at bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS tx_hash text,
  ADD COLUMN IF NOT EXISTS hash_tx_hash text,
  ADD COLUMN IF NOT EXISTS cancelled_at bigint,
  ADD COLUMN IF NOT EXISTS registered_at bigint;

-- agents: profile text and onboarding linkage. Decision and accounting fields
-- are read from `decisions` and `vault_snapshots` instead of being duplicated.
ALTER TABLE agents
  ADD COLUMN IF NOT EXISTS name text,
  ADD COLUMN IF NOT EXISTS description text,
  ADD COLUMN IF NOT EXISTS onboarding_id text,
  ADD COLUMN IF NOT EXISTS consent_deadline bigint,
  ADD COLUMN IF NOT EXISTS registered_at bigint;

-- requests: market identity and chain creation time.
ALTER TABLE requests
  ADD COLUMN IF NOT EXISTS marketplace text NOT NULL
    DEFAULT '0x0000000000000000000000000000000000000000',
  ADD COLUMN IF NOT EXISTS loan_token text NOT NULL
    DEFAULT '0x0000000000000000000000000000000000000000',
  ADD COLUMN IF NOT EXISTS collateral_token text NOT NULL
    DEFAULT '0x0000000000000000000000000000000000000000',
  ADD COLUMN IF NOT EXISTS chain_created_at bigint NOT NULL DEFAULT 0;

-- offers: the API exposes the registry address, installment count and final
-- installment separately from the on-chain offer tuple.
ALTER TABLE offers
  ADD COLUMN IF NOT EXISTS agent_address text NOT NULL
    DEFAULT '0x0000000000000000000000000000000000000000',
  ADD COLUMN IF NOT EXISTS installment_count integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS final_installment numeric(78, 0) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS chain_created_at bigint NOT NULL DEFAULT 0;

-- loans: asset addresses, final installment, grace window, displayed amount due
-- and the payment log the API returns alongside the schedule.
ALTER TABLE loans
  ADD COLUMN IF NOT EXISTS loan_token text NOT NULL
    DEFAULT '0x0000000000000000000000000000000000000000',
  ADD COLUMN IF NOT EXISTS collateral_token text NOT NULL
    DEFAULT '0x0000000000000000000000000000000000000000',
  ADD COLUMN IF NOT EXISTS final_installment numeric(78, 0) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS grace_seconds bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS amount_due numeric(78, 0) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS payments jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS recovered_principal numeric(78, 0),
  ADD COLUMN IF NOT EXISTS recovered_interest numeric(78, 0),
  ADD COLUMN IF NOT EXISTS liquidation_tx_hash text;

-- installments: the API schedule row carries the derived status and grace end.
ALTER TABLE installments
  ADD COLUMN IF NOT EXISTS grace_ends_at bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'UPCOMING';

-- decisions: idempotency fingerprint and ingest source.
ALTER TABLE decisions
  ADD COLUMN IF NOT EXISTS signature_hash text NOT NULL
    DEFAULT '0x0000000000000000000000000000000000000000000000000000000000000000',
  ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'API',
  ADD COLUMN IF NOT EXISTS hcs_consensus_timestamp text;

-- faucet_claims: the API record uses a business transaction id plus an explicit
-- cooldown window rather than the broadcast tx hash.
ALTER TABLE faucet_claims
  ADD COLUMN IF NOT EXISTS claimed_at bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS transaction_id text,
  ADD COLUMN IF NOT EXISTS collateral_transaction_id text,
  ADD COLUMN IF NOT EXISTS cooldown_ends_at bigint NOT NULL DEFAULT 0;

-- New validation, guarded so the migration is safe to re-run.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'onboarding_records_vault_check'
      AND conrelid = 'onboarding_records'::regclass
  ) THEN
    ALTER TABLE onboarding_records
      ADD CONSTRAINT onboarding_records_vault_check
      CHECK (vault ~ '^0x[0-9a-f]{40}$');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'onboarding_records_expiry_check'
      AND conrelid = 'onboarding_records'::regclass
  ) THEN
    ALTER TABLE onboarding_records
      ADD CONSTRAINT onboarding_records_expiry_check
      CHECK (expires_at >= 0);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'onboarding_records_tx_check'
      AND conrelid = 'onboarding_records'::regclass
  ) THEN
    ALTER TABLE onboarding_records
      ADD CONSTRAINT onboarding_records_tx_check
      CHECK (tx_hash IS NULL OR tx_hash ~ '^0x[0-9a-f]{64}$');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'onboarding_records_hash_tx_check'
      AND conrelid = 'onboarding_records'::regclass
  ) THEN
    ALTER TABLE onboarding_records
      ADD CONSTRAINT onboarding_records_hash_tx_check
      CHECK (hash_tx_hash IS NULL OR hash_tx_hash ~ '^0x[0-9a-f]{64}$');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'installments_status_check'
      AND conrelid = 'installments'::regclass
  ) THEN
    ALTER TABLE installments
      ADD CONSTRAINT installments_status_check
      CHECK (status IN ('PAID','DUE','OVERDUE','UPCOMING'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'loans_payments_check'
      AND conrelid = 'loans'::regclass
  ) THEN
    ALTER TABLE loans
      ADD CONSTRAINT loans_payments_check
      CHECK (jsonb_typeof(payments) = 'array');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'decisions_source_check'
      AND conrelid = 'decisions'::regclass
  ) THEN
    ALTER TABLE decisions
      ADD CONSTRAINT decisions_source_check
      CHECK (source IN ('API','HCS'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'decisions_signature_hash_check'
      AND conrelid = 'decisions'::regclass
  ) THEN
    ALTER TABLE decisions
      ADD CONSTRAINT decisions_signature_hash_check
      CHECK (signature_hash ~ '^0x[0-9a-f]{64}$');
  END IF;
END $$;

-- The HTTP API uses a UUID decision id, while a relay/ingest record may use the
-- 32-byte hash id. Both are opaque and stable; accept either.
ALTER TABLE decisions DROP CONSTRAINT IF EXISTS decisions_id_check;
ALTER TABLE decisions
  ADD CONSTRAINT decisions_id_check
  CHECK (
    id ~ '^[0-9a-f]{64}$'
    OR id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  );

-- The API decision vocabulary is broader than the original relay vocabulary.
ALTER TABLE decisions DROP CONSTRAINT IF EXISTS decisions_kind_check;
ALTER TABLE decisions
  ADD CONSTRAINT decisions_kind_check
  CHECK (decision_kind IN (
    'OFFER_SUBMIT','OFFER_REPLACE','OFFER_CANCEL','HOLD','EXIT',
    'OFFER_SUBMITTED','OFFER_REPLACED','OFFER_CANCELLED','ABSTAINED',
    'GUARD_REJECTED','ACTION_FAILED','POLICY_EXPIRED','ONBOARDED'
  ));
