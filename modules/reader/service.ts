/** Checks the node before the first read, then reads for as long as the program runs. */

import type { Deployment } from "../../consts/deployment.ts";
import { REPEATS_BEFORE_ERROR } from "../../consts/programs.ts";
import { safeError } from "../../utils/errors.ts";
import type { Logger } from "../../utils/logger.ts";
import { sleep } from "../../utils/time.ts";
import type { StoredDeployment } from "../storage/repository.ts";
import { ReaderError } from "./chain.ts";
import { readStep, type ReaderDeps } from "./reader.ts";

const LONGEST_WAIT_MS = 30_000;
/** Larger requests are tried again only after this many reads in a row, so a node's limit is not hit at once. */
const GOOD_READS_BEFORE_MORE = 10;
/** A node may be late in showing a new contract; after this many looks it is taken to be missing. */
const CONTRACT_LOOKS = 5;
/** Failures that a busy chain, a lagging server of the node or a second program cause now and then. */
const PASSING = new Set(["READER_CHAIN_CHANGED", "READER_STORE_CHANGED", "READER_EVENTS_MISSING", "READER_NODE_LAGGING"]);
/**
 * A node that is a little late needs one interval to catch up; waiting longer at each look would only fall further
 * behind. Once it has stayed late for as many looks as turn a passing failure into an error, it is no longer a
 * little late, and the wait grows as after any other failure.
 */
const ONE_INTERVAL = new Set(["READER_NODE_LAGGING"]);

export interface NodeFacts {
  chainId(): Promise<number>;
  hasContract(address: string): Promise<boolean>;
  poolTokens(): Promise<{ baseToken: string; quoteToken: string }>;
}

/** Refuses to start on another chain, or where the contracts are not. */
export async function verifyDeployment(node: NodeFacts, deployment: Deployment): Promise<StoredDeployment> {
  const chainId = await node.chainId();
  if (chainId !== deployment.chainId) {
    throw new ReaderError(
      "READER_WRONG_CHAIN",
      `the node is on chain ${chainId}, the deployment is on ${deployment.chainId}`,
    );
  }
  for (const name of ["pool", "faucet"] as const) {
    if (!(await node.hasContract(deployment[name]))) {
      throw new ReaderError("READER_NO_CONTRACT", `there is no contract at the ${name} address ${deployment[name]}`);
    }
  }
  return { ...deployment, ...(await node.poolTokens()) };
}

/** The wait after a number of failed reads in a row: it doubles up to a limit. */
export function waitAfterFailures(pollMs: number, failures: number): number {
  return Math.min(pollMs * 2 ** Math.min(failures, 16), Math.max(pollMs, LONGEST_WAIT_MS));
}

export interface ServiceDeps {
  log: Logger;
  pollMs: number;
  /** Removed from every logged error. */
  secrets: readonly string[];
  /** Replaced by tests. */
  pause?: (ms: number, signal: AbortSignal) => Promise<void>;
}

const codeOf = (err: unknown): string => (err instanceof ReaderError ? err.code : "READER_FAILED");

/**
 * Verifies the deployment, trying again while the node does not answer. Another chain stops the program at
 * once. Returns null when told to stop first.
 */
export async function connect(
  node: NodeFacts,
  deployment: Deployment,
  deps: ServiceDeps,
  signal: AbortSignal,
): Promise<StoredDeployment | null> {
  const pause = deps.pause ?? sleep;
  let failures = 0;
  let missing = 0;
  while (!signal.aborted) {
    try {
      return await verifyDeployment(node, deployment);
    } catch (err) {
      const code = codeOf(err);
      if (code === "READER_WRONG_CHAIN") throw err;
      if (code === "READER_NO_CONTRACT" && ++missing >= CONTRACT_LOOKS) throw err;
      failures += 1;
      deps.log.error("node not ready", { code, failures, error: safeError(err, deps.secrets) });
      await pause(waitAfterFailures(deps.pollMs, failures), signal);
    }
  }
  return null;
}

export type RunDeps = ReaderDeps & ServiceDeps;

export async function runReader(deps: RunDeps, signal: AbortSignal): Promise<void> {
  const pause = deps.pause ?? sleep;
  let failures = 0;
  let waits = 0;
  let goodReads = 0;
  // Public nodes limit how much one request may ask for: smaller after a refused range, larger again after
  // success. Other failures leave the size alone: on a fast chain, small requests could not keep up.
  let range = deps.maxBlockRange;
  while (!signal.aborted) {
    try {
      const { caughtUp, head, waitingFor } = await readStep({ ...deps, maxBlockRange: range });
      if (failures > 0) deps.log.info("reading again", { afterFailures: failures });
      failures = 0;
      goodReads += 1;
      if (goodReads >= GOOD_READS_BEFORE_MORE) {
        goodReads = 0;
        range = Math.min(deps.maxBlockRange, range * 2);
      }
      if (waitingFor === null) {
        waits = 0;
      } else {
        waits += 1;
        const fields = { code: "READER_NODE_BEHIND", head, storedBlock: waitingFor, looks: waits };
        if (waits === 1) deps.log.warn("the node is behind the stored data", fields);
        else if (waits % REPEATS_BEFORE_ERROR === 0) deps.log.error("the node stays behind the stored data", fields);
      }
      if (caughtUp) await pause(deps.pollMs, signal);
    } catch (err) {
      failures += 1;
      goodReads = 0;
      const code = codeOf(err);
      const passing = PASSING.has(code);
      if (code === "READER_RANGE_FAILED") range = Math.max(1, Math.floor(range / 2));
      const fields = { code, failures, nextRange: range, error: safeError(err, deps.secrets) };
      if (passing && failures < REPEATS_BEFORE_ERROR) deps.log.warn("read repeated", fields);
      else deps.log.error("read failed", fields);
      const oneInterval = ONE_INTERVAL.has(code) && failures < REPEATS_BEFORE_ERROR;
      await pause(oneInterval ? deps.pollMs : waitAfterFailures(deps.pollMs, failures), signal);
    }
  }
}
