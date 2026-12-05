CREATE TABLE ens_documents (
  id text PRIMARY KEY, chain_id integer NOT NULL, registry text NOT NULL,
  agent_id numeric(78,0) NOT NULL, ens_name text NOT NULL, operator text NOT NULL,
  document jsonb NOT NULL, signed_authorization jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ens_documents_agent_idx ON ens_documents(chain_id,registry,agent_id,created_at DESC);
CREATE TABLE ens_operations (
  id text PRIMARY KEY, agent_id numeric(78,0) NOT NULL,
  payload jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE ens_evidence (
  id bigserial PRIMARY KEY, chain_id integer NOT NULL, registry text NOT NULL,
  agent_id numeric(78,0) NOT NULL, ens_name text,
  payload jsonb NOT NULL, captured_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ens_evidence_agent_idx ON ens_evidence(chain_id,registry,agent_id,captured_at DESC);
ALTER TABLE identity_snapshots DROP CONSTRAINT identity_snapshots_state_check;
ALTER TABLE identity_snapshots ADD CONSTRAINT identity_snapshots_state_check CHECK
  (verification_state IN ('NOT_CONFIGURED','UNVERIFIED','VERIFIED','FAILED','PENDING','STALE','MISMATCH','REVOKED','RESOLUTION_ERROR'));
