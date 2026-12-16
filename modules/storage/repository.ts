/** Every database query, in one place. */

import path from "node:path";
import { fileURLToPath } from "node:url";
import { inTransaction, isMigrated, type Db } from "../../utils/db.ts";
import { ReaderError, type ChainEvent, type ContractName } from "../reader/chain.ts";

export const MIGRATIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "migrations");

export interface StoredEvent extends ChainEvent {
  timestampMs: number;
}

export interface Checkpoint {
  blockNumber: number;
  blockHash: string;
}

export interface StoredDeployment {
  chainId: number;
  pool: string;
  faucet: string;
  startBlock: number;
  baseToken: string;
  quoteToken: string;
}

export interface ReaderStatus {
  headBlock: number;
  readBlock: number;
  readAtMs: number;
  /** When the newest block read was made; null until a block was read. */
  blockTimeMs: number | null;
}

const EVENT_COLUMNS = `block_number AS blockNumber, log_index AS logIndex, block_hash AS blockHash,
  tx_hash AS txHash, ts_ms AS timestampMs, contract, name, args`;

interface EventRow extends Omit<StoredEvent, "args" | "contract"> {
  contract: string;
  args: string;
}

function toEvent(row: EventRow): StoredEvent {
  return { ...row, contract: row.contract as ContractName, args: JSON.parse(row.args) as Record<string, string> };
}

/** False while the database is still being made or brought up to date. */
export function isReady(db: Db): boolean {
  return isMigrated(db, MIGRATIONS_DIR);
}

export function storedDeployment(db: Db): StoredDeployment | null {
  const row = db
    .prepare(
      `SELECT chain_id AS chainId, pool, faucet, start_block AS startBlock, base_token AS baseToken,
              quote_token AS quoteToken FROM deployment WHERE id = 1`,
    )
    .get() as unknown as StoredDeployment | undefined;
  return row === undefined ? null : { ...row };
}

/** Ties the database to one deployment. Data of two deployments must never mix. */
export function bindDeployment(db: Db, deployment: StoredDeployment): void {
  inTransaction(db, () => bind(db, deployment));
}

function bind(db: Db, deployment: StoredDeployment): void {
  const stored = storedDeployment(db);
  if (stored === null) {
    db.prepare(
      `INSERT INTO deployment (id, chain_id, pool, faucet, start_block, base_token, quote_token)
       VALUES (1, ?, ?, ?, ?, ?, ?)`,
    ).run(
      deployment.chainId,
      deployment.pool,
      deployment.faucet,
      deployment.startBlock,
      deployment.baseToken,
      deployment.quoteToken,
    );
    return;
  }
  const differing = (Object.keys(deployment) as Array<keyof StoredDeployment>).filter(
    (key) => String(stored[key]).toLowerCase() !== String(deployment[key]).toLowerCase(),
  );
  if (differing.length > 0) {
    throw new ReaderError(
      "STORE_OTHER_DEPLOYMENT",
      `the database belongs to another deployment (differs in ${differing.join(", ")}); use another DB_PATH`,
    );
  }
}

/** Newest first. */
export function checkpoints(db: Db): Checkpoint[] {
  const rows = db
    .prepare("SELECT block_number AS blockNumber, block_hash AS blockHash FROM checkpoints ORDER BY block_number DESC")
    .all() as unknown as Checkpoint[];
  // The database gives objects without a prototype; callers get ordinary ones.
  return rows.map((row) => ({ ...row }));
}

/**
 * Old positions are thinned, not dropped: the newest one in each stretch of this many blocks stays, so a
 * chain replaced far back does not have to be read from the start.
 */
export const ANCHOR_SPACING = 500;
const ANCHORS_KEPT = 256;

export interface Read {
  events: StoredEvent[];
  /** The position reached. */
  checkpoint: Checkpoint;
  /** The position the read started from; null for the first one. */
  previous: Checkpoint | null;
  headBlock: number;
  readAtMs: number;
  /** When the block of the position reached was made. */
  blockTimeMs?: number;
}

/** Refuses to build on a position that another program has changed in the meantime. */
function requirePosition(db: Db, previous: Checkpoint | null): void {
  const newest = checkpoints(db)[0] ?? null;
  if (newest?.blockNumber !== previous?.blockNumber || newest?.blockHash !== previous?.blockHash) {
    throw new ReaderError("READER_STORE_CHANGED", "another program changed the stored data during this read");
  }
}

