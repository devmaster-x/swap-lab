-- Each time the stored data could not be trusted as current: when it began, why, and when it ended.
CREATE TABLE IF NOT EXISTS alerts (
  id        INTEGER PRIMARY KEY,
  opened_ms INTEGER NOT NULL,
  closed_ms INTEGER,
  message   TEXT    NOT NULL
);
-- At most one alert is open, however many programs watch.
CREATE UNIQUE INDEX IF NOT EXISTS alerts_open ON alerts ((closed_ms IS NULL)) WHERE closed_ms IS NULL;
CREATE INDEX IF NOT EXISTS alerts_time ON alerts (opened_ms);

-- When the watch last looked, so the pages can say when nobody is watching.
CREATE TABLE IF NOT EXISTS watch_status (
  id        INTEGER PRIMARY KEY CHECK (id = 1),
  looked_ms INTEGER NOT NULL
);
