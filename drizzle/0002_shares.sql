CREATE TABLE IF NOT EXISTS shares (
  token TEXT PRIMARY KEY NOT NULL,
  note_id TEXT NOT NULL,
  payload TEXT NOT NULL,
  asset_keys TEXT NOT NULL DEFAULT '[]',
  created INTEGER NOT NULL,
  updated INTEGER NOT NULL,
  revoked INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS shares_note_id_idx ON shares(note_id);
