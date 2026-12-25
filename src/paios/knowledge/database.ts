import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const schemaVersion = 5;

const recordsSchema = `
  CREATE TABLE IF NOT EXISTS records (
    internal_id INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    source_type TEXT NOT NULL CHECK (
      source_type IN ('note', 'managed-file', 'indexed-file', 'audio', 'message')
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
`;

const processingAttemptsSchema = `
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

/** Which chat message a record came from (ADR-0009 §1). */
const messageSourcesSchema = `
  CREATE TABLE IF NOT EXISTS message_sources (
    record_id TEXT PRIMARY KEY,
    channel TEXT NOT NULL CHECK (channel <> ''),
    chat_id TEXT NOT NULL CHECK (chat_id <> ''),
    thread_id TEXT NOT NULL,
    message_id TEXT NOT NULL CHECK (message_id <> ''),
    author_id TEXT,
    author_name TEXT,
    sent_at TEXT NOT NULL,
    origin TEXT NOT NULL CHECK (origin IN ('live', 'import')),
    role TEXT NOT NULL CHECK (role IN ('statement', 'request')),
    UNIQUE (channel, chat_id, thread_id, origin, message_id),
    FOREIGN KEY (record_id) REFERENCES records(id) ON DELETE CASCADE
  ) STRICT;

  CREATE INDEX IF NOT EXISTS message_sources_time
  ON message_sources(channel, chat_id, thread_id, sent_at);
`;

/** Chats the bot listens to because the owner put it there (ADR-0009 §4). */
const chatsSchema = `
  CREATE TABLE IF NOT EXISTS chats (
    channel TEXT NOT NULL CHECK (channel <> ''),
    chat_id TEXT NOT NULL CHECK (chat_id <> ''),
    activated_at TEXT NOT NULL,
    PRIMARY KEY (channel, chat_id)
  ) STRICT;
`;

/**
 * The model the owner chose for a chat (ADR-0009 §6). Apart from `chats`, where
 * a row means that the bot listens; a chat may also be active by the settings.
 */
const chatModelsSchema = `
  CREATE TABLE IF NOT EXISTS chat_models (
    channel TEXT NOT NULL CHECK (channel <> ''),
    chat_id TEXT NOT NULL CHECK (chat_id <> ''),
    model TEXT NOT NULL,
    PRIMARY KEY (channel, chat_id)
  ) STRICT;
`;

/**
 * What each person but the owner may do (ADR-0009 §4). A row stays when its
 * list is empty; without one the person would be new and get the preset again.
 */
const peopleSchema = `
  CREATE TABLE IF NOT EXISTS person_permissions (
    person_id TEXT PRIMARY KEY CHECK (person_id <> ''),
    capabilities TEXT NOT NULL,
    met_at TEXT NOT NULL
  ) STRICT;

  CREATE TABLE IF NOT EXISTS permission_changes (
    internal_id INTEGER PRIMARY KEY,
    person_id TEXT NOT NULL CHECK (person_id <> ''),
    author_id TEXT NOT NULL CHECK (author_id <> ''),
    before TEXT NOT NULL,
    after TEXT NOT NULL,
    changed_at TEXT NOT NULL
  ) STRICT;
`;

/**
 * What the assistant still has to do about messages it has stored (ADR-0009
 * §3). `reply_json` is written before the reply is sent, so an interrupted
 * request is not worked out twice. A finished row keeps only its id.
 */
const assistantRequestsSchema = `
  CREATE TABLE IF NOT EXISTS assistant_requests (
    internal_id INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    lane TEXT NOT NULL,
    channel TEXT NOT NULL,
    chat_id TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    work_json TEXT NOT NULL,
    reply_json TEXT,
    sent_parts INTEGER NOT NULL DEFAULT 0 CHECK (sent_parts >= 0),
    created_at TEXT NOT NULL,
    finished_at TEXT
  ) STRICT;

  CREATE INDEX IF NOT EXISTS waiting_assistant_requests
  ON assistant_requests(lane, internal_id) WHERE finished_at IS NULL;
