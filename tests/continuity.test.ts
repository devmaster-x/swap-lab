/** A change of the pool that was never received must not go unnoticed. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { firstGap } from "../modules/pool/continuity.ts";
import { ReaderError } from "../modules/reader/chain.ts";
import { readStep, type ReaderDeps } from "../modules/reader/reader.ts";
import { checkpoints, newestEvents, readStatus } from "../modules/storage/repository.ts";
import { FakeChain, readerDeps, seed, storedEvent, type EventSeed } from "./helpers.ts";

const QUOTE = "0xquote";

/** A pool whose events carry the reserves it holds after each change, as the contract reports them. */
function pool() {
  let base = 0n;
  let quote = 0n;
  const left = (tag: string) => ({ baseReserve: String(base), quoteReserve: String(quote), tag });
  return {
    add(tag: string, addedBase: bigint, addedQuote: bigint): EventSeed {
      base += addedBase;
      quote += addedQuote;
      const args = { baseAmount: String(addedBase), quoteAmount: String(addedQuote), ...left(tag) };
      return { name: "LiquidityAdded", args };
    },
    buy(tag: string, paid: bigint, got: bigint): EventSeed {
      quote += paid;
      base -= got;
      const args = { tokenIn: QUOTE, amountIn: String(paid), amountOut: String(got), ...left(tag) };
      return { name: "Swap", args };
    },
    sell(tag: string, paid: bigint, got: bigint): EventSeed {
      base += paid;
      quote -= got;
      const args = { tokenIn: "0xbase", amountIn: String(paid), amountOut: String(got), ...left(tag) };
      return { name: "Swap", args };
    },
  };
}

const tags = (deps: ReaderDeps) => newestEvents(deps.db, 100).reverse().map((e) => e.args.tag);
const missing = (err: unknown) => err instanceof ReaderError && err.code === "READER_EVENTS_MISSING";

function history(): { chain: FakeChain; amm: ReturnType<typeof pool> } {
  const chain = new FakeChain();
  const amm = pool();
  chain.mine(amm.add("a", 1_000n, 2_000n));
  chain.mine(amm.buy("b", 100n, 40n));
  chain.mine(seed("Claimed", "c"));
  chain.mine(amm.sell("d", 30n, 60n));
  chain.mine(amm.buy("e", 50n, 20n));
  return { chain, amm };
}

test("changes that follow one another are accepted, within a read and across reads", async () => {
  const { chain } = history();
  const { deps } = readerDeps(chain, { maxBlockRange: 2, quoteToken: QUOTE });
  while (!(await readStep(deps)).caughtUp);
  assert.deepEqual(tags(deps), ["a", "b", "c", "d", "e"]);
});

test("a change left out in the middle of a read stores nothing of that read", async () => {
  const { chain } = history();
  const events = chain.events.bind(chain);
  chain.events = async (from, to) => (await events(from, to)).filter((e) => e.args.tag !== "d");
  const { deps } = readerDeps(chain, { quoteToken: QUOTE });
  await assert.rejects(readStep(deps), missing);
  assert.deepEqual([tags(deps), checkpoints(deps.db)], [[], []]);
});

test("events a lagging server left out at the end of a read are noticed at once", async () => {
  const { chain } = history();
  const { deps } = readerDeps(chain, { quoteToken: QUOTE });
  // The server answers the range only up to block 2, and nothing says that it was short.
  chain.logsUpTo = 2;
  await assert.rejects(readStep(deps), missing);
  assert.deepEqual([tags(deps), checkpoints(deps.db), readStatus(deps.db)], [[], [], null]);
  // The pool was asked about by the hash of the last block, which a server without that block cannot answer.
  assert.deepEqual(chain.reserveRequests, ["0xfork0block5"]);
  chain.logsUpTo = null;
  await readStep(deps);
  assert.deepEqual(tags(deps), ["a", "b", "c", "d", "e"]);
});

