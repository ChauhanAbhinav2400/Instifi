-- 0003_hcs: mirrored HCS messages, mirror cursors, and the transactional outbox.

CREATE TABLE IF NOT EXISTS hcs_messages (
  chain_id integer NOT NULL, topic_id text NOT NULL,
  sequence_number numeric(78,0) NOT NULL, topic_kind text NOT NULL,
  consensus_timestamp text NOT NULL, message_type text, message_hash text NOT NULL,
  payer text, payload jsonb NOT NULL, is_chunked boolean NOT NULL DEFAULT false,
  ingested_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT hcs_messages_pkey PRIMARY KEY (chain_id, topic_id, sequence_number),
  CONSTRAINT hcs_messages_topic_kind_check CHECK (topic_kind IN ('market','decisions','economics')),
  CONSTRAINT hcs_messages_sequence_check CHECK (sequence_number > 0),
  CONSTRAINT hcs_messages_timestamp_check CHECK (consensus_timestamp ~ '^[0-9]{10}\.[0-9]{9}$'),
  CONSTRAINT hcs_messages_hash_check CHECK (message_hash ~ '^0x[0-9a-f]{64}$'),
  CONSTRAINT hcs_messages_payload_check CHECK (jsonb_typeof(payload) = 'object')
);
CREATE UNIQUE INDEX IF NOT EXISTS hcs_messages_consensus_key
  ON hcs_messages (chain_id, topic_id, consensus_timestamp);
CREATE INDEX IF NOT EXISTS hcs_messages_feed_idx ON hcs_messages (chain_id, topic_kind, sequence_number DESC);

CREATE TABLE IF NOT EXISTS hcs_mirror_cursors (
  chain_id integer NOT NULL, topic_id text NOT NULL, topic_kind text NOT NULL,
  sequence_number numeric(78,0) NOT NULL DEFAULT 0, consensus_timestamp text,
  status text NOT NULL DEFAULT 'OK', last_error text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT hcs_mirror_cursors_pkey PRIMARY KEY (chain_id, topic_id),
  CONSTRAINT hcs_mirror_cursors_kind_check CHECK (topic_kind IN ('market','decisions','economics')),
  CONSTRAINT hcs_mirror_cursors_sequence_check CHECK (sequence_number >= 0),
  CONSTRAINT hcs_mirror_cursors_status_check CHECK (status IN ('OK','DEGRADED','GAP'))
);

CREATE TABLE IF NOT EXISTS outbox (
  id bigserial NOT NULL, chain_id integer NOT NULL, kind text NOT NULL,
  dedupe_key text NOT NULL, topic_id text, payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'PENDING', attempts integer NOT NULL DEFAULT 0,
  available_at timestamptz NOT NULL DEFAULT now(), lease_owner text,
  lease_expires_at timestamptz, transaction_id text, submitted_at timestamptz,
  confirmed_at timestamptz, last_error text,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT outbox_pkey PRIMARY KEY (id),
  CONSTRAINT outbox_dedupe_key UNIQUE (kind, dedupe_key),
  CONSTRAINT outbox_kind_check CHECK (kind IN ('HCS_MARKET','HCS_DECISION','HCS_ECONOMICS')),
  CONSTRAINT outbox_status_check CHECK (status IN
    ('PENDING','LEASED','SUBMITTED','CONFIRMED','DEAD')),
  CONSTRAINT outbox_attempts_check CHECK (attempts >= 0),
  CONSTRAINT outbox_payload_check CHECK (jsonb_typeof(payload) = 'object'),
  CONSTRAINT outbox_lease_check CHECK (
    (status = 'LEASED' AND lease_owner IS NOT NULL AND lease_expires_at IS NOT NULL)
    OR status <> 'LEASED'),
  CONSTRAINT outbox_submitted_check CHECK (
    status NOT IN ('SUBMITTED','CONFIRMED') OR transaction_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS outbox_ready_idx ON outbox (available_at, id) WHERE status = 'PENDING';
CREATE INDEX IF NOT EXISTS outbox_lease_expiry_idx ON outbox (lease_expires_at) WHERE status = 'LEASED';
CREATE INDEX IF NOT EXISTS outbox_dead_idx ON outbox (updated_at DESC) WHERE status = 'DEAD';
CREATE INDEX IF NOT EXISTS outbox_chain_idx ON outbox (chain_id, created_at DESC);