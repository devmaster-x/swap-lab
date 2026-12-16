-- The wallets of the demo trader: whatever they do is labelled wherever it is shown.
CREATE TABLE IF NOT EXISTS demo_traders (
  address  TEXT    PRIMARY KEY, -- in lower case
  since_ms INTEGER NOT NULL
);
