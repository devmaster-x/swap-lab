import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { encodeAbiParameters, encodeEventTopics, HttpRequestError, TimeoutError, type Hex } from "viem";
import { poolAbi } from "../consts/abi.ts";
import { ReaderError } from "../modules/reader/chain.ts";
import { amountFrom, createViemChain, decodeLog, namesRangeLimit, type RawLog } from "../modules/reader/viem-chain.ts";

const deployment = {
  pool: "0x9fE46736679d2D9a65F0992F2272dE9f3c7fa6e0",
  faucet: "0xCf7Ed3AccA5a467e9e704C703E8D87F634fB0Fc9",
} as const;
const TRADER = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const TOKEN = "0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512";
const LARGE = 204_310_000000000000000001n;
const code = (expected: string) => (err: unknown) => err instanceof ReaderError && err.code === expected;

function swapLog(changes: Partial<RawLog> = {}): RawLog {
  const number = { type: "uint256" } as const;
  return {
    address: deployment.pool.toLowerCase(),
    topics: encodeEventTopics({ abi: poolAbi, eventName: "Swap", args: { trader: TRADER, tokenIn: TOKEN } }) as [Hex],
    data: encodeAbiParameters([number, number, number, number], [5n, 2n, 99n, LARGE]),
    blockNumber: 12n,
    blockHash: "0xblock",
    transactionHash: "0xtx",
    logIndex: 4,
    ...changes,
  };
}

test("turns a log of the pool into an event, keeping every digit", () => {
  assert.deepEqual(decodeLog(swapLog(), deployment), {
    blockNumber: 12,
    blockHash: "0xblock",
    txHash: "0xtx",
    logIndex: 4,
    contract: "pool",
    name: "Swap",
    args: {
      trader: TRADER,
      tokenIn: TOKEN,
      amountIn: "5",
      amountOut: "2",
      baseReserve: "99",
      quoteReserve: "204310000000000000000001",
    },
  });
});

test("an event the program does not know is an error", () => {
  const unknown = swapLog({ topics: [`0x${"11".repeat(32)}`] });
  assert.throws(() => decodeLog(unknown, deployment), code("READER_UNKNOWN_EVENT"));
  // A pool event reported by the faucet is unknown too.
  assert.throws(() => decodeLog(swapLog({ address: deployment.faucet }), deployment), code("READER_UNKNOWN_EVENT"));
  assert.throws(() => decodeLog(swapLog({ data: "0x" }), deployment), code("READER_UNKNOWN_EVENT"));
});

test("an event of another contract or without a block is refused", () => {
  assert.throws(() => decodeLog(swapLog({ address: TOKEN }), deployment), code("READER_UNKNOWN_CONTRACT"));
  assert.throws(() => decodeLog(swapLog({ blockHash: null }), deployment), code("READER_PENDING_EVENT"));
});

test("an amount is read whole, and a pool that does not exist yet holds nothing", () => {
  assert.equal(amountFrom(encodeAbiParameters([{ type: "uint256" }], [LARGE])), LARGE);
  assert.equal(amountFrom("0x"), 0n);
  assert.throws(() => amountFrom("0x01"), code("READER_BAD_ANSWER"));
});

test("the pool is asked what it holds by the block's hash, of the chain that still has that block", async () => {
  const asked: Array<{ params: [{ to: string }, unknown] }> = [];
  const node = http.createServer((request, response) => {
    let body = "";
    request.on("data", (part) => (body += part));
    request.on("end", () => {
      const call = JSON.parse(body);
      asked.push(call);
      const result = encodeAbiParameters([{ type: "uint256" }], [BigInt(asked.length)]);
      response.end(JSON.stringify({ jsonrpc: "2.0", id: call.id, result }));
    });
  });
  await new Promise<void>((resolve) => node.listen(0, "127.0.0.1", resolve));
  try {
    const url = `http://127.0.0.1:${(node.address() as AddressInfo).port}`;
    const chain = createViemChain(url, { ...deployment, chainId: 31_337, startBlock: 1 });
    const hash = `0x${"ab".repeat(32)}`;
    const held = await chain.reservesAt(hash);
    assert.deepEqual([held.base + held.quote, asked.length], [3n, 2]);
    for (const call of asked) {
      assert.equal(call.params[0].to.toLowerCase(), deployment.pool.toLowerCase());
      assert.deepEqual(call.params[1], { blockHash: hash, requireCanonical: true });
    }
  } finally {
    node.closeAllConnections();
    await new Promise((resolve) => node.close(resolve));
  }
});

