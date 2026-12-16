import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { loadConfig } from "../consts/config.ts";
import { loadDeployment, parseDeployment } from "../consts/deployment.ts";
import { deploymentFromRecord } from "../scripts/save-deployment.ts";
import { ConfigError } from "../utils/env.ts";

const ROOT = path.resolve("project");
const POOL = "0x9fE46736679d2D9a65F0992F2272dE9f3c7fa6e0";
const FAUCET = "0xCf7Ed3AccA5a467e9e704C703E8D87F634fB0Fc9";
const code = (expected: string) => (err: unknown) => err instanceof ConfigError && err.code === expected;

test("without settings it reads the local test chain", () => {
  const config = loadConfig({}, ROOT);
  assert.deepEqual(
    [config.network.chainId, config.rpcUrl, config.pollMs, config.maxBlockRange, config.checkpointsKept],
    [31_337, "http://127.0.0.1:8545", 2_000, 500, 128],
  );
  assert.equal(config.dbPath, path.join(ROOT, "data", "31337.db"));
  assert.equal(config.deploymentFile, path.join(ROOT, "consts", "deployments", "31337.json"));
});

test("a main network cannot be chosen", () => {
  for (const CHAIN_ID of ["1", "8453", "42161"]) {
    assert.throws(() => loadConfig({ CHAIN_ID }, ROOT), code("CONFIG_UNKNOWN_CHAIN"));
  }
});

test("bad settings are refused by name", () => {
  const cases: Array<[Record<string, string>, string]> = [
    [{ POLL_SEC: "0" }, "CONFIG_OUT_OF_RANGE"],
    [{ MAX_BLOCK_RANGE: "ten" }, "CONFIG_NOT_INT"],
    [{ CHECKPOINTS_KEPT: "1" }, "CONFIG_OUT_OF_RANGE"],
    [{ LOG_LEVEL: "loud" }, "CONFIG_BAD_LOG_LEVEL"],
    [{ RPC_URL: "ws://node.example" }, "CONFIG_BAD_RPC_URL"],
  ];
  for (const [env, expected] of cases) assert.throws(() => loadConfig(env, ROOT), code(expected));
});

test("the interface listens on this computer only, for the project's own pages", () => {
  const config = loadConfig({}, ROOT);
  assert.deepEqual(
    [config.apiHost, config.apiPort, config.webOrigins, config.staleAfterMs],
    ["127.0.0.1", 4310, ["http://localhost:4300", "http://127.0.0.1:4300"], 30_000],
  );
  assert.deepEqual(loadConfig({ WEB_ORIGINS: "https://swap.example" }, ROOT).webOrigins, ["https://swap.example"]);
  for (const WEB_ORIGINS of ["*", "https://swap.example/", "https://swap.example/app", "swap.example", "a,"]) {
    assert.throws(() => loadConfig({ WEB_ORIGINS }, ROOT), code("CONFIG_BAD_ORIGIN"), WEB_ORIGINS);
  }
  assert.throws(() => loadConfig({ API_PORT: "70000" }, ROOT), code("CONFIG_OUT_OF_RANGE"));
  assert.equal(config.maxConnectionsPerAddress, 20);
  assert.equal(loadConfig({ MAX_CONNECTIONS_PER_ADDRESS: "0" }, ROOT).maxConnectionsPerAddress, 0);
});

test("a refused network address is not repeated in the message", () => {
  assert.throws(
    () => loadConfig({ RPC_URL: "SECRET-KEY" }, ROOT),
    (err: unknown) => err instanceof Error && !err.message.includes("SECRET-KEY"),
  );
});

test("a deployment file must name this chain, two addresses and a start block", () => {
  const good = { chainId: 31_337, pool: POOL, faucet: FAUCET, startBlock: 3 };
  assert.deepEqual(parseDeployment(JSON.stringify(good), 31_337), good);
  const bad = [
    "not json",
    "null",
    JSON.stringify({ ...good, chainId: 84_532 }),
    JSON.stringify({ ...good, pool: "0x1234" }),
    JSON.stringify({ ...good, faucet: undefined }),
    JSON.stringify({ ...good, startBlock: -1 }),
    JSON.stringify({ ...good, startBlock: "3" }),
  ];
  for (const text of bad) assert.throws(() => parseDeployment(text, 31_337), code("CONFIG_BAD_DEPLOYMENT"), text);
  assert.throws(() => loadDeployment(path.join(ROOT, "none.json"), 31_337), code("CONFIG_NO_DEPLOYMENT"));
});

function record(changes: { status?: string; twice?: boolean } = {}) {
  const create = (contractName: string, contractAddress: string, hash: string) => ({
    transactionType: "CREATE",
    contractName,
    contractAddress,
    hash,
  });
  const transactions = [create("SwapPool", POOL, "0x1"), create("Faucet", FAUCET, "0x2"), { hash: "0x3" }];
  if (changes.twice) transactions.push(create("SwapPool", POOL, "0x1"));
  return {
    chain: 31_337,
    transactions,
    receipts: [
      { transactionHash: "0x1", blockNumber: "0x7", status: "0x1" },
      { transactionHash: "0x2", blockNumber: "0x8", status: "0x1" },
      { transactionHash: "0x3", blockNumber: "0x9", status: changes.status ?? "0x1" },
    ],
  };
}

