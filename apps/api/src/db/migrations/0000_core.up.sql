-- 0000_core: agents, requests, offers, loans, installments.
-- Idempotent: every statement is safe to re-run. The ledger still records each
-- version once, so a checksum mismatch fails the run instead of reapplying.

CREATE TABLE IF NOT EXISTS agents (
  chain_id integer NOT NULL, agent_id numeric(78,0) NOT NULL,
  operator_address text NOT NULL, runtime_address text NOT NULL, vault_address text NOT NULL,
  previous_runtime text, metadata_uri text NOT NULL, metadata_hash text NOT NULL,
  policy_hash text NOT NULL, ens_name text, identity_id numeric(78,0),
  status text NOT NULL DEFAULT 'PENDING', registered_tx_hash text NOT NULL,
  registered_block numeric(78,0) NOT NULL, updated_block numeric(78,0) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT agents_pkey PRIMARY KEY (chain_id, agent_id),
  CONSTRAINT agents_operator_check CHECK (operator_address ~ '^0x[0-9a-f]{40}$'),
  CONSTRAINT agents_runtime_check CHECK (runtime_address ~ '^0x[0-9a-f]{40}$'),
  CONSTRAINT agents_vault_check CHECK (vault_address ~ '^0x[0-9a-f]{40}$'),
  CONSTRAINT agents_tx_check CHECK (registered_tx_hash ~ '^0x[0-9a-f]{64}$'),
  CONSTRAINT agents_metadata_hash_check CHECK (metadata_hash ~ '^0x[0-9a-f]{64}$'),
  CONSTRAINT agents_policy_hash_check CHECK (policy_hash ~ '^0x[0-9a-f]{64}$'),
  CONSTRAINT agents_separation_check CHECK (runtime_address <> operator_address),
  CONSTRAINT agents_runtime_not_vault_check CHECK (runtime_address <> vault_address),
  CONSTRAINT agents_status_check CHECK (status IN ('PENDING','ACTIVE','PAUSED','RETIRED')),
  CONSTRAINT agents_identity_check CHECK (identity_id IS NULL OR identity_id > 0),
  CONSTRAINT agents_metadata_uri_check CHECK (length(metadata_uri) BETWEEN 1 AND 2048)
);
CREATE UNIQUE INDEX IF NOT EXISTS agents_runtime_key ON agents (chain_id, runtime_address);
CREATE INDEX IF NOT EXISTS agents_status_idx ON agents (chain_id, status, updated_block DESC);
CREATE INDEX IF NOT EXISTS agents_operator_idx ON agents (chain_id, operator_address);