type Reply = { result: unknown } | { error: { code: number; message: string } } | { status: number; body: string } | "hang up";

/** A node that answers every request with what `reply` says for its method, and counts the requests. */
async function nodeAnswering(reply: (method: string) => Reply, run: (url: string) => Promise<void>): Promise<void> {
  const node = http.createServer((request, response) => {
    let body = "";
    request.on("data", (part) => (body += part));
    request.on("end", () => {
      const call = JSON.parse(body);
      const answer = reply(call.method);
      if (answer === "hang up") return void request.socket.destroy();
      if ("status" in answer) return void response.writeHead(answer.status).end(answer.body);
      response.end(JSON.stringify({ jsonrpc: "2.0", id: call.id, ...answer }));
    });
  });
  await new Promise<void>((resolve) => node.listen(0, "127.0.0.1", resolve));
  try {
    await run(`http://127.0.0.1:${(node.address() as AddressInfo).port}`);
  } finally {
    node.closeAllConnections();
    await new Promise((resolve) => node.close(resolve));
  }
}

const full = { ...deployment, chainId: 31_337, startBlock: 1 };

test("a node that says the request asks for too much is a refused range, in whatever words and however it answers", async () => {
  const sayings: Reply[] = [
    { error: { code: -32005, message: "query returned more than 10000 results. Try with this block range [0x1, 0x9]." } },
    { error: { code: -32602, message: "Log response size exceeded. You can make eth_getLogs requests with up to a 2K block range" } },
    { error: { code: -32614, message: "eth_getLogs is limited to a 10,000 range" } },
    { error: { code: -32000, message: "block range is too wide" } },
    { status: 400, body: JSON.stringify({ error: "exceeded the block range limit" }) },
  ];
  for (const saying of sayings) {
    await nodeAnswering(
      () => saying,
      async (url) => {
        const refused = createViemChain(url, full).events(5, 20);
        await assert.rejects(refused, (err: unknown) => code("READER_RANGE_FAILED")(err) && /blocks 5 to 20: /.test(String(err)), JSON.stringify(saying));
      },
    );
  }
});

test("each way a node has of saying the request asks for too much is known, alone and by its own words", async () => {
  // One saying for each alternative of the words, with nothing in it that another alternative would take.
  const sayings: Array<[string, Reply]> = [
    ["range", { error: { code: -32000, message: "block ranges are capped" } }],
    ["response size", { error: { code: -32602, message: "the response size is too big" } }],
    ["more than N results", { error: { code: -32005, message: "query returned more than 10,000 logs" } }],
    ["too many", { error: { code: -32000, message: "too many events matched" } }],
    ["max results", { error: { code: -32000, message: "max results is 5000" } }],
    ["block count", { error: { code: -32000, message: "the block count is above the cap" } }],
    ["blocks requested", { error: { code: -32000, message: "the number of blocks requested is high" } }],
    ["exceeds", { error: { code: -32000, message: "the payload exceeds 5000 entries" } }],
    ["HTTP 413", { status: 413, body: "" }],
  ];
  for (const [name, saying] of sayings) {
    await nodeAnswering(
      () => saying,
      async (url) => {
        await assert.rejects(createViemChain(url, full).events(5, 20), code("READER_RANGE_FAILED"), name);
      },
    );
  }
});

test("words that look like a refused range but are about something else are not taken for one", async () => {
  const others: Reply[] = [
    { error: { code: -32602, message: "block number out of range" } },
    { error: { code: -32000, message: "the request exceeded the time it was given" } },
    { error: { code: -32000, message: "execution exceeded gas" } },
    { status: 429, body: "you exceeded the allowed number of requests" },
    { status: 403, body: "the block range is not allowed for this key" },
  ];
  for (const other of others) {
    await nodeAnswering(
      () => other,
      async (url) => {
        await assert.rejects(createViemChain(url, full).events(5, 20), (err: unknown) => err instanceof Error && !(err instanceof ReaderError), JSON.stringify(other));
      },
    );
  }
});