test("the deploy record gives the addresses and the first block to read", () => {
  assert.deepEqual(deploymentFromRecord(record(), 31_337), { chainId: 31_337, pool: POOL, faucet: FAUCET, startBlock: 7 });
});

test("a record of an unfinished, doubled or other deployment is refused", () => {
  assert.throws(() => deploymentFromRecord(record({ status: "0x0" }), 31_337), /not complete/);
  assert.throws(() => deploymentFromRecord({ ...record(), receipts: [] }, 31_337), /not complete/);
  assert.throws(() => deploymentFromRecord({ chain: 31_337 }, 31_337), /not complete/);
  assert.throws(() => deploymentFromRecord(record({ twice: true }), 31_337), /exactly once/);
  assert.throws(() => deploymentFromRecord(record(), 84_532), /for chain 31337/);
});

test("each network brings its own way of being read, and a setting changes it", () => {
  const read = (env: Record<string, string>) => {
    const config = loadConfig(env, ROOT);
    return [config.maxBlockRange, config.settleBlocks, config.behindBlocks];
  };
  assert.deepEqual(read({}), [500, 0, 10]);
  // A block every 0.2 seconds, and a public address that answers for 200 blocks at most.
  assert.deepEqual(read({ CHAIN_ID: "84532" }), [200, 5, 75]);
  assert.deepEqual(read({ CHAIN_ID: "84532", MAX_BLOCK_RANGE: "50", SETTLE_BLOCKS: "0", BEHIND_BLOCKS: "20" }), [50, 0, 20]);
});

test("a reader is not called behind for the blocks it leaves unread on purpose", () => {
  assert.throws(() => loadConfig({ SETTLE_BLOCKS: "10" }, ROOT), code("CONFIG_OUT_OF_RANGE"));
  assert.throws(() => loadConfig({ CHAIN_ID: "84532", BEHIND_BLOCKS: "5" }, ROOT), code("CONFIG_OUT_OF_RANGE"));
  assert.equal(loadConfig({ SETTLE_BLOCKS: "9" }, ROOT).settleBlocks, 9);
});

test("the pages' server behind the interface is a plain address on the inside, or none", () => {
  assert.equal(loadConfig({}, ROOT).pagesUrl, null);
  assert.equal(loadConfig({ PAGES_URL: "http://127.0.0.1:4300/" }, ROOT).pagesUrl?.origin, "http://127.0.0.1:4300");
  for (const PAGES_URL of ["https://pages.example", "http://127.0.0.1:4300/app", "pages", "http://user:key@host"]) {
    assert.throws(() => loadConfig({ PAGES_URL }, ROOT), code("CONFIG_BAD_PAGES_URL"), PAGES_URL);
  }
});

test("a visitor's address is taken from a header only when one is named", () => {
  const config = loadConfig({}, ROOT);
  assert.deepEqual([config.clientAddressHeader, config.maxRequestsPerMinute, config.maxListenersPerVisitor], [null, 300, 6]);
  assert.equal(loadConfig({ CLIENT_ADDRESS_HEADER: "X-Real-IP" }, ROOT).clientAddressHeader, "x-real-ip");
  assert.throws(() => loadConfig({ CLIENT_ADDRESS_HEADER: "x real ip" }, ROOT), code("CONFIG_BAD_HEADER"));
  assert.equal(loadConfig({ MAX_REQUESTS_PER_MINUTE: "0" }, ROOT).maxRequestsPerMinute, 0);
});

test("the proxies whose header is believed are listed, none by default, and a wrong entry is refused at the start", () => {
  assert.deepEqual(loadConfig({}, ROOT).trustedProxies, []);
  assert.deepEqual(loadConfig({ TRUSTED_PROXIES: " 10.0.0.1 , private,,fd00::/8 " }, ROOT).trustedProxies, ["10.0.0.1", "private", "fd00::/8"]);
  for (const TRUSTED_PROXIES of ["10.0.0.1, proxy", "10.0.0.0/33", "any"]) {
    assert.throws(() => loadConfig({ TRUSTED_PROXIES }, ROOT), code("CONFIG_BAD_PROXY"), TRUSTED_PROXIES);
  }
  assert.throws(() => loadConfig({ TRUSTED_PROXIES: "10.0.0.1, proxy" }, ROOT), /got "proxy"/);
});

test("a range of no bits, which is every address, is refused as a proxy, wherever it is written", () => {
  // Every connection would be a proxy, and any visitor could name itself in the header.
  for (const TRUSTED_PROXIES of ["0.0.0.0/0", "::/0", "10.0.0.1, ::/0", "198.51.100.0/0", "10.0.0.0/00", "::ffff:0.0.0.0/0", "private, 0.0.0.0/0"]) {
    assert.throws(() => loadConfig({ TRUSTED_PROXIES }, ROOT), code("CONFIG_BAD_PROXY"), TRUSTED_PROXIES);
  }
  assert.throws(() => loadConfig({ TRUSTED_PROXIES: "10.0.0.1, 0.0.0.0/0" }, ROOT), /every address.*got "0\.0\.0\.0\/0"/);
  // A wide range is still a range: it is said at the start, not refused.
  assert.deepEqual(loadConfig({ TRUSTED_PROXIES: "0.0.0.0/1, ::/1" }, ROOT).trustedProxies, ["0.0.0.0/1", "::/1"]);
});
