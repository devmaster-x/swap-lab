/** The banner at the top of a page tells a visitor what is wrong with the data, by the failure's own code. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { API_NO_DATA, API_TOO_MANY_REQUESTS } from "../consts/api.ts";
import { ApiProblem } from "../modules/api/ask.ts";
import { dataProblem } from "../modules/health/data-problem.ts";
import type { ReaderHealth } from "../modules/health/reader-health.ts";

const POOL = "0xAbC0000000000000000000000000000000000001";
const health = (state: ReaderHealth["state"], more: Partial<ReaderHealth> = {}): ReaderHealth => ({
  state,
  headBlock: 10,
  readBlock: 10,
  ageMs: 2_000,
  quietMs: null,
  ...more,
});

test("a visitor refused for asking too often is told so, not that the service cannot be reached", () => {
  const refused = dataProblem({ error: new ApiProblem(API_TOO_MANY_REQUESTS) }, POOL);
  assert.match(refused ?? "", /too many requests from your connection/);
  assert.match(refused ?? "", /this page waits 15 seconds before it asks again/);
  assert.match(refused ?? "", /may be old/);
  assert.doesNotMatch(refused ?? "", /cannot be reached/);
});

test("the wait the banner names is the wait the page keeps: the service's own, within limits", () => {
  const refusedFor = (retryAfterMs: number | null) =>
    dataProblem({ error: Object.assign(new ApiProblem(API_TOO_MANY_REQUESTS), { retryAfterMs }) }, POOL);
  assert.match(refusedFor(30_000) ?? "", /waits 30 seconds before/);
  assert.match(refusedFor(1_000) ?? "", /waits 5 seconds before/);
  assert.match(refusedFor(600_000) ?? "", /waits 60 seconds before/);
  assert.match(refusedFor(null) ?? "", /waits 15 seconds before/);
});

test("every other failed question is an unreachable service, except one that says nothing is read yet", () => {
  const unreachable = /^The data service cannot be reached\. Anything shown here may be old\.$/;
  assert.match(dataProblem({ error: new ApiProblem("API_UNREACHABLE") }, POOL) ?? "", unreachable);
  assert.match(dataProblem({ error: new ApiProblem("API_PAGES_UNREACHABLE") }, POOL) ?? "", unreachable);
  assert.match(dataProblem({ error: new Error("network") }, POOL) ?? "", unreachable);
  assert.equal(dataProblem({ error: new ApiProblem(API_NO_DATA) }, POOL), "No data has been read from the blockchain yet.");
});

test("a failed question is told before anything the old answer said", () => {
  assert.match(dataProblem({ error: new ApiProblem(API_TOO_MANY_REQUESTS), health: health("ok"), pool: POOL }, POOL) ?? "", /too many/);
});

test("without a failure the state of the data is told", () => {
  assert.equal(dataProblem({ error: null, health: health("ok"), pool: POOL.toLowerCase() }, POOL), null);
  assert.equal(dataProblem({ error: null }, POOL), null);
  assert.match(dataProblem({ error: null, pool: "0xother" }, POOL) ?? "", /another pool/);
  assert.match(dataProblem({ error: null, health: health("none") }, POOL) ?? "", /No data has been read/);
  assert.match(dataProblem({ error: null, health: health("behind") }, POOL) ?? "", /catching up/);
  assert.match(dataProblem({ error: null, health: health("stale", { ageMs: 130_000 }) }, POOL) ?? "", /last read 2 min ago/);
  assert.match(dataProblem({ error: null, health: health("stale", { quietMs: 90_000 }) }, POOL) ?? "", /newest block the node shows was made 90 s ago/);
});

test("a held question is told with the wait it is held for, rounded up to whole seconds, and said in the singular for one", () => {
  const held = (heldMs: number | null, more: Partial<Parameters<typeof dataProblem>[0]> = {}) =>
    dataProblem({ error: null, heldMs, ...more }, POOL);
  assert.match(held(30_000) ?? "", /too many requests from your connection, so this page waits 30 seconds before it asks again\. Anything shown here may be old\.$/);
  assert.match(held(29_001) ?? "", /waits 30 seconds before/);
  assert.match(held(1_500) ?? "", /waits 2 seconds before/);
  assert.match(held(200) ?? "", /waits 1 second before/);
  assert.equal(held(null), null);
  assert.equal(held(0), null);
});

test("a held question is told before a failure, the state of the data or another pool", () => {
  const unreachable = dataProblem({ error: new Error("network"), heldMs: 12_000 }, POOL);
  assert.match(unreachable ?? "", /waits 12 seconds before/);
  assert.doesNotMatch(unreachable ?? "", /cannot be reached/);
  assert.match(dataProblem({ error: null, heldMs: 12_000, health: health("stale"), pool: "0xother" }, POOL) ?? "", /waits 12 seconds before/);
});
