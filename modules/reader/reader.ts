/**
 * Reads the contracts' events into the database, one stretch of blocks at a time.
 *
 * A chain can replace its newest blocks. Before each read the stored positions are compared with the chain,
 * and everything after the newest one that still matches is removed. A read is stored only if the chain
 * stayed the same while it was made.
 *
 * A public node address is often many servers, and one that lags can answer a question about a range of
 * blocks with too few events and no error. So after the events of a range, the reader asks what the pool holds
 * at the range's last block, naming that block by its hash: a server without the block must refuse. The answer
 * has to be what the last change of the pool left behind. If it is not, a change was left out and nothing of
 * the read is stored. Every change also reports the reserves it leaves, which must follow from the change
 * before it.
 *
 * One request covers many blocks, so a chain that makes several blocks a second can be followed through a
 * node that needs a good part of a second for each answer.
 */

import type { Db } from "../../utils/db.ts";
import type { Logger } from "../../utils/logger.ts";
import { firstGap, POOL_CHANGES, reservesLeft, sameReserves } from "../pool/continuity.ts";
import {
  checkpoints,
  newestEventsNamed,
  removeAfter,
  rewindTo,
  saveRead,
  saveStatus,
  type Checkpoint,
  type StoredEvent,
} from "../storage/repository.ts";
import { ReaderError, type BlockInfo, type ChainSource } from "./chain.ts";

export interface ReaderDeps {
  db: Db;
  chain: ChainSource;
  log: Logger;
  startBlock: number;
  /** The pool's quote token: tells a purchase from a sale. */
  quoteToken: string;
  maxBlockRange: number;
  /** This many of the chain's newest blocks are left unread until more have followed them. */
  settleBlocks: number;
  checkpointsKept: number;
  now(): number;
}

export interface StepResult {
  head: number;
  /** The last block stored by this step; null if nothing new was read. */
  readTo: number | null;
  events: number;
  /** Events removed because the chain replaced their blocks. */
  removed: number;
  /** False while more blocks are waiting to be read. */
  caughtUp: boolean;
  /** The stored block the node does not have yet; null when the node is up to date. */
  waitingFor: number | null;
}

async function requireBlock(chain: ChainSource, number: number): Promise<BlockInfo> {
  const block = await chain.block(number);
  if (block === null) throw new ReaderError("READER_NO_BLOCK", `the node does not have block ${number}`);
  return block;
}

/** Removes what the chain has replaced. Returns the stored block the node is behind on, if it is. */
async function reconcile(deps: ReaderDeps, head: number): Promise<{ waitingFor: number | null; removed: number }> {
  const { db, chain, log, startBlock } = deps;
  const stored = checkpoints(db);
  const newest = stored[0];
  if (newest === undefined) return { waitingFor: null, removed: 0 };
  // A position above the node's newest block cannot be compared: the node may only be late.
  const comparable = stored.filter((p) => p.blockNumber <= head);
  const latest = comparable[0];
  if (latest === undefined) return { waitingFor: newest.blockNumber, removed: 0 };
  const matches = async (point: Checkpoint): Promise<boolean> =>
    (await requireBlock(chain, point.blockNumber)).hash === point.blockHash;
  if (await matches(latest)) {
    return { waitingFor: latest === newest ? null : newest.blockNumber, removed: 0 };
  }

  // The chain agrees up to some position and differs after it. Halving finds it in a few requests.
  let low = 1;
  let high = comparable.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (await matches(comparable[middle]!)) high = middle;
    else low = middle + 1;
  }
  // No stored position matches the chain any more: read it all again.
  const after = comparable[low]?.blockNumber ?? startBlock - 1;
  const removed = removeAfter(db, after);
  log.warn("the chain replaced blocks already read", { code: "READER_CHAIN_REPLACED", readAgainAfter: after, removed });
  return { waitingFor: null, removed };
}

/**
 * Refuses events that leave a change of the pool out: each change must follow the one before it, and the pool
 * must hold at the last block what the last change left.
 *
 * A change missing from an earlier read came after the last change stored, so the position goes back to that
 * change and the blocks after it are read again. A change missing from this read alone needs only this read
 * again.
 */