`;

/**
 * Reminders set in the chats (ADR-0009 §7). `source_id` names the message that
 * set one, so that a request handled twice sets one reminder. `cancelled_by`
 * names the message that cancelled it, for the same reason. Times are in UTC;
 * `time_zone` is the zone they were given in.
 */
const remindersSchema = `
  CREATE TABLE IF NOT EXISTS reminders (
    internal_id INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    channel TEXT NOT NULL CHECK (channel <> ''),
    chat_id TEXT NOT NULL CHECK (chat_id <> ''),
    thread_id TEXT NOT NULL,
    source_id TEXT NOT NULL CHECK (source_id <> ''),
    author_id TEXT NOT NULL,
    text TEXT NOT NULL CHECK (text <> ''),
    due_at TEXT NOT NULL,
    time_zone TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'scheduled' CHECK (
      state IN ('scheduled', 'delivered', 'cancelled', 'undeliverable')
    ),
    cancelled_by TEXT,
    created_at TEXT NOT NULL,
    settled_at TEXT,
    UNIQUE (channel, source_id)
  ) STRICT;

  CREATE INDEX IF NOT EXISTS scheduled_reminders
  ON reminders(due_at) WHERE state = 'scheduled';
`;

/**
 * The morning brief: one row, as only the owner gets one. `time` is empty until
 * the owner chooses one; `last_date` is the local day of the last brief, and
 * `email_until` the instant up to which briefs have told about email.
 */
const briefSchema = `
  CREATE TABLE IF NOT EXISTS brief_schedule (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    time TEXT,
    last_date TEXT,
    email_until TEXT
  ) STRICT;
`;

/**
 * What the assistant learned about the trusted people (ADR-0009 §9). An entry
 * counts only while its message still says what was read in it; a closed
 * message teaches nothing any more, whatever it is changed to.
 */
const profilesSchema = `
  CREATE TABLE IF NOT EXISTS profile_entries (
    internal_id INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    person_id TEXT NOT NULL CHECK (person_id <> ''),
    record_id TEXT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
    text TEXT NOT NULL CHECK (text <> ''),
    created_at TEXT NOT NULL
  ) STRICT;

  CREATE INDEX IF NOT EXISTS profile_entries_of_person
  ON profile_entries(person_id);

  CREATE TABLE IF NOT EXISTS profile_readings (
    record_id TEXT PRIMARY KEY REFERENCES records(id) ON DELETE CASCADE,
    text TEXT NOT NULL,
    closed INTEGER NOT NULL DEFAULT 0 CHECK (closed IN (0, 1))
  ) STRICT;
`;

/**
 * The guided tour: one row while a tour runs, none otherwise. `posted` tells
 * whether the text of the current step was sent. `awaited` and `counted` are
 * JSON lists that name messages; no text of a message or of a step is kept.
 * `step` is a place in the list of steps, which the code alone knows: a row
 * whose place that list does not have is removed when it is read, which ends
 * the tour.
 */
const demoToursSchema = `
  CREATE TABLE IF NOT EXISTS demo_tours (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    channel TEXT NOT NULL CHECK (channel <> ''),
    chat_id TEXT NOT NULL CHECK (chat_id <> ''),
    step INTEGER NOT NULL CHECK (step >= 1),
    posted INTEGER NOT NULL DEFAULT 0 CHECK (posted IN (0, 1)),
    changed_at TEXT NOT NULL,
    awaited TEXT NOT NULL DEFAULT '[]',
    counted TEXT NOT NULL DEFAULT '[]'
  ) STRICT;