/** What each of a chain's requests for events came to against a node that gives these answers one after another, the last for ever. */
async function outcomes(answers: Reply[], asks: Array<[number, number]>): Promise<string[]> {
  const seen: string[] = [];
  let at = 0;
  await nodeAnswering(
    () => answers[Math.min(at++, answers.length - 1)]!,
    async (url) => {
      const chain = createViemChain(url, full);
      for (const [from, to] of asks) {
        await chain.events(from, to).then(
          () => seen.push("read"),
          (err: unknown) => seen.push(err instanceof ReaderError ? err.code : "failed"),
        );
      }
    },
  );
  return seen;
}

const many: Array<[number, number]> = [[5, 20], [5, 20], [5, 20], [5, 20], [5, 20], [5, 20], [5, 20]];

test("a node in trouble is not taken to mean the range is too long, however many times in a row", async () => {
  // A 15 second outage must not halve the range toward one block: only a refusal of this request says that.
  const trouble: Reply[] = [
    { status: 500, body: "oops" },
    { status: 502, body: "bad gateway" },
    { status: 503, body: "unavailable" },
    { status: 504, body: "gateway time-out" },
    { error: { code: -32603, message: "something that no list knows" } },
    { error: { code: -32005, message: "something that no list knows" } },
    { status: 408, body: "something that no list knows" },
    { status: 401, body: "something that no list knows" },
  ];
  for (const answer of trouble) {
    assert.deepEqual(await outcomes([answer], many), Array(7).fill("failed"), JSON.stringify(answer));
  }
  // The library asks twice of a 5xx, so each one of them takes two answers. Trouble between two refusals ends the run.
  const odd: Reply = { status: 422, body: "something about this query that no list knows" };
  const down: Reply = { status: 503, body: "unavailable" };
  assert.deepEqual(await outcomes([odd, odd, down, down, odd, odd], many.slice(0, 5)), Array(5).fill("failed"));
  assert.deepEqual(await outcomes([down, down, down, down, down, down, odd, odd, odd], many.slice(0, 6)), [...Array(5).fill("failed"), "READER_RANGE_FAILED"]);
});

test("a node that refuses an HTTP 4xx request again and again, in words not known, is taken to mean the range is too long", async () => {
  for (const status of [400, 404, 405, 410, 422, 451]) {
    const outcome = await outcomes([{ status, body: "something about this query that no list knows" }], many);
    assert.deepEqual(outcome, ["failed", "failed", "READER_RANGE_FAILED", "failed", "failed", "READER_RANGE_FAILED", "failed"], String(status));
  }
  // A refusal in a JSON-RPC error counts, whatever its code is, but for limit exceeded and internal error.
  for (const code of [-32000, -32602, -32601, -32600, -32614, 3]) {
    const outcome = await outcomes([{ error: { code, message: "something about this query that no list knows" } }], many.slice(0, 3));
    assert.deepEqual(outcome, ["failed", "failed", "READER_RANGE_FAILED"], String(code));
  }
});

test("a node that refuses again and again in words not known is taken to mean the range is too long, for a request of several blocks", async () => {
  const odd: Reply = { error: { code: -32000, message: "something about this query that no list knows" } };
  // The third in a row is named, and then it starts again from none.
  assert.deepEqual(await outcomes([odd], many), ["failed", "failed", "READER_RANGE_FAILED", "failed", "failed", "READER_RANGE_FAILED", "failed"]);
  // A request of one block cannot be made smaller, so it never says so.
  assert.deepEqual(await outcomes([odd], Array<[number, number]>(6).fill([7, 7])), Array(6).fill("failed"));
  // A look that is read, or one that fails for another reason, ends the run.
  const read: Reply = { result: [] };
  assert.deepEqual(await outcomes([odd, odd, read, odd, odd], Array<[number, number]>(5).fill([5, 20])), ["failed", "failed", "read", "failed", "failed"]);
  // The library asks twice before it gives up, so the node hangs up on both.
  const noAnswer: Reply = "hang up";
  assert.deepEqual(await outcomes([odd, odd, noAnswer, noAnswer, odd, odd], Array<[number, number]>(5).fill([5, 20])), Array(5).fill("failed"));
  // A refusal of who asks, or how often, says nothing about the size of the request.
  const limited: Reply = { status: 429, body: "slow down" };
  assert.deepEqual(await outcomes([limited], many.slice(0, 5)), Array(5).fill("failed"));
});

