/** Reads and checks what a caller asks for. Nothing unchecked goes further. */

import { DEFAULT_RANGE, isRangeKey, RANGE_KEYS, type RangeKey } from "../../consts/ranges.ts";
import type { EventPosition } from "../storage/repository.ts";
import { ApiRefusal } from "./errors.ts";

export const MOST_ROWS = 100;

const bad = (message: string): ApiRefusal => new ApiRefusal(400, "API_BAD_REQUEST", message);

function single(query: URLSearchParams, key: string): string | null {
  const values = query.getAll(key);
  if (values.length > 1) throw bad(`${key} is given more than once`);
  return values[0] ?? null;
}

export function rangeParam(query: URLSearchParams): RangeKey {
  const value = single(query, "range") ?? DEFAULT_RANGE;
  if (!isRangeKey(value)) throw bad(`range must be one of ${RANGE_KEYS.join(", ")}`);
  return value;
}

export function limitParam(query: URLSearchParams, fallback: number): number {
  const value = single(query, "limit");
  if (value === null) return fallback;
  const limit = /^\d{1,4}$/.test(value) ? Number(value) : 0;
  if (limit < 1 || limit > MOST_ROWS) throw bad(`limit must be a whole number from 1 to ${MOST_ROWS}`);
  return limit;
}

export function traderParam(query: URLSearchParams): string | null {
  const value = single(query, "trader");
  if (value === null) return null;
  if (!/^0x[0-9a-fA-F]{40}$/.test(value)) throw bad("trader must be a wallet address");
  return value;
}

export function beforeParam(query: URLSearchParams): EventPosition | null {
  const value = single(query, "before");
  if (value === null) return null;
  const parts = /^(\d{1,15}):(\d{1,9})$/.exec(value);
  if (parts === null) throw bad("before must be a block number and a position, as in 120:3");
  return { blockNumber: Number(parts[1]), logIndex: Number(parts[2]) };
}