`;

const currentSchema = [
  recordsSchema,
  processingAttemptsSchema,
  messageSourcesSchema,
  chatsSchema,
  chatModelsSchema,
  peopleSchema,
  assistantRequestsSchema,
  remindersSchema,
  briefSchema,
  profilesSchema,
  demoToursSchema,
].join("\n");

const migrateVersionOne = `
  DROP TRIGGER IF EXISTS records_after_insert;
  DROP TRIGGER IF EXISTS records_after_delete;
  DROP TRIGGER IF EXISTS records_after_update;
  DROP TABLE IF EXISTS record_search;

  ALTER TABLE records RENAME TO records_version_one;

  CREATE TABLE records (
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
    byte_length INTEGER NOT NULL CHECK (byte_length >= 0),
    checksum TEXT NOT NULL,
    error_message TEXT,
    index_root TEXT,
    source_modified_at TEXT
  ) STRICT;

  INSERT INTO records (
    internal_id, id, source_type, title, source_reference, captured_at, state,
    normalized_text, source_adapter, external_reference_json, original_name,
    claimed_mime_type, detected_media_type, byte_length, checksum, error_message
  )
  SELECT internal_id, id, source_type, title, source_reference, captured_at,
         state, normalized_text, source_adapter, external_reference_json,
         original_name, claimed_mime_type, detected_media_type, byte_length,
         checksum, error_message
  FROM records_version_one;

  DROP TABLE records_version_one;
`;

const migrateVersionTwo = `
  ALTER TABLE records ADD COLUMN detected_container TEXT;
  ALTER TABLE records ADD COLUMN detected_codec TEXT;
`;

/**
 * Rebuilds `records` to admit the `message` type. SQLite cannot change a CHECK
 * constraint in place. The old indexes go first: their names must be free for
 * the new table.
 */
const migrateVersionFour = `
  DROP TRIGGER IF EXISTS records_after_insert;
  DROP TRIGGER IF EXISTS records_after_delete;
  DROP TRIGGER IF EXISTS records_after_update;
  DROP TABLE IF EXISTS record_search;
  DROP INDEX IF EXISTS records_checksum;
  DROP INDEX IF EXISTS indexed_source_reference;

  ALTER TABLE records RENAME TO records_version_four;

  ${currentSchema}

  INSERT INTO records (
    internal_id, id, source_type, title, source_reference, captured_at, state,
    normalized_text, source_adapter, external_reference_json, original_name,
    claimed_mime_type, detected_media_type, detected_container, detected_codec,
    byte_length, checksum, error_message, index_root, source_modified_at
  )
  SELECT internal_id, id, source_type, title, source_reference, captured_at,
         state, normalized_text, source_adapter, external_reference_json,
         original_name, claimed_mime_type, detected_media_type,
         detected_container, detected_codec, byte_length, checksum,
         error_message, index_root, source_modified_at
  FROM records_version_four;

  DROP TABLE records_version_four;
`;

/**
 * Gives existing Telegram records their chat, from stored provenance. The
 * author is known only for private chats, whose id is the person's id. A
 * record whose message id is missing or already taken still goes to its chat,
 * under an id no message can have; it must not fall into the owner library.
 */
const fillMessageSources = `
  WITH chat_records AS (
    SELECT id, internal_id, captured_at,
           json_extract(external_reference_json, '$.channel') AS channel,
           json_extract(external_reference_json, '$.chatId') AS chat_id,
           COALESCE(json_extract(external_reference_json, '$.threadId'), '')
             AS thread_id,
           json_extract(external_reference_json, '$.messageId') AS message_id
    FROM records
    WHERE json_extract(external_reference_json, '$.chatId') IS NOT NULL
      AND id NOT IN (SELECT record_id FROM message_sources)
  ), numbered AS (
    SELECT *, ROW_NUMBER() OVER (
      PARTITION BY channel, chat_id, thread_id, message_id ORDER BY internal_id
    ) AS occurrence
    FROM chat_records
  )
  INSERT INTO message_sources (
    record_id, channel, chat_id, thread_id, message_id, author_id, author_name,
    sent_at, origin, role
  )
  SELECT id, channel, chat_id, thread_id,
         CASE WHEN message_id IS NULL OR occurrence > 1
           THEN 'record:' || id ELSE message_id END,
         CASE WHEN chat_id LIKE '-%' THEN NULL ELSE chat_id END,
         NULL, captured_at, 'live', 'statement'
  FROM numbered;
