/**
 * How numbers, addresses and times are written on the pages. Every time on the pages, the chart's axis included,
 * is written by the time functions here, in the zone given (an IANA name such as "Europe/Berlin") or, left out,
 * in the visitor's own.
 */

const grouped = (whole: string): string => whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/**
 * An amount in smallest units, written with a fixed number of decimals. Extra digits are cut, never rounded
 * up, so a page cannot promise or offer more than there is.
 */
export function formatUnitsFixed(units: bigint, decimals: number, places: number): string {
  const sign = units < 0n ? "-" : "";
  const digits = (units < 0n ? -units : units).toString().padStart(decimals + 1, "0");
  const whole = grouped(digits.slice(0, digits.length - decimals));
  const fraction = digits.slice(digits.length - decimals).slice(0, places).padEnd(places, "0");
  return `${sign}${whole}${places > 0 ? `.${fraction}` : ""}`;
}

export function formatNumber(value: number, places: number): string {
  return value.toLocaleString("en-US", { minimumFractionDigits: places, maximumFractionDigits: places });
}

/** A share as a percentage: 0.0123 is "1.23%". */
export function formatPercent(share: number, places = 2): string {
  return `${formatNumber(share * 100, places)}%`;
}

/** A share given in hundredths of a percent: 250 is "2.5%". */
export function formatBps(bps: number | bigint): string {
  return `${(Number(bps) / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;
}

export function shortHex(value: string): string {
  return value.length > 12 ? `${value.slice(0, 6)}…${value.slice(-4)}` : value;
}

/** The locales of the written forms: a 24-hour clock ("14:03") and a month name before the day ("Dec 1"). */
export const CLOCK_LOCALE = "en-GB";
export const DATE_LOCALE = "en-US";

/** The time of day: "14:03:07", or "14:03" without seconds. */
export function formatClock(timeMs: number, options: { seconds?: boolean; zone?: string } = {}): string {
  const { seconds = true, zone } = options;
  return new Date(timeMs).toLocaleTimeString(CLOCK_LOCALE, {
    hour: "2-digit",
    minute: "2-digit",
    second: seconds ? "2-digit" : undefined,
    timeZone: zone,
  });
}

/** The day of the month: "Dec 1". */
export function formatDate(timeMs: number, zone?: string): string {
  return new Date(timeMs).toLocaleDateString(DATE_LOCALE, { month: "short", day: "numeric", timeZone: zone });
}

/** The date and the time of day: "Dec 1, 14:03:07". */
export function formatDateTime(timeMs: number, zone?: string): string {
  return `${formatDate(timeMs, zone)}, ${formatClock(timeMs, { zone })}`;
}

const sameDay = (aMs: number, bMs: number, zone?: string): boolean => {
  const key = (timeMs: number): string =>
    new Date(timeMs).toLocaleDateString(DATE_LOCALE, { year: "numeric", month: "numeric", day: "numeric", timeZone: zone });
  return key(aMs) === key(bMs);
};

/** The time of day, with the date when it is not the day of `nowMs`. */
export function formatTime(timeMs: number, nowMs: number, zone?: string): string {
  return sameDay(timeMs, nowMs, zone) ? formatClock(timeMs, { zone }) : formatDateTime(timeMs, zone);
}

/** A length of time in its largest handy unit, cut and not rounded. */
export function formatDuration(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  if (seconds < 120) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 120) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h`;
}

export function formatAge(ageMs: number): string {
  return `${formatDuration(ageMs)} ago`;
}
