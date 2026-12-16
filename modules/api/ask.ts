/** One question to the data service, as the pages ask it. */

import { TOO_MANY_LEAST_WAIT_MS, TOO_MANY_MOST_WAIT_MS } from "../../consts/api.ts";
import type { ApiError } from "./types.ts";

/** The longest a question waits; without a limit a silent service leaves old data looking current. */
export const ASK_LIMIT_MS = 8_000;

export class ApiProblem extends Error {
  readonly code: string;
  /** How long the service asked to wait before asking again, when it said so. */
  readonly retryAfterMs?: number;
  constructor(code: string, retryAfterMs?: number) {
    super(code);
    this.name = "ApiProblem";
    this.code = code;
    if (retryAfterMs !== undefined) this.retryAfterMs = retryAfterMs;
  }
}

const WHOLE_SECONDS = /^\d+$/;
/** The form HTTP gives dates in. Date.parse alone would also read "-5" or "1.5" as a date. */
const HTTP_DATE = /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/;

/**
 * The wait a Retry-After header names, as whole seconds or as a date, held to the pages' least and most wait
 * (`consts/api.ts`): shorter would ask again at once, longer would leave a page waiting on a typo. Anything else names none.
 */
export function retryAfterMs(header: string | null, nowMs: number): number | undefined {
  const value = header?.trim() ?? "";
  let named: number;
  if (WHOLE_SECONDS.test(value)) named = Number(value) * 1_000;
  else if (HTTP_DATE.test(value)) named = Date.parse(value) - nowMs;
  else return undefined;
  if (Number.isNaN(named)) return undefined;
  return Math.min(TOO_MANY_MOST_WAIT_MS, Math.max(TOO_MANY_LEAST_WAIT_MS, named));
}

export async function askApi<T>(url: string, signal: AbortSignal, limitMs: number = ASK_LIMIT_MS): Promise<T> {
  let response: Response;
  let body: unknown;
  try {
    response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(limitMs)]) });
    body = await response.json().catch((err: unknown) => {
      if (err instanceof SyntaxError) return null;
      throw err;
    });
  } catch (err) {
    // A question the page itself gave up is not a problem of the service.
    if (signal.aborted) throw err;
    throw new ApiProblem("API_UNREACHABLE");
  }
  if (!response.ok || body === null) {
    const wait = response.status === 429 ? retryAfterMs(response.headers.get("retry-after"), Date.now()) : undefined;
    throw new ApiProblem((body as ApiError | null)?.error?.code ?? "API_UNREACHABLE", wait);
  }
  return body as T;
}
