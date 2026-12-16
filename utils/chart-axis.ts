/**
 * The price chart's time axis, in the visitor's time zone.
 *
 * The chart library reads every time as UTC and puts its day, month and year marks at the first value of a UTC day,
 * month or year. So each value is given to it as the zone's clock written as UTC (its wall clock): its marks then
 * fall on the zone's own midnights, and the axis, the pointer's reading, the tooltip and the table all name the
 * same date and time. The shift is worked out for each value, so a value after a clock change is shifted by the
 * offset of its own day.
 */

import { TickMarkType, type Time, type UTCTimestamp } from "lightweight-charts";
import { DATE_LOCALE, formatClock, formatDate, formatDateTime } from "./format.ts";

/** What the chart is given for a series of values, and how it reads what the chart gives back. */
export interface ChartAxis {
  /** The chart's time of each value, in the order given; every one is later than the one before. */
  times: UTCTimestamp[];
  /** The place of a chart time among the values, or -1 when it is none of them. */
  indexOf(time: Time): number;
  /** The text for a mark of the axis, or, asked for with no kind, for the reading under the pointer. */
  label(time: Time, kind?: TickMarkType): string;
}

const wallClocks = new Map<string, Intl.DateTimeFormat>();

function wallClock(zone: string): Intl.DateTimeFormat {
  let found = wallClocks.get(zone);
  if (found === undefined) {
    found = new Intl.DateTimeFormat(DATE_LOCALE, {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    wallClocks.set(zone, found);
  }
  return found;
}

/** How far the zone's clock is ahead of UTC at a moment, in milliseconds. It differs by date where clocks change. */
export function zoneOffsetMs(timeMs: number, zone: string): number {
  const whole = Math.floor(timeMs / 1000) * 1000;
  const parts = Object.fromEntries(wallClock(zone).formatToParts(whole).map(({ type, value }) => [type, value]));
  const clockAsUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
  return clockAsUtc - whole;
}

/**
 * The axis for values at `timesMs`, oldest first, in `zone` (an IANA name; left out, the visitor's own).
 *
 * When clocks are put back, the same hour of the clock comes twice, and a clock written as UTC would repeat or
 * run backwards where the library needs times that only grow. Those values are placed a second after the one
 * before, so none is lost; their labels still come from their real times.
 */
export function chartAxis(timesMs: readonly number[], zone?: string): ChartAxis {
  const own = zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  let last = -Infinity;
  const times = timesMs.map((timeMs) => {
    last = Math.max((timeMs + zoneOffsetMs(timeMs, own)) / 1000, last + 1);
    return last as UTCTimestamp;
  });
  const realMs = new Map<number, number>(times.map((time, place) => [time, timesMs[place]!]));

  return {
    times,
    indexOf: (time) => times.indexOf(time as UTCTimestamp),
    label(time, kind) {
      const known = realMs.get(Number(time));
      // A time that is none of the values is read as the clock it is written as.
      const timeMs = known ?? Number(time) * 1000;
      const labelZone = known === undefined ? "UTC" : own;
      if (kind === undefined) return formatDateTime(timeMs, labelZone);
      const timeOfDay = kind === TickMarkType.Time || kind === TickMarkType.TimeWithSeconds;
      return timeOfDay ? formatClock(timeMs, { seconds: false, zone: labelZone }) : formatDate(timeMs, labelZone);
    },
  };
}
