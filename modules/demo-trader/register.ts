/**
 * Notes the demo trader's wallet where the pages read from, before it trades. Its trades are labelled only
 * there, so a database that the chain reader does not fill for this deployment is not accepted.
 */

import type { Deployment } from "../../consts/deployment.ts";
import type { Db } from "../../utils/db.ts";
import type { Logger } from "../../utils/logger.ts";
import { registerDemoTrader, storedDeployment } from "../storage/repository.ts";

const LOOK_AGAIN_MS = 5_000;
/** After this many looks the wait is reported as an error: the setting is probably wrong. */
const LOOKS_BEFORE_ERROR = 12;

export interface Registration {
  db: Db;
  deployment: Deployment;
  address: string;
  log: Logger;
  now(): number;
  pause(ms: number, signal: AbortSignal): Promise<void>;
}

function filledFor(db: Db, deployment: Deployment): boolean {
  const stored = storedDeployment(db);
  return (
    stored !== null &&
    stored.chainId === deployment.chainId &&
    stored.pool.toLowerCase() === deployment.pool.toLowerCase()
  );
}

/** Returns false when told to stop before the wallet could be noted. */
export async function registerWhenReady(registration: Registration, signal: AbortSignal): Promise<boolean> {
  const { db, deployment, address, log, now, pause } = registration;
  for (let looks = 1; !signal.aborted; looks++) {
    if (filledFor(db, deployment)) {
      registerDemoTrader(db, address, now());
      return true;
    }
    const fields = { code: "TRADER_NO_STORE", looks };
    const message = "waiting for the chain reader to fill the database at DB_PATH for this deployment";
    if (looks === 1) log.warn(message, fields);
    else if (looks % LOOKS_BEFORE_ERROR === 0) log.error(message, fields);
    await pause(LOOK_AGAIN_MS, signal);
  }
  return false;
}
