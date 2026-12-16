/** What the pages show and are told. */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { faucetAbi, poolAbi } from "../consts/abi.ts";
import { BASE_SYMBOL, QUOTE_SYMBOL } from "../consts/tokens.ts";
import { loadWebSettings } from "../consts/web.ts";
import { contentPolicy, pageView, POLICY_HEADER } from "../modules/web/policy.ts";
import { createSourcesLoader } from "../modules/web/sources.ts";
import { WALLETCONNECT_CONNECT, WALLETCONNECT_FRAMES } from "../consts/walletconnect.ts";
import { describeEvent } from "../modules/market/describe.ts";
import { SWAPS_OF_TRADER } from "../modules/storage/repository.ts";
import { ConfigError } from "../utils/env.ts";
import { formatAge, formatBps, formatPercent, formatUnitsFixed, shortHex } from "../utils/format.ts";
import { ALICE, marketDb, QUOTE_TOKEN, unit } from "./market-data.ts";
import { recordingLog } from "./helpers.ts";

const ONE = 10n ** 18n;
const POOL = "0x9fE46736679d2D9a65F0992F2272dE9f3c7fa6e0";
const FAUCET = "0xCf7Ed3AccA5a467e9e704C703E8D87F634fB0Fc9";

test("an amount is cut to its places, never rounded up", () => {
  assert.equal(formatUnitsFixed(1_234_567n * ONE + 999_999_999_999_999_999n, 18, 2), "1,234,567.99");
  assert.equal(formatUnitsFixed(ONE / 1000n, 18, 4), "0.0010");
  assert.equal(formatUnitsFixed(1n, 18, 4), "0.0000");
  assert.equal(formatUnitsFixed(-5n * ONE, 18, 0), "-5");
  assert.equal(formatUnitsFixed(1_000n * ONE, 18, 0), "1,000");
});

test("shares, addresses and ages read plainly", () => {
  assert.equal(formatPercent(0.0289), "2.89%");
  assert.equal(shortHex(ALICE), "0xA11c…0004");
  assert.deepEqual([3_000, 150_000, 8_000_000].map(formatAge), ["3 s ago", "2 min ago", "2 h ago"]);
});

test("a share keeps the parts of a percent it has", () => {
  assert.deepEqual([200, 250, 49, 1, 1_000n].map(formatBps), ["2%", "2.5%", "0.49%", "0.01%", "10%"]);
  const limit = describeEvent("MaxTradeChanged", { previousBps: "150", newBps: "49" }, QUOTE_TOKEN);
  assert.equal(limit.detail, "Largest trade 1.5% to 0.49%");
});

test("every event the contracts can report has words of its own", () => {
  const names = [...poolAbi, ...faucetAbi].flatMap((item) => (item.type === "event" ? [item.name] : []));
  assert.ok(names.length >= 8);
  for (const name of names) assert.notEqual(describeEvent(name, {}, QUOTE_TOKEN).title, name, name);
});

test("a trade is described from the visitor's side", () => {
  const bought = { tokenIn: QUOTE_TOKEN.toLowerCase(), amountIn: unit(250), amountOut: unit(121.5) };
  assert.equal(describeEvent("Swap", bought, QUOTE_TOKEN).detail, "Bought 121.50 DEMO for 250.00 DUSD");
  const sold = { tokenIn: "0xbase", amountIn: unit(10), amountOut: unit(20) };
  assert.equal(describeEvent("Swap", sold, QUOTE_TOKEN).detail, "Sold 10.00 DEMO for 20.00 DUSD");
  const limit = describeEvent("MaxTradeChanged", { previousBps: "300", newBps: "200" }, QUOTE_TOKEN);
  assert.equal(limit.detail, "Largest trade 3% to 2%");
});

test("the token names are the ones the deployment uses", () => {
  const config = fs.readFileSync(path.join(import.meta.dirname, "..", "scripts", "DeployConfig.sol"), "utf-8");
  assert.ok(config.includes(`BASE_SYMBOL = "${BASE_SYMBOL}"`));
  assert.ok(config.includes(`QUOTE_SYMBOL = "${QUOTE_SYMBOL}"`));
});

test("one wallet's trades are found through their index", () => {
  const db = marketDb([]);
  const plan = db.prepare(`EXPLAIN QUERY PLAN ${SWAPS_OF_TRADER}`).all(ALICE.toLowerCase(), 5);
  assert.match(String(plan.map((row) => row.detail)), /events_trader/);
});

function projectWithDeployment(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "swap-lab-web-"));
  fs.mkdirSync(path.join(root, "consts", "deployments"), { recursive: true });
  const deployment = { chainId: 31_337, pool: POOL, faucet: FAUCET, startBlock: 1 };
  fs.writeFileSync(path.join(root, "consts", "deployments", "31337.json"), JSON.stringify(deployment));
  return root;
}

