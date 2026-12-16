import assert from "node:assert/strict";
import { test } from "node:test";
import { ReaderError } from "../modules/reader/chain.ts";
import { readStep, type ReaderDeps } from "../modules/reader/reader.ts";
import { checkpoints, newestEvents, readStatus, removeAfter } from "../modules/storage/repository.ts";
import { FakeChain, readerDeps, seed } from "./helpers.ts";

/** Everything stored, oldest first. */
const stored = (deps: ReaderDeps) => newestEvents(deps.db, 1_000).reverse();
const tags = (deps: ReaderDeps) => stored(deps).map((e) => e.args.tag);
const code = (expected: string) => (err: unknown) => err instanceof ReaderError && err.code === expected;

function chainWith(...names: string[]): FakeChain {
  const chain = new FakeChain();
  for (const name of names) chain.mine(seed("Swap", name));
  return chain;
}

async function readAll(deps: ReaderDeps): Promise<void> {
  while (!(await readStep(deps)).caughtUp);
}

test("stores the events in order, with block times and the position reached", async () => {
  const chain = new FakeChain();
  chain.mine(seed("LiquidityAdded", "a"), seed("Swap", "b"));
  chain.mine();
  chain.mine(seed("Paused", "c"));
  const { deps } = readerDeps(chain);
  const result = await readStep(deps);
  assert.deepEqual(result, { head: 3, readTo: 3, events: 3, removed: 0, caughtUp: true, waitingFor: null });
  assert.deepEqual(tags(deps), ["a", "b", "c"]);
  assert.deepEqual(
    stored(deps).map((e) => [e.blockNumber, e.logIndex, e.timestampMs]),
    [
      [1, 0, 1_002_000],
      [1, 1, 1_002_000],
      [3, 0, 1_006_000],
    ],
  );
  assert.deepEqual(checkpoints(deps.db), [{ blockNumber: 3, blockHash: "0xfork0block3" }]);
  const status = { headBlock: 3, readBlock: 3, readAtMs: 5_000, blockTimeMs: 1_006_000 };
  assert.deepEqual(readStatus(deps.db), status);
});

test("reads nothing before the start block", async () => {
  const { deps } = readerDeps(chainWith("a", "b", "c"), { startBlock: 2 });
  await readStep(deps);
  assert.deepEqual(tags(deps), ["b", "c"]);
});

test("asks for no more blocks at once than allowed, and carries on where it stopped", async () => {
  const chain = chainWith("a", "b", "c", "d", "e");
  const { deps } = readerDeps(chain, { maxBlockRange: 2 });
  assert.equal((await readStep(deps)).caughtUp, false);
  await readAll(deps);
  assert.deepEqual(chain.requests, [
    [1, 2],
    [3, 4],
    [5, 5],
  ]);
  assert.deepEqual(tags(deps), ["a", "b", "c", "d", "e"]);
});

test("a second reader on the same database stores nothing twice", async () => {
  const chain = chainWith("a", "b");
  const { deps } = readerDeps(chain);
  await readStep(deps);
  chain.mine(seed("Swap", "c"));
  await readStep({ ...deps });
  assert.deepEqual(tags(deps), ["a", "b", "c"]);
});

test("with no new block it keeps the data and notes that it looked", async () => {
  const chain = chainWith("a");
  let time = 10;
  const { deps } = readerDeps(chain, { now: () => time });
  await readStep(deps);
  time = 20;
  const result = await readStep(deps);
  assert.equal(result.readTo, null);
  assert.deepEqual(readStatus(deps.db), { headBlock: 1, readBlock: 1, readAtMs: 20, blockTimeMs: 1_002_000 });
  assert.equal(chain.requests.length, 1);
});

test("replaced blocks are removed and read again", async () => {
  const chain = chainWith("a", "b");
  const { deps, lines } = readerDeps(chain);
  await readStep(deps);
  chain.mine(seed("Swap", "old"));
  await readStep(deps);
  chain.replaceFrom(3, [seed("Swap", "new")], [seed("Swap", "later")]);
  const result = await readStep(deps);
  assert.equal(result.removed, 1);
  assert.deepEqual(tags(deps), ["a", "b", "new", "later"]);
  assert.ok(lines.some((l) => l.level === "warn" && l.fields.code === "READER_CHAIN_REPLACED"));
});

test("a replacement of the same length is noticed", async () => {
  const chain = chainWith("a");
  const { deps } = readerDeps(chain);
  await readStep(deps);
  chain.mine(seed("Swap", "old"));
  await readStep(deps);
  chain.replaceFrom(2, [seed("Swap", "new")]);
  await readStep(deps);
  assert.deepEqual(tags(deps), ["a", "new"]);
});

test("when no stored position matches, everything is read again", async () => {
  const chain = chainWith("a", "b", "c");
  const { deps } = readerDeps(chain, { maxBlockRange: 1, checkpointsKept: 2 });
  await readAll(deps);
  assert.equal(checkpoints(deps.db).length, 2);
  chain.replaceFrom(1, [seed("Swap", "x")], [seed("Swap", "y")], [seed("Swap", "z")]);
  await readAll(deps);
  assert.deepEqual(tags(deps), ["x", "y", "z"]);
});