/** Stores one read as a whole: its events, the position reached and the reader's status. */
export function saveRead(db: Db, read: Read, checkpointsKept: number): void {
  const insert = db.prepare(
    `INSERT INTO events (block_number, log_index, block_hash, tx_hash, ts_ms, contract, name, args)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  inTransaction(db, () => {
    requirePosition(db, read.previous);
    for (const e of read.events) {
      insert.run(
        e.blockNumber,
        e.logIndex,
        e.blockHash,
        e.txHash,
        e.timestampMs,
        e.contract,
        e.name,
        JSON.stringify(e.args),
      );
    }
    const { blockNumber, blockHash } = read.checkpoint;
    db.prepare("INSERT INTO checkpoints (block_number, block_hash) VALUES (?, ?)").run(blockNumber, blockHash);
    db.prepare(
      `DELETE FROM checkpoints
       WHERE block_number NOT IN (SELECT block_number FROM checkpoints ORDER BY block_number DESC LIMIT ?)
         AND block_number NOT IN
           (SELECT max(block_number) FROM checkpoints
              -- Numbers arrive as decimals; the stretches need whole division.
              GROUP BY block_number / CAST(? AS INTEGER) ORDER BY 1 DESC LIMIT ?)`,
    ).run(checkpointsKept, ANCHOR_SPACING, ANCHORS_KEPT);
    const { headBlock, readAtMs, blockTimeMs = null } = read;
    writeStatus(db, { headBlock, readBlock: blockNumber, readAtMs, blockTimeMs });
  });
}

/** Notes a look at the chain that found no new block. */
export function saveStatus(db: Db, previous: Checkpoint | null, status: Omit<ReaderStatus, "blockTimeMs">): void {
  inTransaction(db, () => {
    requirePosition(db, previous);
    writeStatus(db, { ...status, blockTimeMs: null });
  });
}

/** Removes everything read after this block; returns how many events went. */
export function removeAfter(db: Db, blockNumber: number): number {
  return inTransaction(db, () => cutAfter(db, blockNumber));
}

/** Goes back to an earlier position of the same chain, so that everything after it is read again. */
export function rewindTo(db: Db, previous: Checkpoint | null, to: Checkpoint): number {
  return inTransaction(db, () => {
    requirePosition(db, previous);
    const removed = cutAfter(db, to.blockNumber);
    db.prepare("INSERT OR REPLACE INTO checkpoints (block_number, block_hash) VALUES (?, ?)").run(
      to.blockNumber,
      to.blockHash,
    );
    return removed;
  });
}

function cutAfter(db: Db, blockNumber: number): number {
  db.prepare("DELETE FROM checkpoints WHERE block_number > ?").run(blockNumber);
  const removed = Number(db.prepare("DELETE FROM events WHERE block_number > ?").run(blockNumber).changes);
  // The status must never claim blocks whose data is gone.
  db.prepare("UPDATE reader_status SET read_block = min(read_block, ?)").run(blockNumber);
  return removed;
}

function writeStatus(db: Db, status: ReaderStatus): void {
  db.prepare(
    `INSERT INTO reader_status (id, head_block, read_block, read_at_ms, block_time_ms) VALUES (1, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET head_block = excluded.head_block, read_block = excluded.read_block,
       read_at_ms = excluded.read_at_ms,
       -- A look that found no new block keeps the time of the last one.
       block_time_ms = coalesce(excluded.block_time_ms, block_time_ms)`,
  ).run(status.headBlock, status.readBlock, status.readAtMs, status.blockTimeMs);
}

export function readStatus(db: Db): ReaderStatus | null {
  const row = db
    .prepare(
      `SELECT head_block AS headBlock, read_block AS readBlock, read_at_ms AS readAtMs, block_time_ms AS blockTimeMs
       FROM reader_status WHERE id = 1`,
    )
    .get() as unknown as ReaderStatus | undefined;
  return row === undefined ? null : { ...row };
}

export interface Alert {
  openedMs: number;
  /** Null while it lasts. */
  closedMs: number | null;
  message: string;
}

const ALERT_COLUMNS = "opened_ms AS openedMs, closed_ms AS closedMs, message";

/** Newest first. */
export function recentAlerts(db: Db, limit: number): Alert[] {
  const rows = db
    .prepare(`SELECT ${ALERT_COLUMNS} FROM alerts ORDER BY opened_ms DESC, id DESC LIMIT ?`)
    .all(limit) as unknown as Alert[];
  return rows.map((row) => ({ ...row }));
}

export function openAlert(db: Db): Alert | null {
  const row = db.prepare(`SELECT ${ALERT_COLUMNS} FROM alerts WHERE closed_ms IS NULL`).get() as unknown as
    | Alert
    | undefined;
  return row === undefined ? null : { ...row };
}

/** False when an alert is open already. */
export function raiseAlert(db: Db, openedMs: number, message: string): boolean {
  const insert = db.prepare("INSERT INTO alerts (opened_ms, message) VALUES (?, ?) ON CONFLICT DO NOTHING");
  return Number(insert.run(openedMs, message).changes) === 1;
}

/** False when no alert was open. */
export function closeAlert(db: Db, closedMs: number): boolean {
  const update = db.prepare("UPDATE alerts SET closed_ms = ? WHERE closed_ms IS NULL");
  return Number(update.run(closedMs).changes) === 1;
}

export function saveLook(db: Db, lookedMs: number): void {
  db.prepare(
    "INSERT INTO watch_status (id, looked_ms) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET looked_ms = excluded.looked_ms",
  ).run(lookedMs);
}

/** When the watch last looked; null when it never has. */
export function lastLook(db: Db): number | null {
  const row = db.prepare("SELECT looked_ms AS lookedMs FROM watch_status WHERE id = 1").get();
  return row === undefined ? null : Number(row.lookedMs);
}

export function registerDemoTrader(db: Db, address: string, sinceMs: number): void {
  db.prepare("INSERT INTO demo_traders (address, since_ms) VALUES (?, ?) ON CONFLICT DO NOTHING").run(
    address.toLowerCase(),
    sinceMs,
  );
}

/** The demo trader's wallets, in lower case. */
export function demoTraders(db: Db): Set<string> {
  return new Set(db.prepare("SELECT address FROM demo_traders").all().map((row) => String(row.address)));
}

export function countDemoSwapsSince(db: Db, sinceMs: number): number {
  const row = db
    .prepare(
      `SELECT count(*) AS total FROM events WHERE ts_ms >= ? AND +name = 'Swap'
       AND lower(json_extract(args, '$.trader')) IN (SELECT address FROM demo_traders)`,
    )
    .get(sinceMs);
  return Number(row?.total);
}

/** The newest events of all kinds, newest first. */
export function newestEvents(db: Db, limit: number): StoredEvent[] {
  const rows = db
    .prepare(`SELECT ${EVENT_COLUMNS} FROM events ORDER BY block_number DESC, log_index DESC LIMIT ?`)
    .all(limit) as unknown as EventRow[];
  return rows.map(toEvent);
}

/** The newest events with these names, newest first. */
export function newestEventsNamed(db: Db, names: readonly string[], limit: number): StoredEvent[] {
  const marks = names.map(() => "?").join(", ");
  const rows = db
    .prepare(
      `SELECT ${EVENT_COLUMNS} FROM events WHERE name IN (${marks})
       ORDER BY block_number DESC, log_index DESC LIMIT ?`,
    )
    .all(...names, limit) as unknown as EventRow[];
  return rows.map(toEvent);
}

/** Runs several queries against one unchanging view, while the reader may be writing. */
export function inSnapshot<T>(db: Db, work: () => T): T {
  db.exec("BEGIN");
  try {
    return work();
  } finally {
    db.exec("COMMIT");
  }
}

export const SWAPS_OF_TRADER = `SELECT ${EVENT_COLUMNS} FROM events
  WHERE name = 'Swap' AND lower(json_extract(args, '$.trader')) = ?
  ORDER BY block_number DESC, log_index DESC LIMIT ?`;

/** One wallet's trades, newest first. */
export function newestSwapsOf(db: Db, trader: string, limit: number): StoredEvent[] {
  const rows = db.prepare(SWAPS_OF_TRADER).all(trader.toLowerCase(), limit) as unknown as EventRow[];
  return rows.map(toEvent);
}

/** The newest event with one of these names from before a time. */
export function newestEventNamedBefore(db: Db, names: readonly string[], beforeMs: number): StoredEvent | null {
  const marks = names.map(() => "?").join(", ");
  const row = db
    .prepare(
      `SELECT ${EVENT_COLUMNS} FROM events WHERE ts_ms < ? AND +name IN (${marks})
       ORDER BY ts_ms DESC, block_number DESC, log_index DESC LIMIT 1`,
    )
    .get(beforeMs, ...names) as unknown as EventRow | undefined;
  return row === undefined ? null : toEvent(row);
}

export function countEventsNamedSince(db: Db, name: string, sinceMs: number): number {
  const row = db.prepare("SELECT count(*) AS total FROM events WHERE ts_ms >= ? AND +name = ?").get(sinceMs, name);
  return Number(row?.total);
}

export interface EventPosition {
  blockNumber: number;
  logIndex: number;
}

/** The newest events older than a position, newest first; from the newest when no position is given. */
export function eventsBefore(db: Db, before: EventPosition | null, limit: number): StoredEvent[] {
  if (before === null) return newestEvents(db, limit);
  const rows = db
    .prepare(
      `SELECT ${EVENT_COLUMNS} FROM events WHERE (block_number, log_index) < (?, ?)
       ORDER BY block_number DESC, log_index DESC LIMIT ?`,
    )
    .all(before.blockNumber, before.logIndex, limit) as unknown as EventRow[];
  return rows.map(toEvent);
}

/** Events with these names from a time on, oldest first. */
export function eventsNamedSince(db: Db, names: readonly string[], sinceMs: number): StoredEvent[] {
  const marks = names.map(() => "?").join(", ");
  const rows = db
    .prepare(
      `SELECT ${EVENT_COLUMNS} FROM events WHERE ts_ms >= ? AND +name IN (${marks})
       ORDER BY ts_ms, block_number, log_index`,
    )
    .all(sinceMs, ...names) as unknown as EventRow[];
  return rows.map(toEvent);
}