async function requireEveryChange(
  deps: ReaderDeps,
  last: Checkpoint | null,
  events: readonly StoredEvent[],
  end: BlockInfo,
): Promise<void> {
  const { db, chain, startBlock, quoteToken } = deps;
  const stored = newestEventsNamed(db, POOL_CHANGES, 1)[0] ?? null;
  const backToLastChange = (): void => {
    if (last === null) return;
    if (stored === null) removeAfter(db, startBlock - 1);
    else if (last.blockNumber > stored.blockNumber) {
      rewindTo(db, last, { blockNumber: stored.blockNumber, blockHash: stored.blockHash });
    }
  };
  const missing = (what: string): ReaderError =>
    new ReaderError("READER_EVENTS_MISSING", `${what}: a change of the pool was not received`);

  const gap = firstGap(stored, events, quoteToken);
  if (gap !== null) {
    backToLastChange();
    throw missing(`the pool's reserves do not follow at block ${gap.blockNumber}`);
  }
  const expected = reservesLeft(stored, events);
  if (expected === null || sameReserves(expected, await chain.reservesAt(end.hash))) return;
  const before = reservesLeft(stored, []);
  if (last !== null && before !== null && !sameReserves(before, await chain.reservesAt(last.blockHash))) {
    backToLastChange();
  }
  throw missing(`at block ${end.number} the pool does not hold what its last known change left`);
}

export async function readStep(deps: ReaderDeps): Promise<StepResult> {
  const { db, chain, log, startBlock, maxBlockRange, settleBlocks, checkpointsKept } = deps;
  const head = await chain.head();
  const { waitingFor, removed } = await reconcile(deps, head);
  if (waitingFor !== null) {
    return { head, readTo: null, events: 0, removed, caughtUp: true, waitingFor };
  }

  const last = checkpoints(db)[0] ?? null;
  const from = last === null ? startBlock : last.blockNumber + 1;
  /** The newest block read now. */
  const settled = head - settleBlocks;
  if (from > settled) {
    saveStatus(db, last, { headBlock: head, readBlock: from - 1, readAtMs: deps.now() });
    log.debug("nothing new to read", { head });
    return { head, readTo: null, events: 0, removed, caughtUp: true, waitingFor: null };
  }

  const to = Math.min(settled, from + maxBlockRange - 1);
  const end = await requireBlock(chain, to);
  const blocks = new Map<number, BlockInfo>([[to, end]]);
  const blockAt = async (number: number): Promise<BlockInfo> => {
    const known = blocks.get(number) ?? (await requireBlock(chain, number));
    blocks.set(number, known);
    return known;
  };
  const changed = (what: string): ReaderError =>
    new ReaderError("READER_CHAIN_CHANGED", `the chain changed during the read of blocks ${from} to ${to}: ${what}`);

  // A failure keeps the code the chain gave it: only a refused range is one that asking for fewer blocks cures.
  const events = await chain.events(from, to);

  const stored = [];
  for (const event of events) {
    if (event.blockNumber < from || event.blockNumber > to) throw changed("an event lies outside them");
    const block = await blockAt(event.blockNumber);
    if (block.hash !== event.blockHash) throw changed("an event belongs to another block");
    stored.push({ ...event, timestampMs: block.timestampMs });
  }
  if (last !== null && (await blockAt(from)).parentHash !== last.blockHash) {
    throw changed("they do not follow the last block read");
  }
  if ((await requireBlock(chain, to)).hash !== end.hash) throw changed("the last block was replaced");
  stored.sort((a, b) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex);
  await requireEveryChange(deps, last, stored, end);

  const read = { events: stored, checkpoint: { blockNumber: to, blockHash: end.hash }, previous: last };
  saveRead(db, { ...read, headBlock: head, readAtMs: deps.now(), blockTimeMs: end.timestampMs }, checkpointsKept);
  const fields = { from, to, head, events: stored.length };
  if (stored.length > 0) log.info("blocks read", fields);
  else log.debug("blocks read", fields);
  return { head, readTo: to, events: stored.length, removed, caughtUp: to === settled, waitingFor: null };
}