test("the pages are told the contracts and public addresses, never the server's node address", (t) => {
  const root = projectWithDeployment();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const settings = loadWebSettings({ RPC_URL: "https://node.example/SECRET-KEY" }, root);
  assert.ok(!JSON.stringify(settings).includes("SECRET-KEY"));
  assert.deepEqual(
    [settings.rpcUrl, settings.apiUrl, settings.pool, settings.faucet, settings.walletConnectId],
    ["http://127.0.0.1:8545", "http://127.0.0.1:4310", POOL, FAUCET, null],
  );
  const own = loadWebSettings({ WEB_RPC_URL: "https://public.example/", WEB_API_URL: "https://api.example" }, root);
  assert.deepEqual([own.rpcUrl, own.apiUrl], ["https://public.example", "https://api.example"]);
  // The data service in front of the pages: asked at the pages' own address.
  assert.equal(loadWebSettings({ WEB_API_URL: "/" }, root).apiUrl, "");
});

test("the history is called sample data only when set so, and a mistyped switch is refused", (t) => {
  const root = projectWithDeployment();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const sampleData = (env: Record<string, string>) => loadWebSettings(env, root).sampleData;
  assert.equal(sampleData({}), false);
  assert.equal(sampleData({ SAMPLE_DATA: "false" }), false);
  assert.equal(sampleData({ SAMPLE_DATA: "true" }), true);
  assert.throws(
    () => sampleData({ SAMPLE_DATA: "yes" }),
    (err: unknown) => err instanceof ConfigError && err.code === "CONFIG_NOT_FLAG",
  );
});

test("pages without a deployment or with a bad address do not start", (t) => {
  const root = projectWithDeployment();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const code = (expected: string) => (err: unknown) => err instanceof ConfigError && err.code === expected;
  assert.throws(() => loadWebSettings({ CHAIN_ID: "1" }, root), code("CONFIG_UNKNOWN_CHAIN"));
  assert.throws(() => loadWebSettings({ CHAIN_ID: "84532" }, root), code("CONFIG_NO_DEPLOYMENT"));
  assert.throws(() => loadWebSettings({ WEB_API_URL: "javascript:alert(1)" }, root), code("CONFIG_BAD_ADDRESS"));
});

test("a page runs only scripts that carry its one-time word, and connects only where it must", () => {
  const sources = { rpcUrl: "https://node.example/v1/path", apiUrl: "", phoneWallets: false };
  const rules = new Map(
    contentPolicy("WORD", sources, false)
      .split("; ")
      .map((rule) => [rule.split(" ")[0], rule.split(" ").slice(1)] as const),
  );
  assert.deepEqual(rules.get("script-src"), ["'self'", "'nonce-WORD'", "'strict-dynamic'"]);
  assert.deepEqual(rules.get("connect-src"), ["'self'", "https://node.example"]);
  assert.deepEqual(rules.get("frame-src"), ["'none'"]);
  assert.deepEqual(rules.get("frame-ancestors"), ["'none'"]);
  assert.deepEqual(rules.get("default-src"), ["'self'"]);
  assert.deepEqual(rules.get("object-src"), ["'none'"]);

  const apart = contentPolicy("WORD", { ...sources, apiUrl: "https://api.example" }, false);
  assert.match(apart, /connect-src 'self' https:\/\/node\.example https:\/\/api\.example;/);
  // A development build evaluates code; it is not on otherwise.
  assert.match(contentPolicy("WORD", sources, true), /script-src [^;]*'unsafe-eval'/);
  assert.match(contentPolicy("WORD", null, false), /connect-src 'self';/);
});

test("the policy's settings are loaded once, and a failure is logged once for each kind, with its code", (t) => {
  const root = projectWithDeployment();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { log, lines } = recordingLog();
  let loads = 0;
  let env: Record<string, string> = { CHAIN_ID: "84532" };
  const load = () => {
    loads += 1;
    return loadWebSettings(env, root);
  };
  const sources = createSourcesLoader(load, log);
  // No deployment for that network: the page may connect to nothing but itself, and the log says why, once.
  for (let view = 0; view < 5; view++) assert.equal(sources(), null);
  assert.deepEqual(
    lines.map((line) => [line.level, line.fields.code, line.fields.setting]),
    [["error", "CONFIG_NO_DEPLOYMENT", "DEPLOYMENT_FILE"]],
  );
  // A different failure is told too.
  env = { CHAIN_ID: "1" };
  assert.equal(sources(), null);
  assert.deepEqual(lines.map((line) => line.fields.code), ["CONFIG_NO_DEPLOYMENT", "CONFIG_UNKNOWN_CHAIN"]);
  assert.equal(loads, 6);

  // Once the app is set up the settings are read one time, and kept.
  env = { WEB_RPC_URL: "https://node.example/v1/path" };
  const expected = { rpcUrl: "https://node.example/v1/path", apiUrl: "http://127.0.0.1:4310", phoneWallets: false };
  for (let view = 0; view < 5; view++) assert.deepEqual(sources(), expected);
  assert.equal(loads, 7);
  assert.equal(lines.length, 2);
});

