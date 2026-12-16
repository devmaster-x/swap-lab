import assert from "node:assert/strict";
import { test } from "node:test";
import type { Deployment } from "../consts/deployment.ts";
import { ReaderError } from "../modules/reader/chain.ts";
import { connect, runReader, verifyDeployment, waitAfterFailures, type NodeFacts } from "../modules/reader/service.ts";
import { bindDeployment, newestEvents, storedDeployment } from "../modules/storage/repository.ts";
import { safeError } from "../utils/errors.ts";
import { FakeChain, memoryDb, readerDeps, seed } from "./helpers.ts";

const deployment: Deployment = {
  chainId: 31_337,
  pool: "0x9fE46736679d2D9a65F0992F2272dE9f3c7fa6e0",
  faucet: "0xCf7Ed3AccA5a467e9e704C703E8D87F634fB0Fc9",
  startBlock: 3,
};
const tokens = { baseToken: "0xBase", quoteToken: "0xQuote" };

function node(changes: Partial<NodeFacts> = {}): NodeFacts {
  return {
    chainId: async () => 31_337,
    hasContract: async () => true,
    poolTokens: async () => tokens,
    ...changes,
  };
}

const code = (expected: string) => (err: unknown) => err instanceof ReaderError && err.code === expected;

test("accepts a node that has the deployment and reports its tokens", async () => {
  assert.deepEqual(await verifyDeployment(node(), deployment), { ...deployment, ...tokens });
});

test("refuses a node on another chain", async () => {
  await assert.rejects(verifyDeployment(node({ chainId: async () => 8453 }), deployment), code("READER_WRONG_CHAIN"));
});

test("refuses when either contract is missing", async () => {
  for (const missing of [deployment.pool, deployment.faucet]) {
    const without = node({ hasContract: async (address) => address !== missing });
    await assert.rejects(verifyDeployment(without, deployment), code("READER_NO_CONTRACT"));
  }
});

test("a database stays with its first deployment", () => {
  const db = memoryDb();
  const first = { ...deployment, ...tokens };
  bindDeployment(db, first);
  bindDeployment(db, { ...first, pool: first.pool.toLowerCase() as Deployment["pool"] });
  for (const changed of [{ pool: deployment.faucet }, { startBlock: 4 }, { chainId: 84_532 }, { baseToken: "0xElse" }]) {
    assert.throws(() => bindDeployment(db, { ...first, ...changed }), code("STORE_OTHER_DEPLOYMENT"));
  }
  assert.deepEqual(storedDeployment(db), first);
});

test("the wait doubles with each failure up to half a minute, or the read interval if longer", () => {
  assert.deepEqual([1, 2, 3, 4, 5, 40].map((n) => waitAfterFailures(2_000, n)), [4_000, 8_000, 16_000, 30_000, 30_000, 30_000]);
  assert.equal(waitAfterFailures(60_000, 3), 60_000);
});

