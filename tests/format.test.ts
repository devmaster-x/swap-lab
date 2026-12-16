/** Times and dates are written one way on every page, in the zone asked for. */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { formatClock, formatDate, formatDateTime, formatTime } from "../utils/format.ts";

const at = (...date: Parameters<typeof Date.UTC>): number => Date.UTC(...date);

test("a clock is 24-hour, with seconds unless asked without", () => {
  const evening = at(2026, 11, 1, 18, 5, 9);
  assert.equal(formatClock(evening, { zone: "UTC" }), "18:05:09");
  assert.equal(formatClock(evening, { zone: "UTC", seconds: false }), "18:05");
  assert.equal(formatClock(at(2026, 11, 1), { zone: "UTC" }), "00:00:00");
  assert.equal(formatClock(evening, { zone: "America/Los_Angeles" }), "10:05:09");
  assert.equal(formatClock(evening, { zone: "Pacific/Auckland", seconds: false }), "07:05");
});

test("a date is the month's short name and the day", () => {
  assert.equal(formatDate(at(2026, 11, 1, 3), "UTC"), "Dec 1");
  assert.equal(formatDate(at(2026, 11, 1, 3), "America/Los_Angeles"), "Nov 30");
  assert.equal(formatDateTime(at(2026, 11, 1, 3, 4, 5), "America/Los_Angeles"), "Nov 30, 19:04:05");
  assert.equal(formatDateTime(at(2026, 5, 9, 12), "Europe/Berlin"), "Jun 9, 14:00:00");
});

test("a time carries its date only when it is not on the day asked about, in the zone's own days", () => {
  const evening = at(2026, 11, 1, 3);
  const later = at(2026, 11, 1, 20);
  // 3 am UTC on Dec 1 is 7 pm on Nov 30 in Los Angeles: the same day as 6 am UTC, the day before 8 pm UTC.
  assert.equal(formatTime(evening, at(2026, 11, 1, 6), "America/Los_Angeles"), "19:00:00");
  assert.equal(formatTime(evening, later, "America/Los_Angeles"), "Nov 30, 19:00:00");
  assert.equal(formatTime(evening, later, "UTC"), "03:00:00");
  assert.equal(formatTime(evening, at(2026, 11, 3), "UTC"), "Dec 1, 03:00:00");
});

test("the same day of another year is not today", () => {
  assert.equal(formatTime(at(2025, 11, 1, 3), at(2026, 11, 1, 3), "UTC"), "Dec 1, 03:00:00");
});

test("without a zone the visitor's own zone is used", (t) => {
  const before = process.env.TZ;
  t.after(() => {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  });
  process.env.TZ = "Asia/Tokyo";
  assert.equal(formatClock(at(2026, 11, 1, 3)), "12:00:00");
  assert.equal(formatDate(at(2026, 11, 1, 18)), "Dec 2");
  assert.equal(formatTime(at(2026, 11, 1, 3), at(2026, 11, 1, 10)), "12:00:00");
});

test("a locale is named in utils/format.ts and nowhere else in the app", () => {
  const root = path.resolve(import.meta.dirname, "..");
  const named: string[] = [];
  for (const folder of ["app", "components", "consts", "modules", "utils"]) {
    for (const file of fs.readdirSync(path.join(root, folder), { recursive: true, encoding: "utf8" })) {
      const relative = path.join(folder, file).replaceAll("\\", "/");
      if (!/\.tsx?$/.test(file) || relative === "utils/format.ts" || relative === "consts/abi.ts") continue;
      if (/["'`][a-z]{2}-[A-Z]{2}["'`]/.test(fs.readFileSync(path.join(root, relative), "utf8"))) named.push(relative);
    }
  }
  assert.deepEqual(named, []);
});
