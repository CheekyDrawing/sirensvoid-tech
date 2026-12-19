CREATE TABLE IF NOT EXISTS sv_publication_identity (
 kind TEXT NOT NULL,
 key TEXT NOT NULL,
 record_id TEXT NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY (kind, key)
);
CREATE INDEX IF NOT EXISTS sv_publication_identity_record ON sv_publication_identity(record_id);
