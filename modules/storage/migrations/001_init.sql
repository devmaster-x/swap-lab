-- Every event of the contracts, as the chain reported it.
CREATE TABLE IF NOT EXISTS events (
  block_number INTEGER NOT NULL,
  log_index    INTEGER NOT NULL,
  block_hash   TEXT    NOT NULL,
  tx_hash      TEXT    NOT NULL,
  ts_ms        INTEGER NOT NULL,
  contract     TEXT    NOT NULL CHECK (contract IN ('pool', 'faucet')),
  name         TEXT    NOT NULL,
  -- The event's values as JSON; whole numbers are strings, so none loses precision.
  args         TEXT    NOT NULL,
  PRIMARY KEY (block_number, log_index)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS events_name ON events (name, block_number, log_index);
CREATE INDEX IF NOT EXISTS events_time ON events (ts_ms);

-- The blocks read up to: what a replaced chain is compared with.
CREATE TABLE IF NOT EXISTS checkpoints (
  block_number INTEGER PRIMARY KEY,
  block_hash   TEXT    NOT NULL
);

-- The deployment the stored data belongs to.
CREATE TABLE IF NOT EXISTS deployment (
  id          INTEGER PRIMARY KEY CHECK (id = 1),
  chain_id    INTEGER NOT NULL,
  pool        TEXT    NOT NULL,
  faucet      TEXT    NOT NULL,
  start_block INTEGER NOT NULL,
  base_token  TEXT    NOT NULL,
  quote_token TEXT    NOT NULL
);

-- The last completed read, for the health page.
CREATE TABLE IF NOT EXISTS reader_status (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  head_block INTEGER NOT NULL,
  read_block INTEGER NOT NULL,
  read_at_ms INTEGER NOT NULL
);
