-- 0002_onboarding: invite lifecycle and signed decisions.
-- onboarding_records references agents, so it follows 0000_core.

CREATE TABLE IF NOT EXISTS onboarding_records (
  id text NOT NULL, chain_id integer NOT NULL, status text NOT NULL DEFAULT 'INVITED',
  registry text NOT NULL, operator_address text NOT NULL, runtime_address text NOT NULL,
  profile jsonb NOT NULL, metadata_uri text NOT NULL, metadata_hash text NOT NULL,
  policy_hash text NOT NULL, deadline bigint NOT NULL, digest text,
  consent_signature text, agent_id numeric(78,0),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT onboarding_records_pkey PRIMARY KEY (id),
  CONSTRAINT onboarding_records_id_check CHECK (id ~ '^[a-f0-9]{32}$'),
  CONSTRAINT onboarding_records_agent_fkey FOREIGN KEY (chain_id, agent_id)
    REFERENCES agents (chain_id, agent_id) DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT onboarding_records_registry_check CHECK (registry ~ '^0x[0-9a-f]{40}$'),
  CONSTRAINT onboarding_records_operator_check CHECK (operator_address ~ '^0x[0-9a-f]{40}$'),
  CONSTRAINT onboarding_records_runtime_check CHECK (runtime_address ~ '^0x[0-9a-f]{40}$'),
  CONSTRAINT onboarding_records_metadata_hash_check CHECK (metadata_hash ~ '^0x[0-9a-f]{64}$'),
  CONSTRAINT onboarding_records_policy_hash_check CHECK (policy_hash ~ '^0x[0-9a-f]{64}$'),
  CONSTRAINT onboarding_records_profile_check CHECK (jsonb_typeof(profile) = 'object'),
  CONSTRAINT onboarding_records_deadline_check CHECK (deadline > 0),
  CONSTRAINT onboarding_records_status_check CHECK (status IN
    ('INVITED','JOINED','CONSENTED','REGISTERED','EXPIRED','CANCELLED')),
  CONSTRAINT onboarding_records_separation_check CHECK (runtime_address <> operator_address),
  CONSTRAINT onboarding_records_registered_agent_check CHECK (
    status <> 'REGISTERED' OR agent_id IS NOT NULL),
  CONSTRAINT onboarding_records_consent_check CHECK (
    status NOT IN ('CONSENTED','REGISTERED') OR consent_signature IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS onboarding_records_active_runtime_key
  ON onboarding_records (chain_id, runtime_address)
  WHERE status IN ('INVITED','JOINED','CONSENTED');
CREATE INDEX IF NOT EXISTS onboarding_records_deadline_idx ON onboarding_records (chain_id, status, deadline);
CREATE UNIQUE INDEX IF NOT EXISTS onboarding_records_agent_key
  ON onboarding_records (chain_id, agent_id) WHERE agent_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS decisions (
  id text NOT NULL, chain_id integer NOT NULL, agent_id numeric(78,0) NOT NULL,
  runtime_address text NOT NULL, signer text NOT NULL, decision_kind text NOT NULL,
  request_id numeric(78,0), offer_id numeric(78,0), payload jsonb NOT NULL,
  payload_hash text NOT NULL, signature text NOT NULL, decided_at bigint NOT NULL,
  verified boolean NOT NULL DEFAULT true, hcs_topic_id text,
  hcs_sequence numeric(78,0), received_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT decisions_pkey PRIMARY KEY (id),
  CONSTRAINT decisions_agent_fkey FOREIGN KEY (chain_id, agent_id)
    REFERENCES agents (chain_id, agent_id),
  CONSTRAINT decisions_id_check CHECK (id ~ '^[a-f0-9]{64}$'),
  CONSTRAINT decisions_runtime_check CHECK (runtime_address ~ '^0x[0-9a-f]{40}$'),
  CONSTRAINT decisions_signer_check CHECK (signer ~ '^0x[0-9a-f]{40}$'),
  CONSTRAINT decisions_signer_is_runtime_check CHECK (signer = runtime_address),
  CONSTRAINT decisions_payload_hash_check CHECK (payload_hash ~ '^0x[0-9a-f]{64}$'),
  CONSTRAINT decisions_signature_check CHECK (signature ~ '^0x[0-9a-f]{130}$'),
  CONSTRAINT decisions_payload_check CHECK (jsonb_typeof(payload) = 'object'),
  CONSTRAINT decisions_kind_check CHECK (decision_kind IN
    ('OFFER_SUBMIT','OFFER_REPLACE','OFFER_CANCEL','HOLD','EXIT')),
  CONSTRAINT decisions_request_check CHECK (
    decision_kind NOT IN ('OFFER_SUBMIT','OFFER_REPLACE','OFFER_CANCEL') OR request_id IS NOT NULL),
  CONSTRAINT decisions_offer_check CHECK (
    decision_kind NOT IN ('OFFER_REPLACE','OFFER_CANCEL') OR offer_id IS NOT NULL),
  CONSTRAINT decisions_time_check CHECK (decided_at > 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS decisions_replay_key ON decisions (chain_id, signer, payload_hash);
CREATE INDEX IF NOT EXISTS decisions_agent_idx ON decisions (chain_id, agent_id, decided_at DESC);
CREATE INDEX IF NOT EXISTS decisions_request_idx ON decisions (chain_id, request_id, decided_at DESC);
CREATE INDEX IF NOT EXISTS decisions_hcs_idx ON decisions (chain_id, hcs_sequence) WHERE hcs_sequence IS NOT NULL;