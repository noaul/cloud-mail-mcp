CREATE TABLE IF NOT EXISTS external_grants (client TEXT PRIMARY KEY, accounts TEXT NOT NULL, permissions TEXT NOT NULL, updated INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS external_drafts (id TEXT PRIMARY KEY, client TEXT NOT NULL, account TEXT NOT NULL, remote TEXT, created INTEGER NOT NULL, dedupe TEXT UNIQUE);
CREATE INDEX IF NOT EXISTS external_drafts_by_client ON external_drafts(client,created);