test("a page view is given a policy of its own with its own one-time word, in the request the framework gets and in the answer", () => {
  const sources = { rpcUrl: "https://node.example/key", apiUrl: "", phoneWallets: false };
  const incoming = new Headers({ accept: "text/html", [POLICY_HEADER]: "a policy a visitor sent" });
  const view = pageView(incoming, sources, false);
  assert.equal(view.requestHeaders.get(POLICY_HEADER), view.policy);
  assert.equal(incoming.get(POLICY_HEADER), "a policy a visitor sent");
  // The framework reads the word from the policy; no header of ours carries it.
  assert.deepEqual([...view.requestHeaders.keys()].sort(), ["accept", "content-security-policy"]);
  const wordOf = (policy: string) => /'nonce-([^']+)'/.exec(policy)?.[1] ?? "";
  const word = wordOf(view.policy);
  assert.match(word, /^[A-Za-z0-9+/=]{20,}$/);
  assert.ok([...view.requestHeaders.entries()].every(([name, value]) => name === "content-security-policy" || !value.includes(word)));
  // Each view has a word of its own.
  assert.notEqual(wordOf(pageView(incoming, sources, false).policy), word);
  assert.equal(view.policy, contentPolicy(word, sources, false));
  assert.ok(!view.policy.includes("unsafe-eval"));
  assert.ok(pageView(incoming, sources, true).policy.includes("'unsafe-eval'"));
});

const rulesOf = (policy: string) =>
  new Map(policy.split("; ").map((rule) => [rule.split(" ")[0], rule.split(" ").slice(1)] as const));

test("with phone wallets on, a page reaches the services they use by name, and no secure address in general", () => {
  const sources = { rpcUrl: "https://node.example/v1/path", apiUrl: "https://api.example", phoneWallets: true };
  const rules = rulesOf(contentPolicy("WORD", sources, false));
  assert.deepEqual(rules.get("connect-src"), ["'self'", "https://node.example", "https://api.example", ...WALLETCONNECT_CONNECT]);
  assert.deepEqual(rules.get("frame-src"), [...WALLETCONNECT_FRAMES]);
  for (const name of ["connect-src", "frame-src"]) {
    for (const source of rules.get(name) ?? []) {
      assert.doesNotMatch(source, /^(https?|wss?|data|blob):$|\*/, `${name} names an address, not a kind of address: ${source}`);
    }
  }
  // Every entry is exactly one origin on a secure scheme.
  for (const entry of [...WALLETCONNECT_CONNECT, ...WALLETCONNECT_FRAMES]) {
    assert.ok(URL.canParse(entry) && new URL(entry).origin === entry && /^(https|wss):/.test(entry), entry);
  }
  // The rest of the policy is the same with and without them.
  const without = rulesOf(contentPolicy("WORD", { ...sources, phoneWallets: false }, false));
  for (const name of [...rules.keys()].filter((key) => key !== "connect-src" && key !== "frame-src")) {
    assert.deepEqual(rules.get(name), without.get(name), name);
  }
});

test("without phone wallets the page reaches no wallet service, and with no settings only itself", () => {
  const policy = contentPolicy("WORD", { rpcUrl: "https://node.example", apiUrl: "", phoneWallets: false }, false);
  for (const entry of [...WALLETCONNECT_CONNECT, ...WALLETCONNECT_FRAMES]) assert.ok(!policy.includes(entry), entry);
  assert.match(policy, /frame-src 'none';/);
  const unset = contentPolicy("WORD", null, false);
  assert.match(unset, /connect-src 'self';/);
  assert.match(unset, /frame-src 'none';/);
});

test("the policy names the services the wallet modal uses: its wallet list and its own frame", () => {
  const rules = rulesOf(contentPolicy("WORD", { rpcUrl: "https://node.example", apiUrl: "", phoneWallets: true }, false));
  assert.ok(rules.get("connect-src")?.includes("https://api.web3modal.org"));
  assert.ok(rules.get("frame-src")?.includes("https://secure.walletconnect.org"));
  assert.ok(rules.get("connect-src")?.includes("wss://relay.walletconnect.org"));
});
