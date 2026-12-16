/** The chart's time ranges. A new range is one entry here. */

export const RANGES = {
  "1H": { points: 60, stepMs: 60_000, name: "last hour" },
  "24H": { points: 96, stepMs: 15 * 60_000, name: "last 24 hours" },
  "7D": { points: 84, stepMs: 2 * 3_600_000, name: "last 7 days" },
} as const;

export type RangeKey = keyof typeof RANGES;

export const RANGE_KEYS = Object.keys(RANGES) as RangeKey[];
export const DEFAULT_RANGE: RangeKey = "24H";

export function isRangeKey(value: string): value is RangeKey {
  return Object.hasOwn(RANGES, value);
}
