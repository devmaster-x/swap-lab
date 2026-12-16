import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { bindDeployment, isReady, MIGRATIONS_DIR, storedDeployment } from "../modules/storage/repository.ts";
import { openDb, openDbReadOnly, runMigrations } from "../utils/db.ts";
import { recordingLog } from "./helpers.ts";

const deployment = { chainId: 31_337, pool: "p", faucet: "f", startBlock: 0, baseToken: "b", quoteToken: "q" };

function folder(t: TestContext): string {
  const made = fs.mkdtempSync(path.join(os.tmpdir(), "swap-lab-db-"));
  t.after(() => fs.rmSync(made, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return made;
}

/** Another program that takes the database's write lock and keeps it for a moment. */
function holdLock(file: string, begin: "EXCLUSIVE" | "IMMEDIATE"): Promise<{ released: Promise<unknown> }> {
  const program = `
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(${JSON.stringify(file)});
    db.exec("BEGIN ${begin}; CREATE TABLE IF NOT EXISTS held (x)");
    process.stdout.write("locked");
    setTimeout(() => { db.exec("COMMIT"); db.close(); }, 700);
  `;
  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "-e", program]);
  const released = new Promise((resolve) => child.on("exit", resolve));
  return new Promise((resolve, reject) => {
    child.stdout.once("data", () => resolve({ released }));
    child.stderr.on("data", (text) => reject(new Error(String(text))));
  });
}

function prepare(file: string) {
  const db = openDb(file);
  runMigrations(db, MIGRATIONS_DIR, recordingLog().log);
  return db;
}

test("a new database that another program holds is waited for", async (t) => {
  const file = path.join(folder(t), "new.db");
  const { released } = await holdLock(file, "EXCLUSIVE");
  const db = prepare(file);
  assert.equal(isReady(db), true);
  db.close();
  await released;
});

test("a write waits while another program writes", async (t) => {
  const file = path.join(folder(t), "used.db");
  const db = prepare(file);
  const { released } = await holdLock(file, "IMMEDIATE");
  bindDeployment(db, deployment);
  assert.deepEqual(storedDeployment(db), deployment);
  db.close();
  await released;
});

test("the database lets others read while it is written, and readers cannot change it", (t) => {
  const file = path.join(folder(t), "shared.db");
  const db = prepare(file);
  assert.equal(db.prepare("PRAGMA journal_mode").get()?.journal_mode, "wal");
  const reader = openDbReadOnly(file);
  db.exec("BEGIN IMMEDIATE");
  db.prepare("INSERT INTO checkpoints (block_number, block_hash) VALUES (1, 'a')").run();
  assert.equal(reader.prepare("SELECT count(*) AS n FROM checkpoints").get()?.n, 0);
  db.exec("COMMIT");
  assert.equal(reader.prepare("SELECT count(*) AS n FROM checkpoints").get()?.n, 1);
  assert.throws(() => reader.exec("DELETE FROM checkpoints"), /readonly/);
  reader.close();
  db.close();
});

test("each change to the database's layout is applied once", (t) => {
  const file = path.join(folder(t), "twice.db");
  const first = prepare(file);
  const { log, lines } = recordingLog();
  runMigrations(first, MIGRATIONS_DIR, log);
  assert.deepEqual(lines, []);
  const applied = first.prepare("SELECT count(*) AS n FROM schema_migrations").get()?.n;
  assert.equal(applied, fs.readdirSync(MIGRATIONS_DIR).length);
  first.close();
});
