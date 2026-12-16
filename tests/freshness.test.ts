/** Old data must never look current. */

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { TOO_MANY_LEAST_WAIT_MS, TOO_MANY_MOST_WAIT_MS } from "../consts/api.ts";
import { ApiProblem, askApi } from "../modules/api/ask.ts";
import { headline } from "../modules/health/headline.ts";
import { readerHealth } from "../modules/health/reader-health.ts";
import { readerDatabase } from "../modules/storage/ready.ts";
import { MIGRATIONS_DIR, readStatus, saveStatus } from "../modules/storage/repository.ts";
import { openDb, runMigrations } from "../utils/db.ts";
import { memoryDb, recordingLog, storeEvents, within } from "./helpers.ts";

const LIMITS = { staleAfterMs: 30_000, behindBlocks: 10, longestQuietMs: 60_000 };
const status = { headBlock: 50, readBlock: 50, readAtMs: 1_000_000, blockTimeMs: 900_000 };

test("a node that shows no new block is called old, although it answers", () => {
  const health = (nowMs: number) => readerHealth({ ...status, readAtMs: nowMs }, nowMs, LIMITS);
  assert.deepEqual([health(960_000).state, health(960_000).quietMs], ["ok", null]);
  assert.deepEqual([health(960_001).state, health(960_001).quietMs], ["stale", 60_001]);
});

test("old blocks mean nothing where blocks come only when something happens, or while catching up", () => {
  const later = { ...status, readAtMs: 5_000_000 };
  assert.equal(readerHealth(later, 5_000_000, { ...LIMITS, longestQuietMs: null }).state, "ok");
  assert.equal(readerHealth({ ...later, headBlock: 500 }, 5_000_000, LIMITS).state, "behind");
  assert.equal(readerHealth({ ...later, blockTimeMs: null }, 5_000_000, LIMITS).state, "ok");
});

test("a look that finds no new block keeps the time of the last one", () => {
  const db = memoryDb();
  storeEvents(db, [], 1);
  const previous = { blockNumber: 1, blockHash: "0xb1" };
  assert.equal(readStatus(db)?.blockTimeMs, null);
  db.exec("UPDATE reader_status SET block_time_ms = 123");
  saveStatus(db, previous, { headBlock: 1, readBlock: 1, readAtMs: 9 });
  assert.deepEqual(readStatus(db), { headBlock: 1, readBlock: 1, readAtMs: 9, blockTimeMs: 123 });
});

