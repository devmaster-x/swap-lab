import type { BlockInfo, ChainEvent, ChainSource, PoolReserves } from "../modules/reader/chain.ts";
import type { ReaderDeps } from "../modules/reader/reader.ts";
import { checkpoints, MIGRATIONS_DIR, saveRead, type StoredEvent } from "../modules/storage/repository.ts";
import { openDb, runMigrations, type Db } from "../utils/db.ts";
import type { Logger } from "../utils/logger.ts";

export interface LogLine {
  level: string;
  msg: string;
  fields: Record<string, unknown>;
}

export function recordingLog(): { log: Logger; lines: LogLine[] } {
  const lines: LogLine[] = [];
  const add = (level: string) => (msg: string, fields: Record<string, unknown> = {}) => {
    lines.push({ level, msg, fields });
  };
  const log: Logger = {
    debug: add("debug"),
    info: add("info"),
    warn: add("warn"),
    error: add("error"),
    child: () => log,
  };
  return { log, lines };
}

/** Fails, instead of leaving a test waiting, when the work has not ended in time. */
export function within<T>(work: Promise<T>, ms = 3_000): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("still waiting")), ms)));
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

export function memoryDb(): Db {
  const db = openDb(":memory:");
  runMigrations(db, MIGRATIONS_DIR, recordingLog().log);
  return db;
}

/** What a test says about an event; the chain adds where it happened. */
export interface EventSeed {
  name: string;
  contract?: ChainEvent["contract"];
  args?: Record<string, string>;
}

export const seed = (name: string, tag = name): EventSeed => ({ name, args: { tag } });

/** A chain a test can grow, replace and disturb. */
export class FakeChain implements ChainSource {
  private blocks: Array<{ hash: string; seeds: EventSeed[] }> = [];
  private forks = 0;
  /** Runs once, inside the next request for events: the place where a real chain changes mid-read. */
  duringNextRead: (() => void) | null = null;
  failNext: Error | null = null;
  requests: Array<[number, number]> = [];
  /** Blocks whose reserves were asked for, by hash. */
  reserveRequests: string[] = [];
  /** A lagging server: a range question is silently answered only up to this block. */
  logsUpTo: number | null = null;
  /** The newest block the node admits to; null = all of them. */
  headLimit: number | null = null;

  constructor() {
    this.mine();
  }

  mine(...seeds: EventSeed[]): number {
    const number = this.blocks.length;
    this.blocks.push({ hash: `0xfork${this.forks}block${number}`, seeds });
    return number;
  }

  /** Throws away the blocks from `number` on and mines these in their place. */
  replaceFrom(number: number, ...blocks: EventSeed[][]): void {
    this.forks += 1;
    this.blocks.length = number;
    for (const seeds of blocks) this.mine(...seeds);
  }

  async head(): Promise<number> {
    if (this.failNext !== null) {
      const err = this.failNext;
      this.failNext = null;
      throw err;
    }
    return Math.min(this.blocks.length - 1, this.headLimit ?? Number.MAX_SAFE_INTEGER);
  }

  async block(number: number): Promise<BlockInfo | null> {
    const block = this.blocks[number];
    if (block === undefined) return null;
    return {
      number,
      hash: block.hash,
      parentHash: this.blocks[number - 1]?.hash ?? "0xnone",
      timestampMs: 1_000_000 + number * 2_000,
    };
  }

  async events(from: number, to: number): Promise<ChainEvent[]> {
    this.requests.push([from, to]);
    const found = this.eventsNow(from, Math.min(to, this.logsUpTo ?? to));
    const disturb = this.duringNextRead;
    this.duringNextRead = null;
    disturb?.();
    return found;
  }

  /** What the newest event that reports reserves left, up to that block; nothing before the first. */
  async reservesAt(hash: string): Promise<PoolReserves> {
    this.reserveRequests.push(hash);
    const number = this.blocks.findIndex((block) => block.hash === hash);
    if (number < 0) throw new Error("unknown block");
    const last = this.eventsNow(0, number).findLast((event) => event.args.baseReserve !== undefined);
    return { base: BigInt(last?.args.baseReserve ?? "0"), quote: BigInt(last?.args.quoteReserve ?? "0") };
  }

  eventsNow(from = 0, to = this.blocks.length - 1): ChainEvent[] {
    const found: ChainEvent[] = [];
    for (let number = from; number <= to; number++) {
      const block = this.blocks[number];
      block?.seeds.forEach((s, logIndex) => {
        found.push({
          blockNumber: number,
          blockHash: block.hash,
          txHash: `${block.hash}tx${logIndex}`,
          logIndex,
          contract: s.contract ?? "pool",
          name: s.name,
          args: s.args ?? {},
        });
      });
    }
    return found;
  }
}

export function readerDeps(chain: ChainSource, changes: Partial<ReaderDeps> = {}) {
  const { log, lines } = recordingLog();
  const deps: ReaderDeps = {
    db: memoryDb(),
    chain,
    log,
    startBlock: 1,
    quoteToken: "0xquote",
    maxBlockRange: 100,
    settleBlocks: 0,
    checkpointsKept: 10,
    now: () => 5_000,
    ...changes,
  };
  return { deps, lines };
}

export function storedEvent(changes: Partial<StoredEvent> & Pick<StoredEvent, "name" | "args">): StoredEvent {
  return {
    blockNumber: 1,
    blockHash: "0xb1",
    txHash: "0xt1",
    logIndex: 0,
    contract: "pool",
    timestampMs: 1_000,
    ...changes,
  };
}

/** Stores events as one read that reached the block `upTo`, following the newest stored position. */
export function storeEvents(db: Db, events: StoredEvent[], upTo: number, readAtMs = 0): void {
  const previous = checkpoints(db)[0] ?? null;
  const checkpoint = { blockNumber: upTo, blockHash: `0xb${upTo}` };
  saveRead(db, { events, checkpoint, previous, headBlock: upTo, readAtMs }, 10);
}