test("a failure that is not the node saying the request asks for too much is not taken for a refused range", async () => {
  const failures: Reply[] = [
    { error: { code: -32603, message: "internal error" } },
    { error: { code: -32000, message: "header not found" } },
    { error: { code: -32601, message: "the method eth_getLogs does not exist" } },
    { error: { code: -32602, message: "block number out of range" } },
    { status: 500, body: "oops" },
    { status: 429, body: "slow down" },
    "hang up",
  ];
  for (const failure of failures) {
    await nodeAnswering(
      () => failure,
      async (url) => {
        const failed = createViemChain(url, full).events(5, 20);
        await assert.rejects(failed, (err: unknown) => err instanceof Error && !(err instanceof ReaderError), JSON.stringify(failure));
      },
    );
  }
  // No answer at all, or words that no node said, name nothing.
  assert.equal(namesRangeLimit(new TimeoutError({ body: {}, url: "http://node.example" })), false);
  assert.equal(namesRangeLimit(new Error("range too large")), false);
  // A request that got no answer has no words of the node's to read, whatever its own message says.
  assert.equal(namesRangeLimit(new HttpRequestError({ url: "http://node.example", details: "block range too large" })), false);
  assert.equal(namesRangeLimit(new HttpRequestError({ url: "http://node.example", details: "block range too large", status: 400 })), true);
  assert.equal(namesRangeLimit(new HttpRequestError({ url: "http://node.example", details: "block range too large", status: 429 })), false);
  assert.equal(namesRangeLimit("range too large"), false);
});

test("an event the program cannot read keeps its own name and is not taken for a refused range", async () => {
  const unknown = {
    address: deployment.pool.toLowerCase(),
    topics: [`0x${"11".repeat(32)}`],
    data: "0x",
    blockNumber: "0xc",
    blockHash: `0x${"ab".repeat(32)}`,
    transactionHash: `0x${"cd".repeat(32)}`,
    transactionIndex: "0x0",
    logIndex: "0x0",
    removed: false,
  };
  await nodeAnswering(
    () => ({ result: [unknown] }),
    async (url) => {
      await assert.rejects(createViemChain(url, full).events(12, 12), code("READER_UNKNOWN_EVENT"));
    },
  );
});

test("a node that does not have the block yet is a lagging node, and one that holds the block on another chain says so", async () => {
  const sayings: Array<[Reply, string]> = [
    [{ error: { code: -32000, message: "header for hash not found" } }, "READER_NODE_LAGGING"],
    [{ error: { code: -32000, message: "block not found" } }, "READER_NODE_LAGGING"],
    [{ error: { code: -32000, message: "Unknown block" } }, "READER_NODE_LAGGING"],
    [{ error: { code: -32000, message: "hash is not currently canonical" } }, "READER_CHAIN_CHANGED"],
  ];
  for (const [saying, expected] of sayings) {
    await nodeAnswering(
      () => saying,
      async (url) => {
        await assert.rejects(createViemChain(url, full).reservesAt(`0x${"ab".repeat(32)}`), code(expected), JSON.stringify(saying));
      },
    );
  }
});

test("words that no node said are not taken for its answer about the block", async () => {
  // A proxy in front of the node answers in plain text; the library's own message then quotes it.
  await nodeAnswering(
    () => ({ status: 200, body: "header not found" }),
    async (url) => {
      const failed = createViemChain(url, full).reservesAt(`0x${"ab".repeat(32)}`);
      await assert.rejects(failed, (err: unknown) => err instanceof Error && !(err instanceof ReaderError));
    },
  );
});

test("another failure of the question about the pool is left as it is", async () => {
  const failures: Reply[] = [
    { error: { code: -32603, message: "internal error" } },
    { error: { code: -32601, message: "the method eth_call does not exist" } },
    { status: 500, body: "oops" },
    "hang up",
  ];
  for (const failure of failures) {
    await nodeAnswering(
      () => failure,
      async (url) => {
        const failed = createViemChain(url, full).reservesAt(`0x${"ab".repeat(32)}`);
        await assert.rejects(failed, (err: unknown) => err instanceof Error && !(err instanceof ReaderError), JSON.stringify(failure));
      },
    );
  }
});