CREATE TABLE IF NOT EXISTS requests (
  chain_id integer NOT NULL, request_id numeric(78,0) NOT NULL,
  borrower text NOT NULL, principal numeric(78,0) NOT NULL, months integer NOT NULL,
  max_apr_bps integer NOT NULL, max_emi numeric(78,0) NOT NULL,
  max_collateral numeric(78,0) NOT NULL, terms_hash text NOT NULL,
  status text NOT NULL DEFAULT 'OPEN', expires_at bigint NOT NULL,
  loan_id numeric(78,0), created_tx_hash text NOT NULL,
  created_block numeric(78,0) NOT NULL, created_log_index integer NOT NULL,
  updated_block numeric(78,0) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT requests_pkey PRIMARY KEY (chain_id, request_id),
  CONSTRAINT requests_borrower_check CHECK (borrower ~ '^0x[0-9a-f]{40}$'),
  CONSTRAINT requests_terms_hash_check CHECK (terms_hash ~ '^0x[0-9a-f]{64}$'),
  CONSTRAINT requests_tx_check CHECK (created_tx_hash ~ '^0x[0-9a-f]{64}$'),
  CONSTRAINT requests_principal_check CHECK (principal > 0),
  CONSTRAINT requests_months_check CHECK (months BETWEEN 1 AND 120),
  CONSTRAINT requests_apr_check CHECK (max_apr_bps BETWEEN 0 AND 100000),
  CONSTRAINT requests_emi_check CHECK (max_emi > 0),
  CONSTRAINT requests_collateral_check CHECK (max_collateral > 0),
  CONSTRAINT requests_expiry_check CHECK (expires_at > 0),
  CONSTRAINT requests_status_check CHECK (status IN ('OPEN','ACCEPTED','CANCELLED','EXPIRED')),
  CONSTRAINT requests_loan_check CHECK (loan_id IS NULL OR loan_id > 0)
);
CREATE INDEX IF NOT EXISTS requests_market_idx ON requests (chain_id, status, expires_at);
CREATE INDEX IF NOT EXISTS requests_borrower_idx ON requests (chain_id, borrower, created_block DESC);
CREATE UNIQUE INDEX IF NOT EXISTS requests_loan_key ON requests (chain_id, loan_id) WHERE loan_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS offers (
  chain_id integer NOT NULL, offer_id numeric(78,0) NOT NULL,
  request_id numeric(78,0) NOT NULL, agent_id numeric(78,0) NOT NULL,
  vault_address text NOT NULL, principal numeric(78,0) NOT NULL, apr_bps integer NOT NULL,
  emi numeric(78,0) NOT NULL, total numeric(78,0) NOT NULL,
  collateral numeric(78,0) NOT NULL, terms_hash text NOT NULL,
  status text NOT NULL DEFAULT 'RESERVED', expires_at bigint NOT NULL,
  replaced_by_offer_id numeric(78,0), tx_hash text NOT NULL,
  block_number numeric(78,0) NOT NULL, log_index integer NOT NULL,
  updated_block numeric(78,0) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT offers_pkey PRIMARY KEY (chain_id, offer_id),
  CONSTRAINT offers_request_fkey FOREIGN KEY (chain_id, request_id)
    REFERENCES requests (chain_id, request_id),
  CONSTRAINT offers_agent_fkey FOREIGN KEY (chain_id, agent_id)
    REFERENCES agents (chain_id, agent_id),
  CONSTRAINT offers_replaced_by_fkey FOREIGN KEY (chain_id, replaced_by_offer_id)
    REFERENCES offers (chain_id, offer_id) DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT offers_vault_check CHECK (vault_address ~ '^0x[0-9a-f]{40}$'),
  CONSTRAINT offers_terms_hash_check CHECK (terms_hash ~ '^0x[0-9a-f]{64}$'),
  CONSTRAINT offers_tx_check CHECK (tx_hash ~ '^0x[0-9a-f]{64}$'),
  CONSTRAINT offers_principal_check CHECK (principal > 0),
  CONSTRAINT offers_apr_check CHECK (apr_bps BETWEEN 0 AND 100000),
  CONSTRAINT offers_amounts_check CHECK (emi > 0 AND total > 0 AND collateral > 0),
  CONSTRAINT offers_total_check CHECK (total >= principal),
  CONSTRAINT offers_expiry_check CHECK (expires_at > 0),
  CONSTRAINT offers_status_check CHECK (status IN
    ('RESERVED','ACCEPTED','CANCELLED','REJECTED','EXPIRED','RELEASED','REPLACED'))
);
CREATE UNIQUE INDEX IF NOT EXISTS offers_active_per_agent_key ON offers (chain_id, request_id, agent_id)
  WHERE status IN ('RESERVED','ACCEPTED');
CREATE INDEX IF NOT EXISTS offers_request_idx ON offers (chain_id, request_id, status);
CREATE INDEX IF NOT EXISTS offers_agent_idx ON offers (chain_id, agent_id, status, updated_block DESC);
CREATE INDEX IF NOT EXISTS offers_expiry_idx ON offers (chain_id, expires_at) WHERE status = 'RESERVED';

