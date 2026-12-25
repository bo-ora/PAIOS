/** Knowledge schema version 4, frozen as Phases 1 to 3 created it. */
export const schemaVersionFour = `
  CREATE TABLE schema_metadata (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    version INTEGER NOT NULL
  ) STRICT;
  INSERT INTO schema_metadata(id, version) VALUES (1, 4);

  CREATE TABLE IF NOT EXISTS records (
    internal_id INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    source_type TEXT NOT NULL CHECK (
      source_type IN ('note', 'managed-file', 'indexed-file', 'audio')
    ),
    title TEXT,
    source_reference TEXT NOT NULL,
    captured_at TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('pending', 'ready', 'failed')),
    normalized_text TEXT NOT NULL,
    source_adapter TEXT NOT NULL,
    external_reference_json TEXT,
    original_name TEXT,
    claimed_mime_type TEXT,
    detected_media_type TEXT,
    detected_container TEXT,
    detected_codec TEXT,
    byte_length INTEGER NOT NULL CHECK (byte_length >= 0),
    checksum TEXT NOT NULL,
    error_message TEXT,
    index_root TEXT,
    source_modified_at TEXT
  ) STRICT;

  CREATE INDEX IF NOT EXISTS records_checksum ON records(checksum);
  CREATE UNIQUE INDEX IF NOT EXISTS indexed_source_reference
  ON records(source_reference)
  WHERE source_type = 'indexed-file';

  CREATE VIRTUAL TABLE IF NOT EXISTS record_search USING fts5(
    title,
    normalized_text,
    content='records',
    content_rowid='internal_id'
  );

  CREATE TRIGGER IF NOT EXISTS records_after_insert AFTER INSERT ON records BEGIN
    INSERT INTO record_search(rowid, title, normalized_text)
    VALUES (new.internal_id, new.title, new.normalized_text);
  END;

  CREATE TRIGGER IF NOT EXISTS records_after_delete AFTER DELETE ON records BEGIN
    INSERT INTO record_search(record_search, rowid, title, normalized_text)
    VALUES ('delete', old.internal_id, old.title, old.normalized_text);
  END;

  CREATE TRIGGER IF NOT EXISTS records_after_update AFTER UPDATE ON records BEGIN
    INSERT INTO record_search(record_search, rowid, title, normalized_text)
    VALUES ('delete', old.internal_id, old.title, old.normalized_text);
    INSERT INTO record_search(rowid, title, normalized_text)
    VALUES (new.internal_id, new.title, new.normalized_text);
  END;

  CREATE TABLE IF NOT EXISTS processing_attempts (
    internal_id INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    record_id TEXT NOT NULL,
    schema_version INTEGER NOT NULL CHECK (schema_version = 1),
    implementation TEXT NOT NULL CHECK (implementation = 'whisper-cli'),
    implementation_version TEXT NOT NULL,
    model_filename TEXT NOT NULL,
    model_checksum TEXT NOT NULL,
    language TEXT NOT NULL,
    started_at TEXT NOT NULL,
    completed_at TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('succeeded', 'failed')),
    exit_status INTEGER,
    diagnostic TEXT,
    FOREIGN KEY (record_id) REFERENCES records(id) ON DELETE CASCADE
  ) STRICT;

  CREATE INDEX IF NOT EXISTS processing_attempts_record
  ON processing_attempts(record_id, started_at, internal_id);
`;
