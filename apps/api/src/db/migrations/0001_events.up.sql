-- 0001_events: raw chain log store and the log-stream cursor.

CREATE TABLE IF NOT EXISTS chain_events (
  chain_id integer NOT NULL, tx_hash text NOT NULL, log_index integer NOT NULL,
  block_number numeric(78,0) NOT NULL, block_hash text NOT NULL,
  block_time bigint NOT NULL, contract_address text NOT NULL,
  event_name text NOT NULL, topic0 text NOT NULL, payload jsonb NOT NULL,
  ingested_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chain_events_pkey PRIMARY KEY (chain_id, tx_hash, log_index),
  CONSTRAINT chain_events_tx_check CHECK (tx_hash ~ '^0x[0-9a-f]{64}$'),
  CONSTRAINT chain_events_block_hash_check CHECK (block_hash ~ '^0x[0-9a-f]{64}$'),
  CONSTRAINT chain_events_address_check CHECK (contract_address ~ '^0x[0-9a-f]{40}$'),
  CONSTRAINT chain_events_topic_check CHECK (topic0 ~ '^0x[0-9a-f]{64}$'),
  CONSTRAINT chain_events_log_index_check CHECK (log_index >= 0),
  CONSTRAINT chain_events_block_check CHECK (block_number >= 0),
  CONSTRAINT chain_events_time_check CHECK (block_time > 0),
  CONSTRAINT chain_events_payload_check CHECK (jsonb_typeof(payload) = 'object')
);
CREATE INDEX IF NOT EXISTS chain_events_block_idx ON chain_events (chain_id, block_number);
CREATE INDEX IF NOT EXISTS chain_events_name_idx ON chain_events (chain_id, event_name, block_number);

CREATE TABLE IF NOT EXISTS indexer_cursors (
  chain_id integer NOT NULL, stream text NOT NULL,
  block_number numeric(78,0) NOT NULL DEFAULT 0, block_hash text,
  finalized_block numeric(78,0) NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'OK', last_error text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT indexer_cursors_pkey PRIMARY KEY (chain_id, stream),
  CONSTRAINT indexer_cursors_stream_check CHECK (stream IN ('logs')),
  CONSTRAINT indexer_cursors_block_check CHECK (block_number >= 0),
  CONSTRAINT indexer_cursors_finalized_check CHECK (finalized_block >= 0),
  CONSTRAINT indexer_cursors_hash_check CHECK (block_hash IS NULL OR block_hash ~ '^0x[0-9a-f]{64}$'),
  CONSTRAINT indexer_cursors_status_check CHECK (status IN ('OK','DEGRADED','STALLED'))
);