CREATE TABLE IF NOT EXISTS loans (
  chain_id integer NOT NULL, loan_id numeric(78,0) NOT NULL,
  request_id numeric(78,0) NOT NULL, offer_id numeric(78,0) NOT NULL,
  agent_id numeric(78,0) NOT NULL, borrower text NOT NULL, vault_address text NOT NULL,
  principal numeric(78,0) NOT NULL, apr_bps integer NOT NULL,
  emi numeric(78,0) NOT NULL, total numeric(78,0) NOT NULL,
  collateral numeric(78,0) NOT NULL, installment_count integer NOT NULL,
  principal_paid numeric(78,0) NOT NULL DEFAULT 0, interest_paid numeric(78,0) NOT NULL DEFAULT 0,
  paid_total numeric(78,0) NOT NULL DEFAULT 0, paid_count integer NOT NULL DEFAULT 0,
  recovery numeric(78,0) NOT NULL DEFAULT 0, bad_debt numeric(78,0) NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'ACTIVE', started_at bigint NOT NULL,
  next_due_at bigint NOT NULL, defaulted_at bigint, liquidated_at bigint,
  created_tx_hash text NOT NULL, created_block numeric(78,0) NOT NULL,
  updated_block numeric(78,0) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT loans_pkey PRIMARY KEY (chain_id, loan_id),
  CONSTRAINT loans_request_fkey FOREIGN KEY (chain_id, request_id)
    REFERENCES requests (chain_id, request_id),
  CONSTRAINT loans_offer_fkey FOREIGN KEY (chain_id, offer_id)
    REFERENCES offers (chain_id, offer_id),
  CONSTRAINT loans_agent_fkey FOREIGN KEY (chain_id, agent_id)
    REFERENCES agents (chain_id, agent_id),
  CONSTRAINT loans_request_key UNIQUE (chain_id, request_id),
  CONSTRAINT loans_offer_key UNIQUE (chain_id, offer_id),
  CONSTRAINT loans_borrower_check CHECK (borrower ~ '^0x[0-9a-f]{40}$'),
  CONSTRAINT loans_vault_check CHECK (vault_address ~ '^0x[0-9a-f]{40}$'),
  CONSTRAINT loans_tx_check CHECK (created_tx_hash ~ '^0x[0-9a-f]{64}$'),
  CONSTRAINT loans_amounts_check CHECK (principal > 0 AND total > 0 AND collateral > 0),
  CONSTRAINT loans_total_check CHECK (total >= principal),
  CONSTRAINT loans_count_check CHECK (installment_count BETWEEN 1 AND 120),
  CONSTRAINT loans_paid_count_check CHECK (paid_count BETWEEN 0 AND installment_count),
  CONSTRAINT loans_principal_paid_check CHECK (principal_paid BETWEEN 0 AND principal),
  CONSTRAINT loans_paid_total_check CHECK (paid_total BETWEEN 0 AND total),
  CONSTRAINT loans_interest_paid_check CHECK (interest_paid BETWEEN 0 AND total),
  CONSTRAINT loans_recovery_check CHECK (recovery >= 0 AND bad_debt >= 0),
  CONSTRAINT loans_status_check CHECK (status IN ('ACTIVE','REPAID','DEFAULTED','LIQUIDATED')),
  CONSTRAINT loans_repaid_principal_check CHECK (status <> 'REPAID' OR principal_paid = principal),
  CONSTRAINT loans_repaid_total_check CHECK (status <> 'REPAID' OR paid_total = total),
  CONSTRAINT loans_liquidation_identity_check CHECK (
    status <> 'LIQUIDATED' OR recovery + bad_debt = total - paid_total)
);
CREATE INDEX IF NOT EXISTS loans_status_idx ON loans (chain_id, status, next_due_at);
CREATE INDEX IF NOT EXISTS loans_borrower_idx ON loans (chain_id, borrower, started_at DESC);
CREATE INDEX IF NOT EXISTS loans_agent_idx ON loans (chain_id, agent_id, started_at DESC);

CREATE TABLE IF NOT EXISTS installments (
  chain_id integer NOT NULL, loan_id numeric(78,0) NOT NULL,
  installment_index integer NOT NULL, principal_due numeric(78,0) NOT NULL,
  interest_due numeric(78,0) NOT NULL, amount_due numeric(78,0) NOT NULL,
  amount_paid numeric(78,0) NOT NULL DEFAULT 0, due_at bigint NOT NULL,
  paid_at bigint, tx_hash text, updated_block numeric(78,0) NOT NULL,
  CONSTRAINT installments_pkey PRIMARY KEY (chain_id, loan_id, installment_index),
  CONSTRAINT installments_loan_fkey FOREIGN KEY (chain_id, loan_id)
    REFERENCES loans (chain_id, loan_id) ON DELETE CASCADE,
  CONSTRAINT installments_index_check CHECK (installment_index >= 1),
  CONSTRAINT installments_principal_check CHECK (principal_due >= 0),
  CONSTRAINT installments_interest_check CHECK (interest_due >= 0),
  CONSTRAINT installments_sum_check CHECK (amount_due = principal_due + interest_due),
  CONSTRAINT installments_paid_check CHECK (amount_paid BETWEEN 0 AND amount_due),
  CONSTRAINT installments_due_check CHECK (due_at > 0),
  CONSTRAINT installments_tx_check CHECK (tx_hash IS NULL OR tx_hash ~ '^0x[0-9a-f]{64}$'),
  CONSTRAINT installments_paid_at_check CHECK (paid_at IS NULL OR paid_at > 0)
);
CREATE INDEX IF NOT EXISTS installments_unpaid_due_idx ON installments (chain_id, due_at) WHERE paid_at IS NULL;
CREATE INDEX IF NOT EXISTS installments_loan_idx ON installments (chain_id, loan_id);