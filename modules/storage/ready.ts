/** The reader's database as another program finds it: the reader makes it, and may start later. */

import fs from "node:fs";
import { openDbReadOnly, type Db } from "../../utils/db.ts";
import { isReady } from "./repository.ts";

/** Returns the database once it exists and is up to date, opened for reading only; null until then. */
export function readerDatabase(dbPath: string): { open(): Db | null; close(): void } {
  let db: Db | null = null;
  return {
    open() {
      if (db !== null || !fs.existsSync(dbPath)) return db;
      const opened = openDbReadOnly(dbPath);
      if (isReady(opened)) db = opened;
      else opened.close();
      return db;
    },
    close() {
      db?.close();
      db = null;
    },
  };
}
