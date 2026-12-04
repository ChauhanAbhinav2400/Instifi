-- 0005_api_store down: remove the API-only columns and restore the original
-- decision vocabulary.

ALTER TABLE faucet_claims
  DROP COLUMN IF EXISTS cooldown_ends_at,
  DROP COLUMN IF EXISTS collateral_transaction_id,
  DROP COLUMN IF EXISTS transaction_id,
  DROP COLUMN IF EXISTS claimed_at;

ALTER TABLE decisions DROP CONSTRAINT IF EXISTS decisions_signature_hash_check;
ALTER TABLE decisions DROP CONSTRAINT IF EXISTS decisions_source_check;
ALTER TABLE decisions
  DROP COLUMN IF EXISTS hcs_consensus_timestamp,
  DROP COLUMN IF EXISTS source,
  DROP COLUMN IF EXISTS signature_hash;

ALTER TABLE decisions DROP CONSTRAINT IF EXISTS decisions_kind_check;
ALTER TABLE decisions
  ADD CONSTRAINT decisions_kind_check
  CHECK (decision_kind IN ('OFFER_SUBMIT','OFFER_REPLACE','OFFER_CANCEL','HOLD','EXIT'));

ALTER TABLE decisions DROP CONSTRAINT IF EXISTS decisions_id_check;
ALTER TABLE decisions
  ADD CONSTRAINT decisions_id_check
  CHECK (id ~ '^[0-9a-f]{64}$');

ALTER TABLE installments DROP CONSTRAINT IF EXISTS installments_status_check;
ALTER TABLE installments
  DROP COLUMN IF EXISTS status,
  DROP COLUMN IF EXISTS grace_ends_at;

ALTER TABLE loans DROP CONSTRAINT IF EXISTS loans_payments_check;
ALTER TABLE loans
  DROP COLUMN IF EXISTS liquidation_tx_hash,
  DROP COLUMN IF EXISTS recovered_interest,
  DROP COLUMN IF EXISTS recovered_principal,
  DROP COLUMN IF EXISTS payments,
  DROP COLUMN IF EXISTS amount_due,
  DROP COLUMN IF EXISTS grace_seconds,
  DROP COLUMN IF EXISTS final_installment,
  DROP COLUMN IF EXISTS collateral_token,
  DROP COLUMN IF EXISTS loan_token;

ALTER TABLE offers
  DROP COLUMN IF EXISTS chain_created_at,
  DROP COLUMN IF EXISTS final_installment,
  DROP COLUMN IF EXISTS installment_count,
  DROP COLUMN IF EXISTS agent_address;

ALTER TABLE requests
  DROP COLUMN IF EXISTS chain_created_at,
  DROP COLUMN IF EXISTS collateral_token,
  DROP COLUMN IF EXISTS loan_token,
  DROP COLUMN IF EXISTS marketplace;

ALTER TABLE agents
  DROP COLUMN IF EXISTS registered_at,
  DROP COLUMN IF EXISTS consent_deadline,
  DROP COLUMN IF EXISTS onboarding_id,
  DROP COLUMN IF EXISTS description,
  DROP COLUMN IF EXISTS name;

ALTER TABLE onboarding_records DROP CONSTRAINT IF EXISTS onboarding_records_hash_tx_check;
ALTER TABLE onboarding_records DROP CONSTRAINT IF EXISTS onboarding_records_tx_check;
ALTER TABLE onboarding_records DROP CONSTRAINT IF EXISTS onboarding_records_expiry_check;
ALTER TABLE onboarding_records DROP CONSTRAINT IF EXISTS onboarding_records_vault_check;
ALTER TABLE onboarding_records
  DROP COLUMN IF EXISTS registered_at,
  DROP COLUMN IF EXISTS cancelled_at,
  DROP COLUMN IF EXISTS hash_tx_hash,
  DROP COLUMN IF EXISTS tx_hash,
  DROP COLUMN IF EXISTS expires_at,
  DROP COLUMN IF EXISTS vault;
