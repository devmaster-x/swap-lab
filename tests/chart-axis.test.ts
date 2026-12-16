/** The time axis of the price chart, its pointer reading, tooltip and table name the same time in any zone. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { TickMarkType, type UTCTimestamp } from "lightweight-charts";
import { chartAxis, zoneOffsetMs } from "../utils/chart-axis.ts";
import { formatClock, formatDate, formatDateTime } from "../utils/format.ts";

const HOUR = 3_600_000;
const ZONES = ["UTC", "America/Los_Angeles", "Europe/Berlin", "Pacific/Auckland"];

/** Milliseconds since 1970 of a UTC date; the month counts from 0. */
const at = (...date: Parameters<typeof Date.UTC>): number => Date.UTC(...date);

/** A series of values every `stepMs` from `fromMs` to `toMs`. */
function every(stepMs: number, fromMs: number, toMs: number): number[] {
  const times: number[] = [];
  for (let time = fromMs; time <= toMs; time += stepMs) times.push(time);
  return times;
}

test("the zone's offset is read for the moment asked, so clock changes are followed", () => {
  assert.equal(zoneOffsetMs(at(2026, 11, 1), "America/Los_Angeles"), -8 * HOUR);
  assert.equal(zoneOffsetMs(at(2026, 6, 1), "America/Los_Angeles"), -7 * HOUR);
  assert.equal(zoneOffsetMs(at(2026, 11, 1), "Europe/Berlin"), HOUR);
  assert.equal(zoneOffsetMs(at(2026, 6, 1), "Europe/Berlin"), 2 * HOUR);
  assert.equal(zoneOffsetMs(at(2026, 11, 1), "Pacific/Auckland"), 13 * HOUR);
  assert.equal(zoneOffsetMs(at(2026, 6, 1), "Pacific/Auckland"), 12 * HOUR);
  assert.equal(zoneOffsetMs(at(2026, 11, 1), "UTC"), 0);
});

test("each value is given to the chart as the zone's clock written as UTC", () => {
  const winter = at(2026, 11, 1);
  const written: Record<string, number> = {
    UTC: at(2026, 11, 1),
    "America/Los_Angeles": at(2026, 10, 30, 16),
    "Europe/Berlin": at(2026, 11, 1, 1),
    "Pacific/Auckland": at(2026, 11, 1, 13),
  };
  for (const zone of ZONES) {
    assert.deepEqual(chartAxis([winter], zone).times.map((time) => time * 1000), [written[zone]], zone);
  }
});

test("the shift follows each value's own clock change, before and after it", () => {
  // Los Angeles put its clocks forward at 10:00 UTC on 8 March 2026, Berlin at 01:00 UTC on 29 March 2026.
  const losAngeles = chartAxis([at(2026, 2, 8, 9), at(2026, 2, 8, 10)], "America/Los_Angeles");
  assert.deepEqual(losAngeles.times.map((time) => time * 1000), [at(2026, 2, 8, 1), at(2026, 2, 8, 3)]);
  const berlin = chartAxis([at(2026, 2, 29, 0, 30), at(2026, 2, 29, 1, 30)], "Europe/Berlin");
  assert.deepEqual(berlin.times.map((time) => time * 1000), [at(2026, 2, 29, 1, 30), at(2026, 2, 29, 3, 30)]);
});

/** The places the library would put a day mark: a value whose UTC date differs from the one before it. */
const dayMarks = (times: readonly UTCTimestamp[]): number[] =>
  times.flatMap((time, place) =>
    place > 0 && new Date(time * 1000).getUTCDate() !== new Date(times[place - 1]! * 1000).getUTCDate() ? [place] : [],
  );

test("the library's day marks fall on the zone's own midnights and name the zone's date", () => {
  const times = every(HOUR, at(2026, 10, 29), at(2026, 11, 2, 23));
  for (const zone of ZONES) {
    const axis = chartAxis(times, zone);
    const midnights = times.flatMap((timeMs, place) => (place > 0 && formatClock(timeMs, { zone }) === "00:00:00" ? [place] : []));
    assert.deepEqual(dayMarks(axis.times), midnights, `every mark is a midnight of ${zone}, and no midnight is missed`);
    for (const place of midnights) {
      assert.equal(axis.label(axis.times[place]!, TickMarkType.DayOfMonth), formatDate(times[place]!, zone), zone);
    }
  }
  const losAngeles = chartAxis(times, "America/Los_Angeles");
  assert.deepEqual(
    dayMarks(losAngeles.times).map((place) => losAngeles.label(losAngeles.times[place]!, TickMarkType.DayOfMonth)),
    ["Nov 29", "Nov 30", "Dec 1", "Dec 2"],
  );
});

