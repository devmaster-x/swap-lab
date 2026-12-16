/** One outage of the chain reader gives one alert, and its end. */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { loadConfig } from "../consts/config.ts";
import { activityView, isWatched } from "../modules/api/views.ts";
import { alertRows } from "../modules/health/alert-rows.ts";
import type { ReaderHealth } from "../modules/health/reader-health.ts";
import { FRESH_WATCH, outage, watchStep, type WatchMemory } from "../modules/health/watch.ts";
import { watchOnce, type WatchDeps } from "../modules/health/watchdog.ts";
import {
  closeAlert,
  isReady,
  lastLook,
  MIGRATIONS_DIR,
  openAlert,
  raiseAlert,
  recentAlerts,
  saveLook,
  saveStatus,
} from "../modules/storage/repository.ts";
import { openDb, runMigrations, type Db } from "../utils/db.ts";
import { ConfigError } from "../utils/env.ts";
import { marketDb, added } from "./market-data.ts";
import { memoryDb, recordingLog } from "./helpers.ts";

const SETTINGS = { everyMs: 5_000, holdMs: 15_000 };
const LIMITS = { staleAfterMs: 30_000, behindBlocks: 10, longestQuietMs: null };
const health = (state: ReaderHealth["state"], more: Partial<ReaderHealth> = {}): ReaderHealth => ({
  state,
  headBlock: 100,
  readBlock: 100,
  ageMs: 1_000,
  quietMs: null,
  ...more,
});

/** Looks every five seconds; returns what each look asked for. */
function watch(states: Array<ReaderHealth["state"]>, open = false) {
  let memory: WatchMemory = FRESH_WATCH;
  return states.map((state, index) => {
    const step = watchStep(memory, health(state), index * 5_000, open, SETTINGS);
    memory = step.memory;
    if (step.action !== null) open = step.action.kind === "open";
    return step.action?.kind ?? "-";
  });
}

test("trouble that lasts raises one alert, however long it goes on", () => {
  assert.deepEqual(watch(["stale", "stale", "stale", "stale", "stale", "behind", "stale"]), [
    "-", "-", "-", "open", "-", "-", "-",
  ]);
});

test("a brief hiccup raises nothing, and each new one starts to count again", () => {
  assert.deepEqual(watch(["stale", "stale", "stale", "ok", "stale", "stale", "stale"]), Array(7).fill("-"));
});

test("an alert ends only when the data has stayed good for a while", () => {
  assert.deepEqual(watch(["ok", "ok", "stale", "ok", "ok", "ok", "ok", "ok"], true), [
    "-", "-", "-", "-", "-", "-", "close", "-",
  ]);
});

test("the alert says since when and why", () => {
  let memory: WatchMemory = FRESH_WATCH;
  let action;
  for (const nowMs of [100_000, 105_000, 110_000, 115_000]) {
    ({ memory, action } = watchStep(memory, health("stale", { ageMs: nowMs - 60_000 }), nowMs, false, SETTINGS));
  }
  assert.deepEqual(action, { kind: "open", sinceMs: 100_000, message: "The reader stopped: no completed read for 55 s." });
  assert.equal(outage(health("behind", { readBlock: 40 })), "The reader fell 60 blocks behind.");
  assert.equal(outage(health("stale", { quietMs: 200_000 })), "The node showed no new block for 3 min.");
  assert.equal(outage(health("none")), "Nothing has been read from the blockchain.");
});

test("after the computer slept or its clock moved, trouble must hold again before it counts", () => {
  const waited = { lookedMs: 10_000, badSinceMs: 0, goodSinceMs: null };
  for (const nowMs of [600_000, 5_000]) {
    const step = watchStep(waited, health("stale"), nowMs, false, SETTINGS);
    assert.deepEqual([step.action, step.memory.badSinceMs], [null, nowMs]);
  }
  assert.equal(watchStep(waited, health("stale"), 15_000, false, SETTINGS).action?.kind, "open");
});