test("a read that was short keeps the earlier reads", async () => {
  const { chain, amm } = history();
  const { deps } = readerDeps(chain, { quoteToken: QUOTE });
  // The first read ends one block after the last change.
  chain.mine();
  await readStep(deps);
  chain.mine(amm.buy("f", 10n, 4n));
  chain.mine(seed("Claimed", "g"));
  chain.logsUpTo = 6;
  await assert.rejects(readStep(deps), missing);
  // The stored data was whole, so the position stays and only the last read is made again.
  assert.deepEqual([checkpoints(deps.db)[0]?.blockNumber, readStatus(deps.db)?.readBlock], [6, 6]);
  chain.logsUpTo = null;
  await readStep(deps);
  assert.deepEqual(tags(deps), ["a", "b", "c", "d", "e", "f", "g"]);
  assert.deepEqual(chain.requests.slice(-2), [
    [7, 8],
    [7, 8],
  ]);
});

/** A database from before the reserves were asked for: its first read ended short and nothing noticed. */
async function readShortUpTo(chain: FakeChain, deps: ReaderDeps, block: number): Promise<void> {
  const reservesAt = chain.reservesAt.bind(chain);
  chain.logsUpTo = block;
  chain.reservesAt = async () => reservesAt(`0xfork0block${block}`);
  await readStep(deps);
  chain.logsUpTo = null;
  chain.reservesAt = reservesAt;
}

test("events left out of an earlier read are found at the next change and read again", async () => {
  const { chain, amm } = history();
  const { deps } = readerDeps(chain, { quoteToken: QUOTE });
  await readShortUpTo(chain, deps, 2);
  assert.deepEqual([tags(deps), readStatus(deps.db)?.readBlock], [["a", "b"], 5]);
  chain.mine(amm.buy("f", 10n, 4n));
  await assert.rejects(readStep(deps), missing);
  // Back at the last change stored, with nothing claimed beyond it.
  assert.deepEqual([checkpoints(deps.db)[0]?.blockNumber, readStatus(deps.db)?.readBlock], [2, 2]);
  await readStep(deps);
  assert.deepEqual(tags(deps), ["a", "b", "c", "d", "e", "f"]);
});

test("events left out of an earlier read are found without a new change", async () => {
  const { chain } = history();
  const { deps } = readerDeps(chain, { quoteToken: QUOTE });
  await readShortUpTo(chain, deps, 2);
  chain.mine();
  await assert.rejects(readStep(deps), missing);
  assert.deepEqual([checkpoints(deps.db)[0]?.blockNumber, readStatus(deps.db)?.readBlock], [2, 2]);
  await readStep(deps);
  assert.deepEqual(tags(deps), ["a", "b", "c", "d", "e"]);
});

test("a first change that was left out is read again from the start", async () => {
  const { chain, amm } = history();
  const { deps } = readerDeps(chain, { quoteToken: QUOTE });
  await readShortUpTo(chain, deps, 0);
  chain.mine(amm.buy("f", 10n, 4n));
  await assert.rejects(readStep(deps), missing);
  assert.deepEqual(checkpoints(deps.db), []);
  await readStep(deps);
  assert.deepEqual(tags(deps), ["a", "b", "c", "d", "e", "f"]);
});

test("a server that does not have the last block fails the read instead of passing it", async () => {
  const { chain } = history();
  chain.reservesAt = async () => {
    throw new Error("block not found");
  };
  const { deps } = readerDeps(chain, { quoteToken: QUOTE });
  await assert.rejects(readStep(deps), /block not found/);
  assert.deepEqual([tags(deps), checkpoints(deps.db)], [[], []]);
});

test("each kind of change is traced back by its own arithmetic", () => {
  const amm = pool();
  const stored = (s: EventSeed, blockNumber: number) => storedEvent({ name: s.name, args: s.args!, blockNumber });
  const changes = [amm.add("a", 1_000n, 2_000n), amm.buy("b", 100n, 40n), amm.sell("c", 30n, 60n),
    amm.add("d", 5n, 7n)].map((change, index) => stored(change, index + 1));
  assert.equal(firstGap(null, changes, QUOTE), null);
  assert.equal(firstGap(changes[1]!, changes.slice(2), QUOTE), null);
  for (const left of [0, 1, 2]) {
    const found = firstGap(null, changes.filter((_, i) => i !== left), QUOTE);
    // The change after the missing one is the first that does not follow.
    assert.equal(found?.blockNumber, left + 2, `without change ${left}`);
  }
});