test("a node that is behind keeps the data and reads nothing", async () => {
  const chain = chainWith("a", "b", "c");
  const { deps } = readerDeps(chain, { maxBlockRange: 1 });
  await readAll(deps);
  chain.headLimit = 2;
  const behind = await readStep(deps);
  assert.deepEqual(behind, { head: 2, readTo: null, events: 0, removed: 0, caughtUp: true, waitingFor: 3 });
  chain.headLimit = 0;
  assert.equal((await readStep(deps)).waitingFor, 3);
  assert.deepEqual(tags(deps), ["a", "b", "c"]);
});

test("a read during which the chain changes stores nothing", async () => {
  const chain = chainWith("a");
  const { deps } = readerDeps(chain);
  chain.duringNextRead = () => chain.replaceFrom(1, [seed("Swap", "new")]);
  await assert.rejects(readStep(deps), code("READER_CHAIN_CHANGED"));
  assert.deepEqual(tags(deps), []);
  assert.deepEqual(checkpoints(deps.db), []);
  await readStep(deps);
  assert.deepEqual(tags(deps), ["new"]);
});

test("a change is noticed even when the read found no events", async () => {
  const chain = new FakeChain();
  chain.mine();
  const { deps } = readerDeps(chain);
  chain.duringNextRead = () => chain.replaceFrom(1, [seed("Swap", "new")]);
  await assert.rejects(readStep(deps), code("READER_CHAIN_CHANGED"));
  assert.deepEqual(checkpoints(deps.db), []);
});

test("an event from a block that is not the chain's is refused", async () => {
  const chain = chainWith("a", "b");
  const events = chain.events.bind(chain);
  chain.events = async (from, to) =>
    (await events(from, to)).map((e) => (e.blockNumber === 1 ? { ...e, blockHash: "0xother" } : e));
  const { deps } = readerDeps(chain);
  await assert.rejects(readStep(deps), code("READER_CHAIN_CHANGED"));
  assert.deepEqual(tags(deps), []);
});

test("an event outside the blocks asked for is refused", async () => {
  const chain = chainWith("a", "b");
  const events = chain.events.bind(chain);
  chain.events = async () => events(1, 2);
  const { deps } = readerDeps(chain, { maxBlockRange: 1 });
  await assert.rejects(readStep(deps), code("READER_CHAIN_CHANGED"));
});

test("new blocks that do not follow the last one read are refused", async () => {
  const chain = chainWith("a", "b");
  const { deps } = readerDeps(chain);
  await readStep(deps);
  chain.mine(seed("Swap", "c"));
  // The chain is replaced after the positions were compared and before the new blocks are read.
  const block = chain.block.bind(chain);
  let compared = false;
  chain.block = async (number) => {
    const answer = await block(number);
    if (!compared && number === 2) {
      compared = true;
      chain.replaceFrom(1, [seed("Swap", "x")], [seed("Swap", "y")], [seed("Swap", "z")]);
    }
    return answer;
  };
  await assert.rejects(readStep(deps), code("READER_CHAIN_CHANGED"));
  assert.deepEqual(tags(deps), ["a", "b"]);
  await readAll(deps);
  assert.deepEqual(tags(deps), ["x", "y", "z"]);
});

test("a failed request changes nothing", async () => {
  const chain = chainWith("a");
  const { deps } = readerDeps(chain);
  chain.failNext = new Error("no answer");
  await assert.rejects(readStep(deps), /no answer/);
  assert.deepEqual(checkpoints(deps.db), []);
  assert.equal(readStatus(deps.db), null);
});

test("a read that cannot be stored whole is not stored at all", async () => {
  const chain = chainWith("a", "b");
  const events = chain.events.bind(chain);
  chain.events = async (from, to) => {
    const found = await events(from, to);
    // The same place in the same block twice: the database refuses the second.
    return [...found, found[1]!];
  };
  const { deps } = readerDeps(chain);
  await assert.rejects(readStep(deps));
  assert.deepEqual(tags(deps), []);
  assert.deepEqual(checkpoints(deps.db), []);
});

test("the status says how far the chain is while more is waiting", async () => {
  const { deps } = readerDeps(chainWith("a", "b", "c", "d", "e"), { maxBlockRange: 2 });
  await readStep(deps);
  assert.deepEqual(readStatus(deps.db), { headBlock: 5, readBlock: 2, readAtMs: 5_000, blockTimeMs: 1_004_000 });
});

test("many blocks are read with one request for their events", async () => {
  const chain = new FakeChain();
  for (let number = 1; number <= 50; number++) chain.mine(seed("Swap", String(number)));
  const { deps } = readerDeps(chain);
  const result = await readStep(deps);
  assert.deepEqual([result.readTo, result.events, result.caughtUp], [50, 50, true]);
  assert.deepEqual(chain.requests, [[1, 50]]);
});