function watched(readAtMs: number) {
  const db = marketDb([added(1, 100, 200)], readAtMs);
  const { log, lines } = recordingLog();
  let now = readAtMs;
  const deps: WatchDeps = { db, log, limits: LIMITS, settings: SETTINGS, now: () => now };
  let memory = FRESH_WATCH;
  /** Looks every five seconds up to the given time. */
  const lookUntil = (end: number): void => {
    for (; now <= end; now += 5_000) memory = watchOnce(deps, memory);
  };
  const read = (atMs: number): void => saveStatus(db, { blockNumber: 1, blockHash: "0xb1" }, { headBlock: 1, readBlock: 1, readAtMs: atMs });
  return { db, deps, lines, lookUntil, read };
}

test("a stopped reader is stored and logged as one alert, and its end once", () => {
  const { db, lines, lookUntil, read } = watched(1_000_000);
  lookUntil(1_100_000);
  const raised = lines.filter((line) => line.fields.code === "WATCH_ALERT");
  assert.deepEqual([raised.length, raised[0]?.level], [1, "error"]);
  assert.equal(openAlert(db)?.openedMs, 1_035_000);
  for (let at = 1_105_000; at <= 1_150_000; at += 5_000) {
    read(at);
    lookUntil(at);
  }
  const ended = lines.filter((line) => line.fields.code === "WATCH_RECOVERED");
  assert.equal(ended.length, 1);
  assert.deepEqual([openAlert(db), recentAlerts(db, 5).length, lastLook(db)], [null, 1, 1_150_000]);
});

test("two watches raise one alert between them", () => {
  const { db, deps, lines } = watched(0);
  let first = FRESH_WATCH;
  let second = FRESH_WATCH;
  for (let at = 100_000; at <= 130_000; at += 5_000) {
    deps.now = () => at;
    first = watchOnce(deps, first);
    second = watchOnce(deps, second);
  }
  assert.equal(lines.filter((line) => line.fields.code === "WATCH_ALERT").length, 1);
  assert.equal(recentAlerts(db, 5).length, 1);
  assert.equal(raiseAlert(db, 1, "another"), false);
  assert.deepEqual([closeAlert(db, 2), closeAlert(db, 3), raiseAlert(db, 4, "next")], [true, false, true]);
});

test("a watch that another one beats to the alert says nothing", () => {
  const { db, deps, lines } = watched(0);
  // The other watch stores its alert after this one has seen none open.
  const racing = {
    prepare: (sql: string) => {
      if (sql.startsWith("INSERT INTO alerts")) {
        db.exec("INSERT INTO alerts (opened_ms, message) VALUES (1, 'the other watch')");
      }
      return db.prepare(sql);
    },
  } as unknown as Db;
  const memory = { lookedMs: 99_000, badSinceMs: 0, goodSinceMs: null };
  watchOnce({ ...deps, db: racing, now: () => 100_000 }, memory);
  assert.deepEqual(recentAlerts(db, 5).map((alert) => alert.message), ["the other watch"]);
  assert.deepEqual(lines, []);
});

test("the activity answer lists the alerts and says whether anything is watching", () => {
  const db = marketDb([added(1, 100, 200)]);
  const view = (nowMs: number) => activityView({ db, chainId: 31_337, nowMs, limits: LIMITS }, 10, null);
  assert.deepEqual([view(100_000).alerts, view(100_000).watched], [[], false]);
  watchOnce({ db, log: recordingLog().log, limits: LIMITS, settings: SETTINGS, now: () => 100_000 }, FRESH_WATCH);
  raiseAlert(db, 50_000, "first");
  closeAlert(db, 60_000);
  raiseAlert(db, 90_000, "second");
  const alerts = view(130_000).alerts;
  assert.deepEqual(alerts.map((alert) => [alert.message, alert.closedMs]), [["second", null], ["first", 60_000]]);
  assert.deepEqual([view(130_000).watched, view(130_001).watched], [true, false]);
});

