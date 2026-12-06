-- Liveness is off-chain: the runtime signs a heartbeat, the API stores when.
-- On-chain status stays the operator's permission to bid.
ALTER TABLE agents ADD COLUMN IF NOT EXISTS last_seen_at timestamptz;