async function listen(t: TestContext, answer: http.RequestListener): Promise<string> {
  const server = http.createServer(answer);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const problem = (code: string) => (err: unknown) => err instanceof ApiProblem && err.code === code;
const never = new AbortController().signal;

test("a service that never answers, or stops part way, is reported as unreachable in time", async (t) => {
  const silent = await listen(t, () => {});
  await assert.rejects(within(askApi(silent, never, 100)), problem("API_UNREACHABLE"));
  const half = await listen(t, (_, response) => response.writeHead(200).write('{"a":'));
  await assert.rejects(within(askApi(half, never, 100)), problem("API_UNREACHABLE"));
});

test("the service's own reason is passed on, and an answer that is not data is a problem", async (t) => {
  const url = await listen(t, (request, response) => {
    if (request.url === "/refused") response.writeHead(503).end('{"error":{"code":"API_NO_DATA"}}');
    else response.end(request.url === "/text" ? "hello" : '{"a":1}');
  });
  assert.deepEqual(await askApi(url, never), { a: 1 });
  await assert.rejects(askApi(`${url}/refused`, never), problem("API_NO_DATA"));
  await assert.rejects(askApi(`${url}/text`, never), problem("API_UNREACHABLE"));
});

test("a refusal for asking too often carries the wait the service named, held between the page's least and most wait", async (t) => {
  const url = await listen(t, (request, response) => {
    const wait = new URL(request.url ?? "/", "http://local").searchParams.get("wait");
    const status = request.url?.startsWith("/busy") ? 503 : 429;
    response.writeHead(status, wait === null ? {} : { "Retry-After": wait }).end('{"error":{"code":"API_TOO_MANY_REQUESTS"}}');
  });
  const waited = async (query: string, path = "/") => {
    const err: unknown = await askApi(`${url}${path}${query}`, never).then(() => null, (e: unknown) => e);
    assert.ok(err instanceof ApiProblem);
    return [err.code, err.retryAfterMs];
  };
  const code = "API_TOO_MANY_REQUESTS";
  assert.deepEqual(await waited("?wait=5"), [code, TOO_MANY_LEAST_WAIT_MS]);
  assert.deepEqual(await waited("?wait=6"), [code, 6_000]);
  assert.deepEqual(await waited("?wait=1"), [code, TOO_MANY_LEAST_WAIT_MS]);
  assert.deepEqual(await waited("?wait=0"), [code, TOO_MANY_LEAST_WAIT_MS]);
  assert.deepEqual(await waited("?wait=3600"), [code, TOO_MANY_MOST_WAIT_MS]);
  assert.deepEqual(await waited(`?wait=${"9".repeat(400)}`), [code, TOO_MANY_MOST_WAIT_MS]);
  assert.deepEqual(await waited("?wait=%2030%20"), [code, 30_000]);
  const inTenSeconds = new Date(Date.now() + 10_500).toUTCString();
  const [, byDate] = await waited(`?wait=${encodeURIComponent(inTenSeconds)}`);
  assert.ok(typeof byDate === "number" && byDate >= 8_000 && byDate <= 11_000, String(byDate));
  assert.equal((await waited(`?wait=${encodeURIComponent(new Date(Date.now() - 60_000).toUTCString())}`))[1], TOO_MANY_LEAST_WAIT_MS);
  // No wait is named when the header is missing, or is neither seconds nor a date, or the answer is not a 429.
  for (const query of ["", "?wait=soon", "?wait=-5", "?wait=1.5", "?wait=%20"]) {
    assert.deepEqual(await waited(query), [code, undefined], query);
  }
  assert.deepEqual(await waited("?wait=5", "/busy"), [code, undefined]);
});

test("the activity page claims nothing it does not know", () => {
  const health = { state: "ok" as const, headBlock: 9, readBlock: 9, ageMs: 1, quietMs: null };
  const data = { health, trading: { paused: false, maxTradeBps: 200 } };
  assert.deepEqual(headline(data, false), {
    reader: { text: "✓ Healthy", look: "up" },
    trading: { text: "Open", note: "pause switch off" },
  });
  for (const failed of [headline(data, true), headline(undefined, true)]) {
    assert.deepEqual([failed.reader.text, failed.trading.text], ["Unknown", "Unknown"]);
  }
  const empty = headline({ ...data, health: { ...health, state: "none" } }, false);
  assert.equal(empty.trading.text, "Unknown");
  const old = headline({ health: { ...health, state: "stale" }, trading: { ...data.trading, paused: true } }, false);
  assert.deepEqual(old.trading, { text: "Paused", note: "as of block 9" });
});

test("another program sees the database only once it has its tables, and cannot change it", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "swap-lab-ready-"));
  const dbPath = path.join(dir, "reader.db");
  const store = readerDatabase(dbPath);
  const writers: Array<ReturnType<typeof openDb>> = [];
  // Both are closed before the folder goes.
  t.after(() => {
    store.close();
    for (const open of writers) open.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  assert.equal(store.open(), null);
  const writer = openDb(dbPath);
  writers.push(writer);
  assert.equal(store.open(), null);
  runMigrations(writer, MIGRATIONS_DIR, recordingLog().log);
  const db = store.open();
  assert.ok(db !== null);
  assert.equal(store.open(), db);
  assert.throws(() => db.exec("DELETE FROM events"), /readonly/);
});
