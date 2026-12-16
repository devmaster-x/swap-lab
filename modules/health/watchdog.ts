/** One look at the reader: keeps the alert list true and logs each alert and its end once. */

import type { Db } from "../../utils/db.ts";
import type { Logger } from "../../utils/logger.ts";
import { closeAlert, openAlert, raiseAlert, readStatus, saveLook } from "../storage/repository.ts";
import { readerHealth, type HealthLimits } from "./reader-health.ts";
import { watchStep, type WatchMemory, type WatchSettings } from "./watch.ts";

export interface WatchDeps {
  db: Db;
  log: Logger;
  limits: HealthLimits;
  settings: WatchSettings;
  now(): number;
}

export function watchOnce(deps: WatchDeps, memory: WatchMemory): WatchMemory {
  const { db, log, limits, settings } = deps;
  const nowMs = deps.now();
  const health = readerHealth(readStatus(db), nowMs, limits);
  const alert = openAlert(db);
  const { memory: next, action } = watchStep(memory, health, nowMs, alert !== null, settings);
  if (action?.kind === "open") {
    // Another watch may have raised it a moment ago; only the one that stores it says so.
    if (raiseAlert(db, action.sinceMs, action.message)) {
      log.error(`alert: ${action.message}`, { code: "WATCH_ALERT", state: health.state });
    }
  } else if (action?.kind === "close" && closeAlert(db, nowMs)) {
    const downSec = alert === null ? null : Math.round((nowMs - alert.openedMs) / 1000);
    log.info("recovered", { code: "WATCH_RECOVERED", downSec });
  }
  saveLook(db, nowMs);
  return next;
}
