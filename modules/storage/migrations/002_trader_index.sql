-- One wallet's trades. The query must use the same expression and the same condition.
CREATE INDEX IF NOT EXISTS events_trader
  ON events (lower(json_extract(args, '$.trader')), block_number, log_index)
  WHERE name = 'Swap';
