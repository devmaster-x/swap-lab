/** Starts the watch that raises an alert when the chain reader falls behind or stops. */

import { healthLimits, loadConfig, PROJECT_ROOT } from "../consts/config.ts";
import { FRESH_WATCH } from "../modules/health/watch.ts";
import { watchOnce } from "../modules/health/watchdog.ts";
import { MIGRATIONS_DIR } from "../modules/storage/repository.ts";
import { openDb, runMigrations } from "../utils/db.ts";
import { loadDotEnv } from "../utils/env.ts";
import { safeError } from "../utils/errors.ts";
import { createLogger, type Logger } from "../utils/logger.ts";
import { runUntilSignal } from "../utils/signals.ts";
import { sleep } from "../utils/time.ts";

const SERVICE = "watchdog";

async function main(): Promise<void> {
  loadDotEnv(PROJECT_ROOT);
  const config = loadConfig(process.env);
  const log = createLogger(SERVICE, { level: config.logLevel, file: { dir: config.logDir } });
  const db = openDb(config.dbPath);
  runMigrations(db, MIGRATIONS_DIR, log);

  await runUntilSignal(log, async (stop) => {
    const settings = { everyMs: config.watchEveryMs, holdMs: config.alertAfterMs };
    const deps = { db, log, limits: healthLimits(config), settings, now: Date.now };
    log.info("watching", { everySec: settings.everyMs / 1000, alertAfterSec: settings.holdMs / 1000 });
    let memory = FRESH_WATCH;
    while (!stop.aborted) {
      try {
        memory = watchOnce(deps, memory);
      } catch (err) {
        log.error("a look failed", { code: "WATCH_FAILED", error: safeError(err) });
      }
      await sleep(settings.everyMs, stop);
    }
    db.close();
  });
}

function fail(log: Logger, err: unknown): void {
  const code = (err as { code?: unknown }).code;
  log.error("fatal", { code: typeof code === "string" ? code : "FATAL", error: safeError(err) });
  process.exitCode = 1;
}

main().catch((err: unknown) => fail(createLogger(SERVICE), err));
