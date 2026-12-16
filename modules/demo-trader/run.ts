/** Repeats the demo trader's step for as long as the program runs. */

import { REPEATS_BEFORE_ERROR } from "../../consts/programs.ts";
import { safeError } from "../../utils/errors.ts";
import type { Logger } from "../../utils/logger.ts";
import { sleep } from "../../utils/time.ts";
import { TraderError, type StepOutcome } from "./trader.ts";

const LONGEST_WAIT_MS = 600_000;

export interface TraderRun {
  step(): Promise<StepOutcome>;
  log: Logger;
  /** The usual wait between two trades; each one is from half to one and a half times this. */
  everyMs: number;
  /** Removed from every logged error: the wallet's key and the node's address. */
  secrets: readonly string[];
  random(): number;
  /** Replaced by tests. */
  pause?: (ms: number, signal: AbortSignal) => Promise<void>;
}

export async function runTrader(run: TraderRun, signal: AbortSignal): Promise<void> {
  const pause = run.pause ?? sleep;
  let failures = 0;
  while (!signal.aborted) {
    let waitMs: number;
    try {
      const outcome = await run.step();
      failures = 0;
      // After a claim the first trade follows at once.
      waitMs = outcome === "claimed" ? 0 : Math.round(run.everyMs * (0.5 + run.random()));
    } catch (err) {
      const code = err instanceof TraderError ? err.code : "TRADER_FAILED";
      // Another network will not become the right one by waiting.
      if (code === "TRADER_WRONG_CHAIN") throw err;
      failures += 1;
      waitMs = Math.min(run.everyMs * 2 ** Math.min(failures, 16), Math.max(run.everyMs, LONGEST_WAIT_MS));
      const fields = { code, failures, error: safeError(err, run.secrets) };
      if (failures < REPEATS_BEFORE_ERROR) run.log.warn("a step failed", fields);
      else run.log.error("the demo trader keeps failing", fields);
    }
    await pause(waitMs, signal);
  }
}