test("the newest blocks are left until more have followed them", async () => {
  const chain = chainWith("a", "b", "c", "d", "e");
  const { deps } = readerDeps(chain, { settleBlocks: 2 });
  const result = await readStep(deps);
  assert.deepEqual(result, { head: 5, readTo: 3, events: 3, removed: 0, caughtUp: true, waitingFor: null });
  assert.deepEqual(tags(deps), ["a", "b", "c"]);
  assert.deepEqual(chain.requests, [[1, 3]]);
  // Nothing has followed: the same blocks are not asked for again.
  assert.equal((await readStep(deps)).readTo, null);
  assert.equal(chain.requests.length, 1);
  assert.deepEqual([readStatus(deps.db)?.headBlock, readStatus(deps.db)?.readBlock], [5, 3]);
  chain.mine(seed("Swap", "f"));
  await readStep(deps);
  assert.deepEqual(tags(deps), ["a", "b", "c", "d"]);
});

test("a chain shorter than the blocks left unread is not read yet", async () => {
  const chain = chainWith("a");
  const { deps } = readerDeps(chain, { settleBlocks: 3 });
  const result = await readStep(deps);
  assert.deepEqual([result.readTo, result.caughtUp], [null, true]);
  assert.deepEqual([chain.requests, tags(deps)], [[], []]);
});

test("a failure of the request for events keeps the name the chain gave it, and changes nothing", async () => {
  const failures: Array<[Error, (err: unknown) => boolean]> = [
    [new ReaderError("READER_RANGE_FAILED", "limited to a 200 range"), code("READER_RANGE_FAILED")],
    [new ReaderError("READER_UNKNOWN_EVENT", "an event cannot be read"), code("READER_UNKNOWN_EVENT")],
    [new ReaderError("READER_UNKNOWN_CONTRACT", "an event came from elsewhere"), code("READER_UNKNOWN_CONTRACT")],
    // A failure that is nothing the chain could name is not taken for a refused range either.
    [new Error("socket hang up"), (err) => err instanceof Error && !(err instanceof ReaderError) && err.message === "socket hang up"],
  ];
  for (const [failure, expected] of failures) {
    const chain = chainWith("a");
    chain.events = async () => {
      throw failure;
    };
    const { deps } = readerDeps(chain);
    await assert.rejects(readStep(deps), expected, failure.message);
    assert.deepEqual(checkpoints(deps.db), []);
  }
});

test("nothing is stored on a position another program changed during the read", async () => {
  const chain = chainWith("a", "b");
  const { deps } = readerDeps(chain, { maxBlockRange: 1 });
  await readAll(deps);
  chain.mine(seed("Swap", "c"));
  chain.duringNextRead = () => void removeAfter(deps.db, 1);
  await assert.rejects(readStep(deps), code("READER_STORE_CHANGED"));
  assert.deepEqual(tags(deps), ["a"]);
  await readAll(deps);
  assert.deepEqual(tags(deps), ["a", "b", "c"]);
});

test("removed data is never still claimed by the status", async () => {
  const chain = chainWith("a", "b", "c");
  const { deps } = readerDeps(chain);
  await readStep(deps);
  removeAfter(deps.db, 1);
  assert.equal(readStatus(deps.db)?.readBlock, 1);
});

test("a removal that fails part way removes nothing", async () => {
  const { deps } = readerDeps(chainWith("a", "b"), { maxBlockRange: 1 });
  await readAll(deps);
  deps.db.exec("CREATE TRIGGER stuck BEFORE DELETE ON events BEGIN SELECT RAISE(ABORT, 'stuck'); END");
  assert.throws(() => removeAfter(deps.db, 1), /stuck/);
  assert.equal(checkpoints(deps.db).length, 2);
});

test("a chain replaced far back is read again from an old position, not from the start", async () => {
  const chain = new FakeChain();
  for (let number = 1; number <= 1_200; number++) chain.mine(seed("Swap", String(number)));
  const { deps } = readerDeps(chain, { maxBlockRange: 100, checkpointsKept: 2 });
  await readAll(deps);
  assert.deepEqual(
    checkpoints(deps.db).map((p) => p.blockNumber),
    [1_200, 1_100, 900, 400],
  );
  chain.replaceFrom(1_000, ...Array.from({ length: 201 }, (_, i) => [seed("Swap", `new${i}`)]));
  const step = await readStep(deps);
  assert.equal(step.removed, 300);
  await readAll(deps);
  const all = newestEvents(deps.db, 10_000).reverse();
  assert.equal(all.length, 999 + 201);
  assert.deepEqual([all[998]?.args.tag, all[999]?.args.tag], ["999", "new0"]);
});

test("the place where a chain parted is found in a few requests", async () => {
  const chain = new FakeChain();
  for (let number = 1; number <= 100; number++) chain.mine();
  const { deps } = readerDeps(chain, { maxBlockRange: 1, checkpointsKept: 100 });
  await readAll(deps);
  chain.replaceFrom(21, ...Array.from({ length: 80 }, () => []));
  const block = chain.block.bind(chain);
  const asked: number[] = [];
  chain.block = async (number) => {
    asked.push(number);
    return block(number);
  };
  await readStep(deps);
  assert.equal(checkpoints(deps.db)[0]?.blockNumber, 21);
  assert.ok(asked.length <= 15, `${asked.length} requests`);
});
