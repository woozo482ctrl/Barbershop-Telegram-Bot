CREATE TABLE waitlist_offers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entry_id INTEGER NOT NULL REFERENCES waitlist_entries(id),
  master_id INTEGER NOT NULL REFERENCES masters(id),
  start_at INTEGER NOT NULL,
  end_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'offered',
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  UNIQUE(entry_id, start_at)
);
CREATE INDEX idx_waitlist_offers_status ON waitlist_offers(status, expires_at);