test("carries on after a failure, never logs the network address, and stops when told", async () => {
  const chain = new FakeChain();
  chain.mine(seed("Swap", "a"));
  const secret = "https://node.example/v2/SECRET-KEY";
  chain.failNext = new Error(`request to ${secret} failed`);
  const { deps, lines } = readerDeps(chain);
  const stop = new AbortController();
  const done = runReader({ ...deps, pollMs: 1, secrets: [secret] }, stop.signal);
  const deadline = Date.now() + 5_000;
  while (newestEvents(deps.db, 1).length === 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  stop.abort();
  await done;
  assert.equal(newestEvents(deps.db, 1).length, 1);
  const failure = lines.find((l) => l.level === "error");
  assert.equal(failure?.fields.code, "READER_FAILED");
  assert.ok(!JSON.stringify(lines).includes("SECRET-KEY"));
  assert.ok(lines.some((l) => l.msg === "reading again"));
});

test("safeError removes the whole address and its key on its own", () => {
  const secret = "https://node.example/v2/SECRET-KEY";
  const library = Object.assign(new Error(`long text with ${secret}`), {
    shortMessage: "HTTP request failed.",
    details: "403 for /v2/SECRET-KEY",
  });
  assert.equal(safeError(library, [secret]), "HTTP request failed. (403 for <hidden>)");
  assert.equal(safeError(`called ${secret}`, [secret]), "called <hidden>");
  assert.equal(safeError(new Error("plain")), "plain");
});

test("safeError removes a key however the address or the node quotes it", () => {
  const cases: Array<[string, string]> = [
    ["https://node.example/v2/ABCDEF0123456789/", "403 for https://node.example/v2/ABCDEF0123456789"],
    ["https://node.example/v2/ABCDEF0123456789", "unknown key ABCDEF0123456789"],
    ["https://node.example/rpc?apikey=ABCDEF%2B123456", "bad apikey ABCDEF+123456"],
    ["https://node.example/rpc?apikey=ABCDEF123456", "bad apikey ABCDEF123456"],
    ["https://user:PASSW0RD99@node.example", "wrong password PASSW0RD99"],
    ["https://abcdef0123456789abcd.node.example", "no endpoint abcdef0123456789abcd"],
  ];
  for (const [secret, details] of cases) {
    const text = safeError(Object.assign(new Error("x"), { shortMessage: "HTTP request failed.", details }), [secret]);
    assert.ok(!/ABCDEF|PASSW0RD|abcdef0123/.test(text), `${secret}: ${text}`);
    assert.ok(text.startsWith("HTTP request failed."), text);
  }
});

/** Runs the reader without real waiting until `done`, and returns the waits it asked for. */
async function runUntil(
  deps: ReturnType<typeof readerDeps>["deps"],
  done: (waits: number[]) => boolean,
): Promise<number[]> {
  const waits: number[] = [];
  const stop = new AbortController();
  const pause = async (ms: number): Promise<void> => {
    waits.push(ms);
    if (done(waits) || waits.length > 500) stop.abort();
  };
  await runReader({ ...deps, pollMs: 10, secrets: [], pause }, stop.signal);
  return waits;
}

test("waits grow while reads fail and start again after one succeeds", async () => {
  const chain = new FakeChain();
  chain.mine(seed("Swap", "a"));
  const head = chain.head.bind(chain);
  let calls = 0;
  chain.head = async () => {
    calls += 1;
    if (calls !== 4) throw new Error("no answer");
    return head();
  };
  const { deps } = readerDeps(chain);
  const waits = await runUntil(deps, (seen) => seen.length === 5);
  assert.deepEqual(waits, [20, 40, 80, 10, 20]);
});

test("a node that allows only small requests is read in smaller steps", async () => {
  const chain = new FakeChain();
  for (let number = 1; number <= 60; number++) chain.mine(seed("Swap", String(number)));
  const events = chain.events.bind(chain);
  chain.events = async (from, to) => {
    if (to - from + 1 > 10) throw new ReaderError("READER_RANGE_FAILED", "range too large");
    return events(from, to);
  };
  const { deps, lines } = readerDeps(chain, { maxBlockRange: 40 });
  await runUntil(deps, () => newestEvents(deps.db, 100).length === 60);
  assert.equal(newestEvents(deps.db, 100).length, 60);
  assert.ok(lines.some((l) => l.fields.nextRange === 10));
});

test("after a limit is met, larger requests are tried only now and then, and the full size comes back", async () => {
  const chain = new FakeChain();
  for (let number = 1; number <= 900; number++) chain.mine(seed("Swap", String(number)));
  const events = chain.events.bind(chain);
  let most = 10;
  const sizes: number[] = [];
  let refused = 0;
  chain.events = async (from, to) => {
    if (to - from + 1 > most) {
      refused += 1;
      throw new ReaderError("READER_RANGE_FAILED", "range too large");
    }
    sizes.push(to - from + 1);
    // Half way the node stops limiting.
    if (from > 300) most = 40;
    return events(from, to);
  };
  const { deps } = readerDeps(chain, { maxBlockRange: 40 });
  await runUntil(deps, () => newestEvents(deps.db, 1)[0]?.blockNumber === 900);
  assert.ok(refused <= 6, `${refused} requests were refused`);
  assert.equal(Math.max(...sizes.slice(-5)), 40);
});

test("a read that keeps being disturbed becomes an error", async () => {
  const chain = new FakeChain();
  chain.mine(seed("Swap", "a"));
  const events = chain.events.bind(chain);
  chain.events = async (from, to) => (await events(from, to)).map((e) => ({ ...e, blockHash: "0xother" }));
  const { deps, lines } = readerDeps(chain);
  await runUntil(deps, (waits) => waits.length === 6);
  const levels = lines.filter((l) => l.fields.code === "READER_CHAIN_CHANGED").map((l) => l.level);
  assert.deepEqual(levels, ["warn", "warn", "warn", "warn", "error", "error"]);
});

test("a node that stays behind is reported as an error from time to time, not at every look", async () => {
  const chain = new FakeChain();
  chain.mine(seed("Swap", "a"));
  chain.mine(seed("Swap", "b"));
  const { deps, lines } = readerDeps(chain, { maxBlockRange: 1 });
  await runUntil(deps, () => newestEvents(deps.db, 5).length === 2);
  chain.headLimit = 1;
  await runUntil(deps, (waits) => waits.length === 11);
  const behind = lines.filter((l) => l.fields.code === "READER_NODE_BEHIND");
  assert.deepEqual(
    behind.map((l) => [l.level, l.fields.looks, l.fields.storedBlock]),
    [
      ["warn", 1, 2],
      ["error", 5, 2],
      ["error", 10, 2],
    ],
  );
});

const quiet = (deps: ReturnType<typeof readerDeps>["deps"], waits: number[]) => ({
  log: deps.log,
  pollMs: 10,
  secrets: [],
  pause: async (ms: number): Promise<void> => void waits.push(ms),
});

test("at the start a node that does not answer is asked again", async () => {
  let asked = 0;
  const late = node({
    chainId: async () => {
      asked += 1;
      if (asked < 4) throw new Error("no answer");
      return 31_337;
    },
  });
  const waits: number[] = [];
  const { deps } = readerDeps(new FakeChain());
  const verified = await connect(late, deployment, quiet(deps, waits), new AbortController().signal);
  assert.deepEqual([verified, waits], [{ ...deployment, ...tokens }, [20, 40, 80]]);
});

test("at the start another chain stops at once, and a missing contract after a few looks", async () => {
  const { deps } = readerDeps(new FakeChain());
  const waits: number[] = [];
  const signal = new AbortController().signal;
  const elsewhere = node({ chainId: async () => 8453 });
  await assert.rejects(connect(elsewhere, deployment, quiet(deps, waits), signal), code("READER_WRONG_CHAIN"));
  assert.equal(waits.length, 0);
  const empty = node({ hasContract: async () => false });
  await assert.rejects(connect(empty, deployment, quiet(deps, waits), signal), code("READER_NO_CONTRACT"));
  assert.equal(waits.length, 4);
});

test("told to stop before the node answers, the start gives up quietly", async () => {
  const { deps } = readerDeps(new FakeChain());
  const stop = new AbortController();
  stop.abort();
  assert.equal(await connect(node(), deployment, quiet(deps, []), stop.signal), null);
});

test("only a refused request for events makes the next ones smaller", async () => {
  const chain = new FakeChain();
  for (let number = 1; number <= 60; number++) chain.mine(seed("Swap", String(number)));
  const head = chain.head.bind(chain);
  let calls = 0;
  chain.head = async () => {
    calls += 1;
    if (calls <= 4) throw new Error("no answer");
    return head();
  };
  const { deps, lines } = readerDeps(chain, { maxBlockRange: 40 });
  await runUntil(deps, () => newestEvents(deps.db, 100).length === 60);
  // On a chain with several blocks a second, requests made small by every failure could not keep up.
  assert.deepEqual(chain.requests, [
    [1, 40],
    [41, 60],
  ]);
  const failures = lines.filter((l) => l.msg === "read failed");
  assert.deepEqual(failures.map((l) => l.fields.nextRange), [40, 40, 40, 40]);
});

test("a node that answers short now and then is a warning, and the read is made again", async () => {
  const chain = new FakeChain();
  const args = { baseAmount: "5", quoteAmount: "7", baseReserve: "5", quoteReserve: "7" };
  chain.mine({ name: "LiquidityAdded", args });
  chain.logsUpTo = 0;
  const { deps, lines } = readerDeps(chain);
  await runUntil(deps, (waits) => {
    if (waits.length === 2) chain.logsUpTo = null;
    return waits.length === 3;
  });
  const short = lines.filter((l) => l.fields.code === "READER_EVENTS_MISSING");
  assert.deepEqual(short.map((l) => l.level), ["warn", "warn"]);
  assert.equal(newestEvents(deps.db, 5).length, 1);
});

test("an event that cannot be read, or a request that fails, keeps its own name and is no reason to ask for fewer blocks", async () => {
  const failures: Array<[Error, string]> = [
    [new ReaderError("READER_UNKNOWN_EVENT", "an event of the pool cannot be read"), "READER_UNKNOWN_EVENT"],
    [new ReaderError("READER_UNKNOWN_CONTRACT", "an event came from elsewhere"), "READER_UNKNOWN_CONTRACT"],
    [new Error("the request timed out"), "READER_FAILED"],
  ];
  for (const [failure, expected] of failures) {
    const chain = new FakeChain();
    for (let number = 1; number <= 60; number++) chain.mine(seed("Swap", String(number)));
    const events = chain.events.bind(chain);
    const sizes: number[] = [];
    chain.events = async (from, to) => {
      sizes.push(to - from + 1);
      if (sizes.length <= 2) throw failure;
      return events(from, to);
    };
    const { deps, lines } = readerDeps(chain, { maxBlockRange: 40 });
    await runUntil(deps, () => newestEvents(deps.db, 100).length === 60);
    const failed = lines.filter((l) => l.msg === "read failed");
    assert.deepEqual(failed.map((l) => [l.fields.code, l.fields.nextRange]), [[expected, 40], [expected, 40]], expected);
    assert.deepEqual(sizes, [40, 40, 40, 20], expected);
  }
});

test("a node that is a little late is a warning, an error from time to time, and is looked at again after one interval until it stays late", async () => {
  const chain = new FakeChain();
  const args = { baseAmount: "5", quoteAmount: "7", baseReserve: "5", quoteReserve: "7" };
  chain.mine({ name: "LiquidityAdded", args });
  const reservesAt = chain.reservesAt.bind(chain);
  let refused = 0;
  chain.reservesAt = async (hash) => {
    if (refused++ < 12) throw new ReaderError("READER_NODE_LAGGING", `the node does not have block ${hash} yet`);
    return reservesAt(hash);
  };
  const { deps, lines } = readerDeps(chain);
  const waits = await runUntil(deps, () => newestEvents(deps.db, 5).length === 1);
  const late = lines.filter((l) => l.fields.code === "READER_NODE_LAGGING");
  assert.deepEqual(late.map((l) => l.level), [...Array(4).fill("warn"), ...Array(8).fill("error")]);
  assert.ok(!lines.some((l) => l.fields.code === "READER_FAILED"));
  // One interval each time while it is a little late, not a longer wait after every look; then the wait grows.
  const growing = [5, 6, 7, 8, 9, 10, 11, 12].map((failures) => waitAfterFailures(10, failures));
  assert.deepEqual(waits.slice(0, 12), [10, 10, 10, 10, ...growing]);
  assert.ok(growing[1]! > growing[0]! && growing.at(-1)! > 10);
  assert.ok(late.every((l) => l.fields.nextRange === deps.maxBlockRange));
});