test("the axis, the pointer's reading, the tooltip and the table all name the same time", () => {
  const times = [at(2026, 11, 1, 3), at(2026, 11, 1, 18, 30), at(2026, 5, 1, 3), at(2027, 0, 1)];
  for (const zone of ZONES) {
    const axis = chartAxis(times, zone);
    times.forEach((timeMs, place) => {
      const time = axis.times[place]!;
      // The tooltip and the table write a value's time with these functions, in the visitor's zone.
      assert.equal(axis.label(time), formatDateTime(timeMs, zone), `the pointer at ${timeMs} in ${zone}`);
      assert.equal(axis.label(time, TickMarkType.Time), formatClock(timeMs, { seconds: false, zone }), `a time in ${zone}`);
      assert.equal(axis.label(time, TickMarkType.TimeWithSeconds), formatClock(timeMs, { seconds: false, zone }), zone);
      for (const kind of [TickMarkType.DayOfMonth, TickMarkType.Month, TickMarkType.Year]) {
        assert.equal(axis.label(time, kind), formatDate(timeMs, zone), `a mark of kind ${kind} in ${zone}`);
      }
    });
  }
});

test("a visitor west of UTC reads the evening before as the day before", () => {
  const evening = chartAxis([at(2026, 11, 1, 3)], "America/Los_Angeles");
  assert.equal(evening.label(evening.times[0]!), "Nov 30, 19:00:00");
  assert.equal(evening.label(evening.times[0]!, TickMarkType.DayOfMonth), "Nov 30");
  assert.equal(evening.label(evening.times[0]!, TickMarkType.Time), "19:00");
});

test("where clocks are put back every value is kept, in order, and reads its real time", () => {
  // Los Angeles put its clocks back at 09:00 UTC on 1 November 2026: 01:00 to 02:00 came twice.
  const times = every(60_000, at(2026, 10, 1, 8, 30), at(2026, 10, 1, 9, 30));
  const axis = chartAxis(times, "America/Los_Angeles");
  assert.equal(axis.times.length, times.length);
  axis.times.forEach((time, place) => {
    if (place > 0) assert.ok(time > axis.times[place - 1]!, `value ${place} is later than the one before`);
    assert.equal(axis.indexOf(time), place);
  });
  const clock = (utcMinutes: number): string => axis.label(axis.times[utcMinutes - 8 * 60 - 30]!, TickMarkType.Time);
  assert.equal(clock(8 * 60 + 59), "01:59");
  assert.equal(clock(9 * 60), "01:00");
  assert.equal(clock(9 * 60 + 30), "01:30");
});

test("a time that is none of the values is found nowhere and read as the clock it is written as", () => {
  const axis = chartAxis([at(2026, 11, 1)], "Europe/Berlin");
  const other = (at(2026, 11, 1, 18, 30) / 1000) as UTCTimestamp;
  assert.equal(axis.indexOf(other), -1);
  assert.equal(axis.label(other, TickMarkType.Time), "18:30");
  assert.equal(axis.label(other), "Dec 1, 18:30:00");
});

test("without a zone the visitor's own zone is used", (t) => {
  const before = process.env.TZ;
  t.after(() => {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  });
  const evening = at(2026, 11, 1, 3);
  process.env.TZ = "America/Los_Angeles";
  const losAngeles = chartAxis([evening]);
  assert.equal(losAngeles.times[0]! * 1000, at(2026, 10, 30, 19));
  assert.equal(losAngeles.label(losAngeles.times[0]!), "Nov 30, 19:00:00");
  process.env.TZ = "Asia/Tokyo";
  const tokyo = chartAxis([evening]);
  assert.equal(tokyo.times[0]! * 1000, at(2026, 11, 1, 12));
  assert.equal(tokyo.label(tokyo.times[0]!), "Dec 1, 12:00:00");
});