test("each alert shows when, why and whether it is over", () => {
  const rows = alertRows(
    [
      { openedMs: 90_000, closedMs: null, message: "second" },
      { openedMs: 1_000, closedMs: 181_000, message: "first" },
    ],
    100_000,
  );
  assert.deepEqual(rows.map((row) => [row.message, row.state, row.open]), [
    ["second", "Open", true],
    ["first", "Recovered after 3 min", false],
  ]);
});

const refused = (err: unknown) => err instanceof ConfigError && err.code === "CONFIG_OUT_OF_RANGE";

test("the watch has its own settings, within bounds", () => {
  const project = path.resolve("project");
  const config = loadConfig({}, project);
  assert.deepEqual([config.watchEveryMs, config.alertAfterMs], [5_000, 15_000]);
  assert.throws(() => loadConfig({ WATCH_SEC: "0" }, project), refused);
  // A look may be missed, and the next one a whole interval late, and the watch still be seen: never further apart
  // than a third of the time after which a silent watch counts as absent.
  assert.equal(loadConfig({ WATCH_SEC: "10" }, project).watchEveryMs, 10_000);
  for (const WATCH_SEC of ["11", "15", "30"]) assert.throws(() => loadConfig({ WATCH_SEC }, project), refused, WATCH_SEC);
  assert.equal(loadConfig({ WATCH_SEC: "20", STALE_AFTER_SEC: "60" }, project).watchEveryMs, 20_000);
  assert.throws(() => loadConfig({ WATCH_SEC: "21", STALE_AFTER_SEC: "60" }, project), refused);
  // A short time for old data brings its own default for the watch.
  assert.equal(loadConfig({ STALE_AFTER_SEC: "5" }, project).watchEveryMs, 1_000);
  assert.equal(loadConfig({ STALE_AFTER_SEC: "10" }, project).watchEveryMs, 3_000);
  assert.equal(loadConfig({ STALE_AFTER_SEC: "15" }, project).watchEveryMs, 5_000);
});

test("a watch that looks as seldom as allowed is seen at every moment, even when one look is missed and the next is late", () => {
  const { watchEveryMs, staleAfterMs } = loadConfig({ WATCH_SEC: "10" }, path.resolve("project"));
  const limits = { ...LIMITS, staleAfterMs };
  /** Looks come late and never early: 0, 1, 2 and 3 seconds after the moment they were meant for, in turn. */
  const late = (k: number): number => (k % 4) * 1_000;
  /** The moments, to the half second, at which nobody is watching, when the looks numbered in `missed` do not happen. */
  const unseen = (everyMs: number, missed: number[]): number[] => {
    const db = memoryDb();
    const looks = Array.from({ length: 21 }, (_, k) => k).filter((k) => !missed.includes(k)).map((k) => k * everyMs + late(k));
    const moments: number[] = [];
    for (let at = 0; at <= 20 * everyMs; at += 500) {
      if (looks.includes(at)) saveLook(db, at);
      if (at >= everyMs + late(1) && !isWatched(db, at, limits)) moments.push(at);
    }
    return moments;
  };
  assert.deepEqual(unseen(watchEveryMs, []), []);
  // Whichever look is the missed one, so that a late look follows it, as the one after a look on time and as the one after a late look.
  for (let missed = 1; missed < 20; missed++) assert.deepEqual(unseen(watchEveryMs, [missed]), [], `look ${missed} missed`);
  // The bound covers one missed look: with two in a row, the watch is called absent for a while.
  assert.ok(unseen(watchEveryMs, [1, 2]).length > 0);
  // Looking as seldom as half the time after which a silent watch counts as absent was not enough for a missed look and a late one.
  assert.ok(Array.from({ length: 19 }, (_, k) => unseen(staleAfterMs / 2, [k + 1]).length).some((n) => n > 0));
});

test("a database that an update has not reached yet is not read", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "swap-lab-ready-"));
  const db = openDb(path.join(dir, "reader.db"));
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  runMigrations(db, MIGRATIONS_DIR, recordingLog().log);
  assert.equal(isReady(db), true);
  db.exec("DELETE FROM schema_migrations WHERE name = '004_alerts.sql'");
  assert.equal(isReady(db), false);
  assert.equal(isReady(memoryDb()), true);
});
