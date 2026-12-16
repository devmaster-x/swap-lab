import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import type { Logger } from "./logger.ts";

export type Db = DatabaseSync;

/** How long a statement waits for another program to finish writing. */
const LOCK_WAIT_MS = 5_000;
const LOCK_PAUSE_MS = 50;

/** Repeats work that another program's lock refused, as some statements do not wait by themselves. */
function waitingForLocks<T>(work: () => T): T {
  const until = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      return work();
    } catch (err) {
      const locked = err instanceof Error && /locked|busy/i.test(err.message);
      if (!locked || Date.now() >= until) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, LOCK_PAUSE_MS);
    }
  }
}

/** Open (creating parent dirs as needed) and configure the SQLite database. For the program that writes it. */
export function openDb(dbPath: string): Db {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  // First: every later statement may have to wait for a lock.
  db.exec(`PRAGMA busy_timeout = ${LOCK_WAIT_MS};`);
  waitingForLocks(() => db.exec("PRAGMA journal_mode = WAL;"));
  db.exec("PRAGMA synchronous = NORMAL;");
  return db;
}

/** Open an existing database for reading only: nothing can be changed through it. */
export function openDbReadOnly(dbPath: string): Db {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  db.exec(`PRAGMA busy_timeout = ${LOCK_WAIT_MS};`);
  return db;
}

/** Runs work that writes as one whole, holding the write lock from the start. */
export function inTransaction<T>(db: Db, work: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

const migrationFiles = (dir: string): string[] =>
  fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort();

/** True once every migration of the directory has been applied; reads only. */
export function isMigrated(db: Db, migrationsDir: string): boolean {
  const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get();
  if (table === undefined) return false;
  const applied = new Set(db.prepare("SELECT name FROM schema_migrations").all().map((row) => row.name));
  return migrationFiles(migrationsDir).every((file) => applied.has(file));
}

/**
 * Apply SQL migrations from a directory, in filename order, exactly once each.
 * Migration files must themselves be idempotent SQL (IF NOT EXISTS) as a second line of defense.
 */
export function runMigrations(db: Db, migrationsDir: string, log: Logger): void {
  db.exec(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
       name TEXT PRIMARY KEY,
       applied_at_utc TEXT NOT NULL
     );`,
  );
  for (const file of migrationFiles(migrationsDir)) {
    const sql = fs.readFileSync(path.join(migrationsDir, file), "utf8");
    // Looked up and applied under one lock, so two programs starting together apply it once.
    const applied = inTransaction(db, () => {
      if (db.prepare("SELECT 1 FROM schema_migrations WHERE name = ?").get(file) !== undefined) return false;
      db.exec(sql);
      db.prepare("INSERT INTO schema_migrations (name, applied_at_utc) VALUES (?, ?)").run(
        file,
        new Date().toISOString(),
      );
      return true;
    });
    if (applied) log.info("migration applied", { migration: file });
  }
}