`;

function readVersion(database: DatabaseSync): number | undefined {
  const row = database
    .prepare("SELECT version FROM schema_metadata WHERE id = 1")
    .get() as { version: number } | undefined;
  return row?.version;
}

/**
 * Moves an older store to the current version, all or nothing. Foreign keys
 * are off meanwhile, because dropping the old `records` table would delete the
 * processing attempts with it; the pragma has no effect inside a transaction.
 * Legacy renaming keeps other tables pointing at the name `records`.
 */
function migrate(database: DatabaseSync): void {
  database.exec("PRAGMA foreign_keys = OFF;");
  database.exec("PRAGMA legacy_alter_table = ON;");
  try {
    database.exec("BEGIN IMMEDIATE");
    try {
      // Read again under the lock: another process may have migrated already.
      const version = readVersion(database);
      if (version !== undefined && version < schemaVersion) {
        if (version === 1) {
          database.exec(migrateVersionOne);
        }
        if (version <= 2) {
          database.exec(migrateVersionTwo);
        }
        database.exec(migrateVersionFour);
        database.exec(fillMessageSources);
        if (database.prepare("PRAGMA foreign_key_check").all().length > 0) {
          throw new Error(
            "Knowledge database migration stopped: a stored row refers to a missing record. Nothing was changed.",
          );
        }
        database
          .prepare("UPDATE schema_metadata SET version = ? WHERE id = 1")
          .run(schemaVersion);
      }
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  } finally {
    database.exec("PRAGMA legacy_alter_table = OFF;");
    database.exec("PRAGMA foreign_keys = ON;");
  }
}

export interface KnowledgeDatabase {
  database: DatabaseSync;
  close: () => void;
}

/** Looks at the store of a data folder without creating or upgrading it. */
export function inspectKnowledgeDatabase(
  dataRoot: string,
): "absent" | "current" | "older" | "newer" | "unreadable" {
  const path = join(dataRoot, "knowledge.sqlite");
  if (!existsSync(path)) {
    return "absent";
  }
  let database: DatabaseSync | undefined;
  try {
    database = new DatabaseSync(path, { readOnly: true, timeout: 5_000 });
    const version = readVersion(database) ?? 0;
    return version === schemaVersion
      ? "current"
      : version > schemaVersion
        ? "newer"
        : "older";
  } catch {
    return "unreadable";
  } finally {
    database?.close();
  }
}

export function openKnowledgeDatabase(dataRoot: string): KnowledgeDatabase {
  mkdirSync(dataRoot, { recursive: true, mode: 0o700 });
  const database = new DatabaseSync(join(dataRoot, "knowledge.sqlite"), {
    timeout: 5_000,
  });

  try {
    database.exec("PRAGMA foreign_keys = ON;");
    database.exec(`
      CREATE TABLE IF NOT EXISTS schema_metadata (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        version INTEGER NOT NULL
      ) STRICT;
    `);
    const version = readVersion(database);
    if (version === undefined) {
      database.exec(currentSchema);
      database
        .prepare("INSERT INTO schema_metadata(id, version) VALUES (1, ?)")
        .run(schemaVersion);
    } else if (version >= 1 && version < schemaVersion) {
      migrate(database);
    } else if (version === schemaVersion) {
      database.exec(currentSchema);
    } else {
      throw new Error("Unsupported knowledge database schema.");
    }
  } catch (error) {
    database.close();
    throw error;
  }

  return {
    database,
    close: () => database.close(),
  };
}
