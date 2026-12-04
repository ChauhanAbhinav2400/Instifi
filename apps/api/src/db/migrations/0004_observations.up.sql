-- 0004_observations: vault/identity observations, economics receipts, faucet, audit.

CREATE TABLE IF NOT EXISTS vault_snapshots (
  chain_id integer NOT NULL, vault_address text NOT NULL,
  block_number numeric(78,0) NOT NULL, log_index integer NOT NULL,
  agent_id numeric(78,0), event_name text NOT NULL,
  available_liquidity numeric(78,0) NOT NULL, total_reserved numeric(78,0) NOT NULL,
  total_disbursed numeric(78,0) NOT NULL, principal_repaid numeric(78,0) NOT NULL,
  interest_received numeric(78,0) NOT NULL, total_deposits numeric(78,0) NOT NULL,
  total_withdrawals numeric(78,0) NOT NULL,
  captured_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT vault_snapshots_pkey PRIMARY KEY (chain_id, vault_address, block_number, log_index),
  CONSTRAINT vault_snapshots_agent_fkey FOREIGN KEY (chain_id, agent_id)
    REFERENCES agents (chain_id, agent_id),
  CONSTRAINT vault_snapshots_address_check CHECK (vault_address ~ '^0x[0-9a-f]{40}$'),
  CONSTRAINT vault_snapshots_values_check CHECK (
    available_liquidity >= 0 AND total_reserved >= 0 AND total_disbursed >= 0 AND
    principal_repaid >= 0 AND interest_received >= 0 AND total_deposits >= 0 AND
    total_withdrawals >= 0),
  CONSTRAINT vault_snapshots_log_check CHECK (log_index >= 0)
);
CREATE INDEX IF NOT EXISTS vault_snapshots_latest_idx
  ON vault_snapshots (chain_id, vault_address, block_number DESC, log_index DESC);

CREATE TABLE IF NOT EXISTS identity_snapshots (
  chain_id integer NOT NULL, subject_address text NOT NULL, subject_kind text NOT NULL,
  source_block numeric(78,0) NOT NULL, ens_name text, ens_resolver text, ens_owner text,
  identity_id numeric(78,0), identity_registry text, verification_state text NOT NULL,
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  captured_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT identity_snapshots_pkey PRIMARY KEY (chain_id, subject_address, source_block),
  CONSTRAINT identity_snapshots_address_check CHECK (subject_address ~ '^0x[0-9a-f]{40}$'),
  CONSTRAINT identity_snapshots_kind_check CHECK (subject_kind IN ('AGENT','OPERATOR')),
  CONSTRAINT identity_snapshots_state_check CHECK
    (verification_state IN ('NOT_CONFIGURED','UNVERIFIED','VERIFIED','FAILED')),
  CONSTRAINT identity_snapshots_evidence_check CHECK (jsonb_typeof(evidence) = 'object'),
  CONSTRAINT identity_snapshots_source_check CHECK (source_block >= 0)
);
CREATE INDEX IF NOT EXISTS identity_snapshots_latest_idx
  ON identity_snapshots (chain_id, subject_address, source_block DESC);

CREATE TABLE IF NOT EXISTS economics_receipts (
  id text NOT NULL, chain_id integer, account text NOT NULL, counterparty text,
  direction text NOT NULL, category text NOT NULL,
  classification text NOT NULL DEFAULT 'UNCLASSIFIED', asset text NOT NULL,
  amount_atomic numeric(78,0) NOT NULL, transaction_id text,
  event_index integer NOT NULL DEFAULT 0, status text NOT NULL DEFAULT 'PENDING',
  is_verified boolean NOT NULL DEFAULT false, independence_evidence text,
  occurred_at bigint NOT NULL, payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT economics_receipts_pkey PRIMARY KEY (id),
  CONSTRAINT economics_receipts_direction_check CHECK (direction IN ('IN','OUT')),
  CONSTRAINT economics_receipts_category_check CHECK (category IN
    ('REPORT_REVENUE','PAID_INPUT','BUDGET','FEE','INTEREST','LIQUIDATION_RECOVERY','OTHER')),
  CONSTRAINT economics_receipts_classification_check CHECK
    (classification IN ('EXTERNAL','INTERNAL','UNCLASSIFIED')),
  CONSTRAINT economics_receipts_status_check CHECK (status IN ('PENDING','SETTLED','FAILED')),
  CONSTRAINT economics_receipts_amount_check CHECK (amount_atomic >= 0),
  CONSTRAINT economics_receipts_event_check CHECK (event_index >= 0),
  CONSTRAINT economics_receipts_time_check CHECK (occurred_at > 0),
  CONSTRAINT economics_receipts_payload_check CHECK (jsonb_typeof(payload) = 'object'),
  CONSTRAINT economics_receipts_verified_check CHECK (
    NOT is_verified OR independence_evidence IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS economics_receipts_chain_tx_key
  ON economics_receipts (chain_id, transaction_id, event_index) WHERE transaction_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS economics_receipts_summary_idx
  ON economics_receipts (chain_id, category, classification, asset);
CREATE INDEX IF NOT EXISTS economics_receipts_recent_idx ON economics_receipts (chain_id, occurred_at DESC);

CREATE TABLE IF NOT EXISTS faucet_claims (
  id uuid NOT NULL DEFAULT gen_random_uuid(), chain_id integer NOT NULL,
  account text NOT NULL, token_address text NOT NULL,
  amount_atomic numeric(78,0) NOT NULL, window_start timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'PENDING', idempotency_key text, tx_hash text,
  error_code text, requested_at timestamptz NOT NULL DEFAULT now(), sent_at timestamptz,
  CONSTRAINT faucet_claims_pkey PRIMARY KEY (id),
  CONSTRAINT faucet_claims_window_key UNIQUE (chain_id, account, token_address, window_start),
  CONSTRAINT faucet_claims_idempotency_key UNIQUE (idempotency_key),
  CONSTRAINT faucet_claims_account_check CHECK (account ~ '^0x[0-9a-f]{40}$'),
  CONSTRAINT faucet_claims_token_check CHECK (token_address ~ '^0x[0-9a-f]{40}$'),
  CONSTRAINT faucet_claims_amount_check CHECK (amount_atomic > 0),
  CONSTRAINT faucet_claims_status_check CHECK (status IN ('PENDING','SENT','FAILED')),
  CONSTRAINT faucet_claims_tx_check CHECK (tx_hash IS NULL OR tx_hash ~ '^0x[0-9a-f]{64}$'),
  CONSTRAINT faucet_claims_sent_check CHECK (
    status <> 'SENT' OR (tx_hash IS NOT NULL AND sent_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS faucet_claims_account_idx ON faucet_claims (chain_id, account, requested_at DESC);

CREATE TABLE IF NOT EXISTS audit_records (
  namespace text NOT NULL, kind text NOT NULL, id text NOT NULL, payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT audit_records_pkey PRIMARY KEY (namespace, kind, id),
  CONSTRAINT audit_records_payload_check CHECK (jsonb_typeof(payload) = 'object')
);
CREATE INDEX IF NOT EXISTS audit_records_recent_idx ON audit_records (namespace, kind, updated_at DESC);