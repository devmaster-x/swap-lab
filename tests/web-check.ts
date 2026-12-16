/**
 * The pages as a visitor meets them: a local test chain, the reader, the data service and the built pages,
 * used through a real browser with a test wallet. Needs `forge` and `anvil` on the PATH, and Edge or Chrome.
 * Pictures of the pages are left in `cache/web-check/`.
 */

import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  createPublicClient,
  createWalletClient,
  decodeFunctionData,
  http,
  parseEther,
  type Address,
  type Hash,
  type Hex,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { faucetAbi, poolAbi, tokenAbi } from "../consts/abi.ts";
import { PROJECT_ROOT } from "../consts/config.ts";
import { deploy, freePort, LOCAL_OWNER, startChain } from "../scripts/local-chain.ts";
import { startNext } from "../scripts/next.ts";
import { saveDeployment } from "../scripts/save-deployment.ts";
import { formatUnitsFixed, shortHex } from "../utils/format.ts";
import { waitUntilOk } from "../utils/http.ts";
import { sleep } from "../utils/time.ts";
import { openBrowser, type Page } from "./browser.ts";
import { testWalletScript } from "./test-wallet.ts";

const WORK = path.join(PROJECT_ROOT, "cache", "web-check");
const ONE = 10n ** 18n;
/** The longest a confirmed trade may take to reach the pages (requirement 1). */
const SEEN_WITHIN_MS = 15_000;
/** Long enough for the pages to ask for everything again twice. */
const WATCHED_MS = 21_000;
/** The most questions one open page, without a wallet, may ask the node in that time. */
const MOST_QUESTIONS = 6;
/** Stands in for the server's private node address; no page may carry it. */
const SECRET = "SERVER-ONLY-KEY";
const SAMPLE_NOTICE = "Sample data: the earlier trades were made by a script, not by people.";
const START_LIMIT_MS = 30_000;

const children: ChildProcess[] = [];
/** Programs that start programs of their own, all of which must end with them. */
const trees: ChildProcess[] = [];

function stopTree(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null) return;
  // Here a stopped program does not take the ones it started with it.
  if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"]);
  else child.kill("SIGTERM");
}
let browser: Page | undefined;
let passed = 0;

async function check(name: string, work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch (err) {
    process.stdout.write(`FAIL  ${name}\n`);
    await browser?.picture(path.join(WORK, "failure.png")).catch(() => {});
    throw err;
  }
  passed += 1;
  process.stdout.write(`ok    ${name}\n`);
}

function program(file: string, env: NodeJS.ProcessEnv): ChildProcess {
  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", file], {
    cwd: PROJECT_ROOT,
    env,
    stdio: ["ignore", fs.openSync(path.join(WORK, `${path.basename(file, ".ts")}.out`), "w"), "inherit"],
  });
  children.push(child);
  return child;
}

async function buildPages(): Promise<void> {
  const out = path.join(WORK, "build.out");
  const file = fs.openSync(out, "w");
  const code = await new Promise((resolve) => startNext(["build"], { stdio: ["ignore", file, file] }).on("exit", resolve));
  fs.closeSync(file);
  assert.equal(code, 0, fs.readFileSync(out, "utf-8"));
}

/** Page expressions. */
const TRADE_ROWS = "section[aria-labelledby=trades-title] tbody";
const has = (text: string): string => `document.body.innerText.includes(${JSON.stringify(text)})`;
const primary = `document.querySelector("button.primary")`;
const primaryIs = (label: string, enabled = true): string =>
  `${primary}?.innerText.trim() === ${JSON.stringify(label)} && ${primary}.disabled === ${!enabled}`;
const tradeMessage = (text: string): string =>
  `document.querySelector(".swap > .status")?.innerText.includes(${JSON.stringify(text)})`;

async function main(): Promise<void> {
  fs.rmSync(WORK, { recursive: true, force: true });
  fs.mkdirSync(WORK, { recursive: true });

  const chain = await startChain(foundry.id);
  children.push(chain.process);
  const run = deploy(chain.url);
  assert.equal(run.status, 0, run.output);
  const deploymentPath = path.join(WORK, "deployment.json");
  const deployment = saveDeployment(foundry.id, deploymentPath);

  const client = createPublicClient({ chain: foundry, transport: http(chain.url), pollingInterval: 100 });
  const wallet = createWalletClient({ chain: foundry, transport: http(chain.url) });
  const [, alice, visitor] = await wallet.getAddresses();
  assert.ok(alice && visitor);
  const pool = { address: deployment.pool, abi: poolAbi } as const;
  const quoteToken = await client.readContract({ ...pool, functionName: "quoteToken" });
  const baseToken = await client.readContract({ ...pool, functionName: "baseToken" });
  const balance = (token: Address, account: Address) =>
    client.readContract({ address: token, abi: tokenAbi, functionName: "balanceOf", args: [account] });
  const confirm = async (hash: Hash) => {
    const receipt = await client.waitForTransactionReceipt({ hash });
    assert.equal(receipt.status, "success", `transaction ${hash} failed`);
  };

  const apiPort = await freePort();
  const webPort = await freePort();
  const web = `http://127.0.0.1:${webPort}`;
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    CHAIN_ID: String(foundry.id),
    RPC_URL: chain.url,
    DEPLOYMENT_FILE: deploymentPath,
    DB_PATH: path.join(WORK, "reader.db"),
    LOG_DIR: path.join(WORK, "logs"),
    LOG_LEVEL: "info",
    POLL_SEC: "1",
    WATCH_SEC: "1",
    ALERT_AFTER_SEC: "2",
    API_PORT: String(apiPort),
    WEB_ORIGINS: web,
    STALE_AFTER_SEC: "5",
  };
  await check("the pages build", buildPages);
  const reader = program("app/reader.ts", env);
  const api = program("app/api-server.ts", env);
  const pages = (port: number, out: string, sampleData: string) =>
    startNext(["start", "--port", String(port), "--hostname", "127.0.0.1"], {
      stdio: ["ignore", fs.openSync(path.join(WORK, out), "w"), "inherit"],
      env: {
        ...env,
        RPC_URL: `http://127.0.0.1:1/${SECRET}`,
        WEB_RPC_URL: chain.url,
        WEB_API_URL: `http://127.0.0.1:${apiPort}`,
        SAMPLE_DATA: sampleData,
      },
    });
  children.push(pages(webPort, "web.out", "true"));
  await waitUntilOk(`http://127.0.0.1:${apiPort}/api/health`, START_LIMIT_MS);
  await waitUntilOk(web, START_LIMIT_MS);
  // Started once the data is current, so the start itself is no outage.
  program("app/watchdog.ts", env);

  await check("pages call the history sample data only when told it is", async () => {
    const port = await freePort();
    const unset = pages(port, "web-unset.out", "");
    children.push(unset);
    await waitUntilOk(`http://127.0.0.1:${port}`, START_LIMIT_MS);
    const html = await fetch(`http://127.0.0.1:${port}`).then((r) => r.text());
    assert.ok(html.includes("Test network"), "the page was not served");
    assert.ok(!html.includes("Sample data"), "real history is called sample data");
    unset.kill();
  });

  browser = await openBrowser();
  const page = browser;
  const picture = (name: string) => page.picture(path.join(WORK, `${name}.png`));
  const click = async (label: string, within = "body") => {
    const expression = `(() => {
      const found = [...document.querySelector(${JSON.stringify(within)}).querySelectorAll("button")]
        .find((b) => b.innerText.trim().includes(${JSON.stringify(label)}) && !b.disabled);
      found?.click();
      return found !== undefined;
    })()`;
    await page.until(expression, `a button "${label}" to press`);
  };
  const type = async (value: string) => {
    await page.run(`(() => {
      const input = document.querySelector(".swap input");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ${JSON.stringify(value)});
      input.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
  };
  const signed = () => page.run<Array<{ to: Address; data: Hex; chain: string }>>("window.testWallet.signed");

  await page.screen(1280, 900);
  await page.scheme("dark");
  await page.beforeLoad(testWalletScript({ rpcUrl: chain.url, account: visitor }));

  await check("without a wallet the market shows price, pool, chart and the test network notice", async () => {
    await page.goto(`${web}/`);
    for (const text of ["2.0431", "408,620", "Test network · no real value · not audited.", SAMPLE_NOTICE, "Connect wallet"]) {
      await page.until(has(text), `"${text}" on the page`);
    }
    await page.until(`document.querySelector(".chart-canvas canvas")`, "the chart");
    await page.until(`document.querySelector('.credit a[href="https://www.tradingview.com/"]')`, "the chart credit");
    assert.equal(await page.run(`document.querySelector(".banner")?.innerText ?? ""`), "");
    const html = await fetch(web).then((r) => r.text());
    assert.ok(!html.includes(SECRET), "the page carries the server's node address");
  });

  await check("each page view allows only its own scripts", async () => {
    const policyOf = async (path: string): Promise<string> => {
      const response = await fetch(web + path);
      return response.headers.get("content-security-policy") ?? "";
    };
    const scripts = (policy: string): string => policy.split("; ").find((rule) => rule.startsWith("script-src ")) ?? "";
    const first = scripts(await policyOf("/"));
    assert.match(first, /^script-src 'self' 'nonce-[A-Za-z0-9+/=]{20,}' 'strict-dynamic'$/);
    assert.notEqual(scripts(await policyOf("/")), first, "two page views share one word");
    for (const path of ["/activity", "/how-it-is-built", "/no-such-page"]) {
      assert.match(scripts(await policyOf(path)), /'nonce-/, path);
    }
    assert.match(await policyOf("/"), new RegExp(`connect-src 'self' ${chain.url} http://127\\.0\\.0\\.1:${apiPort};`));
    // Code written into the page from outside its scripts does not run, and the browser says so.
    const [ran, refused] = await page.run<[boolean, number]>(`(async () => {
      let refused = 0;
      document.addEventListener("securitypolicyviolation", () => (refused += 1));
      const picture = document.createElement("img");
      picture.setAttribute("onerror", "window.ranFromOutside = true");
      picture.src = "data:,none";
      document.body.append(picture);
      await new Promise((resolve) => setTimeout(resolve, 500));
      picture.remove();
      return [window.ranFromOutside === true, refused];
    })()`);
    assert.deepEqual([ran, refused > 0], [false, true]);
    assert.deepEqual(page.problems.filter((problem) => !/Content Security Policy|inline event handler/i.test(problem)), []);
    page.problems.length = 0;
  });

  await check("an open page asks the node for little", async () => {
    const from = page.posts.length;
    await sleep(WATCHED_MS);
    const questions = page.posts
      .slice(from)
      .filter((post) => post.url.startsWith(chain.url))
      .flatMap((post) => [JSON.parse(post.body)].flat() as Array<{ method: string }>);
    const methods = questions.map((q) => q.method).join(", ");
    process.stdout.write(`      ${questions.length} questions in ${WATCHED_MS / 1000} seconds\n`);
    assert.ok(questions.length > 0, "the page asked nothing, so nothing was measured");
    assert.ok(questions.length <= MOST_QUESTIONS, `${questions.length} questions: ${methods}`);
  });

  await check(`a confirmed trade appears within ${SEEN_WITHIN_MS / 1000} seconds`, async () => {
    await confirm(await wallet.writeContract({ address: deployment.faucet, abi: faucetAbi, account: alice, functionName: "claim" }));
    await confirm(
      await wallet.writeContract({ address: quoteToken, abi: tokenAbi, account: alice, functionName: "approve", args: [deployment.pool, 1_000n * ONE] }),
    );
    const deadline = (await client.getBlock()).timestamp + 600n;
    await confirm(
      await wallet.writeContract({ ...pool, account: alice, functionName: "swap", args: [quoteToken, 1_000n * ONE, 1n, deadline] }),
    );
    await page.until(
      `document.querySelector("${TRADE_ROWS}")?.innerText.includes("Buy") && ${has(shortHex(alice))}`,
      "the new trade",
      SEEN_WITHIN_MS,
    );
    await page.until(`!${has("2.0431")}`, "the new price", SEEN_WITHIN_MS);
    assert.ok(page.requests.some((url) => url.endsWith("/api/live")), "the page does not listen for changes");
  });

  await check("a refused amount gives its reason before a wallet is connected", async () => {
    await type("5000");
    await page.until(tradeMessage("Too large: one trade may use at most"), "the size limit message");
    await type("0.000000000000000001");
    await page.until(tradeMessage("Amount too small"), "the too small message");
    await type("abc");
    await page.until(tradeMessage("Enter a number"), "the format message");
    await type("250");
    await page.until(`!${tradeMessage("Enter a number")}`, "the message to clear");
  });

  const walletChain = () => page.run<string>(`window.ethereum.request({ method: "eth_chainId" })`);
  const local = `0x${foundry.id.toString(16)}`;

  await check("connecting a wallet takes it to the right network", async () => {
    assert.equal(await walletChain(), "0x1");
    await click("Connect wallet", "header");
    await click("Test Wallet");
    await page.until(tradeMessage("Get test tokens first"), "the connection");
    assert.equal(await walletChain(), local);
  });

  await check("a wallet moved to another network is asked to switch back", async () => {
    await page.run(`window.testWallet.moveTo("0x1")`);
    await page.until(primaryIs("Switch to Local test chain"), "the request to switch");
    await picture("wrong-network");
    await click("Switch to Local test chain", ".swap");
    await page.until(tradeMessage("Get test tokens first"), "the switch");
    assert.equal(await walletChain(), local);
  });

  await check("test tokens are given once, and a second claim is refused with its time", async () => {
    await click("Get test tokens", ".faucet");
    await page.until(has("are in your wallet"), "the claim");
    await page.until(has("balance 10,000.00 DUSD"), "the balance");
    assert.equal(await balance(baseToken, visitor), 500n * ONE);
    await page.goto(`${web}/`);
    await page.until(has("You already claimed. The next claim is possible from"), "the refusal");
    assert.equal(await page.run(`[...document.querySelectorAll(".faucet button")].every((b) => b.disabled)`), true);
  });

  await check("the exact amount is allowed, then bought for what was shown", async () => {
    await type("250");
    await page.until(primaryIs("Allow DUSD"), "the request to allow");
    await click("Allow DUSD", ".swap");
    await page.until(primaryIs("Buy DEMO"), "the buy button");
    const [approval] = await signed();
    assert.ok(approval);
    // The pool, and exactly the amount of this trade.
    const [spender, allowed] = decodeFunctionData({ abi: tokenAbi, data: approval.data }).args as [Address, bigint];
    assert.deepEqual([spender.toLowerCase(), allowed], [deployment.pool.toLowerCase(), 250n * ONE]);
    const shown = await page.run<string>(`document.querySelector(".swap output").innerText.trim()`);
    const expected = await client.readContract({ ...pool, functionName: "getAmountOut", args: [quoteToken, 250n * ONE] });
    assert.equal(shown, formatUnitsFixed(expected, 18, 4));
    await picture("ready-to-buy");
    await click("Buy DEMO", "form");
    await page.until(has(`Trade confirmed: you received ${shown} DEMO.`), "the confirmation");
    assert.deepEqual((await signed()).map((sent) => sent.chain), [local, local]);
    // The headline figures stand out: the label rule must not reach the value inside.
    const sizes = await page.run<string[]>(
      `[...document.querySelectorAll(".tile strong, .tile strong span.up, .tile strong span.down")].map((e) => getComputedStyle(e).fontSize)`,
    );
    assert.ok(sizes.length >= 5 && sizes.every((size) => size === "23px"), sizes.join());
    assert.equal(await balance(baseToken, visitor), 500n * ONE + expected);
    assert.equal(await balance(quoteToken, visitor), 9_750n * ONE);
    const swap = (await signed()).at(-1)!;
    const call = decodeFunctionData({ abi: poolAbi, data: swap.data });
    const [, , minimum, deadline] = call.args as readonly [Address, bigint, bigint, bigint];
    assert.equal(minimum, (expected * 9_950n) / 10_000n);
    const away = deadline - BigInt(Math.floor(Date.now() / 1000));
    assert.ok(away > 500n && away <= 610n, `the time limit is ${away} s away`);
    await picture("bought");
  });

  await check("a request refused in the wallet sends nothing", async () => {
    await type("100");
    await page.until(primaryIs("Allow DUSD"), "the request to allow");
    const before = await client.getTransactionCount({ address: visitor });
    await page.run("window.testWallet.refuseNext = true");
    await click("Allow DUSD", ".swap");
    await page.until(has("You refused the request in your wallet. Nothing was sent."), "the refusal message");
    assert.equal(await client.getTransactionCount({ address: visitor }), before);
  });

  await check("a wallet that changed network unnoticed is sent nothing", async () => {
    const before = (await signed()).length;
    await page.run(`window.testWallet.driftTo("0x1")`);
    await click("Allow DUSD", ".swap");
    await page.until(has("Your wallet is on another network. Nothing was sent."), "the refusal message");
    assert.equal((await signed()).length, before);
    await page.run(`window.testWallet.driftTo("${local}")`);
  });

  await check("selling works, and a missing balance is told", async () => {
    await click("Sell DEMO", ".swap .segment");
    await type("100000");
    await page.until(tradeMessage("Too large"), "the size limit message");
    await type("1500");
    await page.until(tradeMessage("Not enough DEMO in your wallet."), "the balance message");
    await type("10");
    await click("Allow DEMO", ".swap");
    await click("Sell DEMO", "form");
    await page.until(has("Trade confirmed: you received"), "the confirmation");
  });

  await check("my trades show only this wallet's, marked as the visitor's", async () => {
    await click("Mine");
    await page.until(
      `[...document.querySelectorAll("${TRADE_ROWS} tr")].map((r) => r.innerText.includes("You")).join() === "true,true"`,
      "two trades of the visitor",
    );
  });

  await check("a paused pool says so and cannot be traded", async () => {
    await confirm(await wallet.writeContract({ ...pool, account: LOCAL_OWNER, functionName: "pause" }));
    await page.until(tradeMessage("Trading is paused by the owner."), "the pause message");
    assert.equal(await page.run(`${primary}.disabled`), true);
    await picture("paused");
    await confirm(await wallet.writeContract({ ...pool, account: LOCAL_OWNER, functionName: "unpause" }));
    await page.until(`!${tradeMessage("paused")}`, "trading to resume");
  });

  await check("the chart can be read with the keyboard", async () => {
    await page.run(`document.querySelector(".chart-canvas").focus()`);
    await page.press("ArrowLeft");
    await page.until(`document.querySelector(".chart [role=status]").innerText.includes("DUSD at")`, "a spoken value");
    await picture("market");
  });

  await check("the activity page shows health, limits and every event", async () => {
    await page.goto(`${web}/activity`);
    for (const text of ["✓ Healthy", "0 blocks behind", "Open", "2% of the pool", "Trading paused", "Trading resumed",
      "Test tokens claimed", "Tokens added to the pool", "Trade limit set", "Owner set", "Bought", "Sold",
      "No alerts recorded."]) {
      await page.until(has(text), `"${text}" on the page`);
    }
    const events = await client.getLogs({ address: [deployment.pool, deployment.faucet], fromBlock: 0n });
    await page.until(`document.querySelectorAll("tbody tr").length === ${events.length}`, "every event in the table");
    await picture("activity");
  });

  await check("the page on how it is built states the limits and credits the chart library", async () => {
    await page.goto(`${web}/how-it-is-built`);
    await page.until(has("Not audited"), "the audit state");
    await page.until(`document.querySelector('a[href="https://www.tradingview.com/"]')`, "the chart credit");
    await picture("how-it-is-built");
  });

  await check("the demo bot's trades are labelled where they show, and its key is never written down", async () => {
    const key = generatePrivateKey();
    const bot = privateKeyToAccount(key).address;
    await confirm(await wallet.sendTransaction({ account: LOCAL_OWNER, to: bot, value: parseEther("1") }));
    await page.goto(`${web}/`);
    const trader = program("app/demo-trader.ts", { ...env, DEMO_TRADER_KEY: key, DEMO_TRADER_EVERY_SEC: "1" });
    await page.until(
      `document.querySelector("${TRADE_ROWS}")?.innerText.includes("Demo bot")`,
      "a labelled trade",
      SEEN_WITHIN_MS,
    );
    await page.until(has("Price and volume include trades by the demo bot."), "the note at the chart");
    await page.until(has("% by the demo bot"), "its share of the volume");
    assert.equal(await page.run(has(shortHex(bot))), false, "a trade of the bot shows as somebody's");
    await picture("demo-bot");
    trader.kill();
    await page.goto(`${web}/activity`);
    await page.until(has("by the demo bot"), "its count of trades");
    await page.until(
      `[...document.querySelectorAll("section[aria-labelledby=events-title] tbody tr")]
        .some((row) => row.innerText.includes("Demo bot"))`,
      "a labelled event",
    );
    const written = [path.join(WORK, "demo-trader.out"), path.join(WORK, "logs", "demo-trader.log")]
      .map((file) => fs.readFileSync(file, "utf-8"))
      .join();
    assert.ok(written.includes(bot), "the trader logged nothing");
    assert.ok(!written.toLowerCase().includes(key.slice(2).toLowerCase()), "the key is in the log");
  });

  await check("on a phone every page fits the width and keeps the notice", async () => {
    await page.screen(390, 844, true);
    for (const [name, address] of [["market", "/"], ["activity", "/activity"], ["how", "/how-it-is-built"]] as const) {
      await page.goto(`${web}${address}`);
      await page.until(`!${has("Loading")}`, "the data");
      await sleep(500);
      const width = await page.run<number>("document.documentElement.scrollWidth");
      assert.ok(width <= 390, `${address} is ${width} wide`);
      await page.until(has("Test network · no real value"), "the notice");
      await page.until(has(SAMPLE_NOTICE), "the sample data notice");
      if (name !== "how") {
        // Every listed transaction stays reachable on a narrow screen.
        const list = name === "market" ? "trades-title" : "events-title";
        const column = `document.querySelector("section[aria-labelledby=${list}] th:last-child")`;
        await page.until(`${column}?.innerText === "Transaction" && ${column}.offsetWidth > 0`, "the transaction column");
        const table = `document.querySelector("section[aria-labelledby=${list}] .scroll")`;
        await page.until(`${table}.scrollWidth <= ${table}.clientWidth`, `the table of ${address} to fit the screen`);
      }
      await picture(`phone-${name}`);
    }
    await page.screen(1280, 900);
    await page.scheme("light");
    await page.goto(`${web}/`);
    await page.until(`document.querySelector(".chart-canvas canvas") && ${has("DUSD")}`, "the light page");
    await sleep(800);
    await picture("market-light");
    await page.scheme("dark");
  });

  await check("no errors or warnings in the browser, and nothing asked from outside this computer", async () => {
    assert.deepEqual(page.problems, []);
    const outside = page.requests.filter((url) => !/^(data:|blob:|about:|(https?|ws):\/\/127\.0\.0\.1[:/])/.test(url));
    assert.deepEqual([...new Set(outside)], []);
  });

  await check("when the reader stops, the page says the data is old", async () => {
    reader.kill();
    await page.until(has("The data is old: the blockchain was last read"), "the warning");
    await picture("old-data");
  });

  await check("the stopped reader gives one alert, marked recovered when it is back", async () => {
    const alerts = `document.querySelectorAll("section[aria-labelledby=alerts-title] li")`;
    const first = `${alerts}[0]?.innerText`;
    await page.goto(`${web}/activity`);
    await page.until(
      `${first}?.includes("The reader stopped") && ${first}.includes("Open")`,
      "the open alert",
    );
    await picture("alert-open");
    program("app/reader.ts", env);
    await page.until(`${first}?.includes("Recovered after")`, "the recovery");
    assert.equal(await page.run(`${alerts}.length`), 1);
    const log = fs.readFileSync(path.join(WORK, "logs", "watchdog.log"), "utf-8");
    assert.equal(log.split("WATCH_ALERT").length - 1, 1, log);
    await picture("alert-recovered");
    await page.goto(`${web}/`);
    await page.until(`document.querySelector(".chart-canvas canvas")`, "the market page");
  });

  await check("when the data service stops, the page says so", async () => {
    api.kill();
    await page.until(has("The data service cannot be reached."), "the warning", 30_000);
  });

  // The app as a host runs it: every part from one start script, behind one address.
  const hostedPort = await freePort();
  const hosted = `http://127.0.0.1:${hostedPort}`;
  const hostedOut = path.join(WORK, "hosted.out");
  const out = fs.openSync(hostedOut, "w");
  const started = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "scripts/start.ts"], {
    cwd: PROJECT_ROOT,
    env: {
      ...env,
      PORT: String(hostedPort),
      API_PORT: "",
      API_HOST: "127.0.0.1",
      WEB_PORT: String(await freePort()),
      DB_PATH: path.join(WORK, "hosted.db"),
      LOG_DIR: path.join(WORK, "hosted-logs"),
      RPC_URL: chain.url,
      WEB_RPC_URL: chain.url,
      WEB_ORIGINS: "http://unused.example",
      DEMO_TRADER: "false",
    },
    stdio: ["ignore", out, out],
  });
  trees.push(started);
  /** What the browser had reported before the hosted app was opened: a stopped data service among it. */
  let knownProblems = 0;

  await check("started for a host, one address serves the pages and the data", async () => {
    await waitUntilOk(`${hosted}/api/health`, START_LIMIT_MS);
    await waitUntilOk(hosted, START_LIMIT_MS);
    // The earlier page asks the stopped data service every 3 s; it is closed so that only the hosted page's requests count.
    await page.goto("about:blank");
    const before = page.requests.length;
    knownProblems = page.problems.length;
    await page.goto(`${hosted}/`);
    await page.until(`document.querySelector(".chart-canvas canvas")`, "the chart");
    await page.until(has(shortHex(alice)), "the trades");
    assert.equal(await page.run(`document.querySelector(".banner")?.innerText ?? ""`), "");
    const asked = page.requests.slice(before).filter((url) => /^(https?|ws):/.test(url));
    const elsewhere = asked.filter((url) => !url.startsWith(hosted) && !url.startsWith(chain.url));
    assert.deepEqual([...new Set(elsewhere)], [], fs.readFileSync(hostedOut, "utf-8"));
    assert.ok(asked.includes(`${hosted}/api/live`), "the page does not listen for changes at its own address");
  });

  await check("there, a change is announced to the page at once, through the same address", async () => {
    const answer = await fetch(`${hosted}/api/live`);
    const reader = answer.body!.getReader();
    const told = async (): Promise<string> => new TextDecoder().decode((await reader.read()).value);
    try {
      assert.match(answer.headers.get("content-type") ?? "", /^text\/event-stream/);
      // A page that connects is told the state as it is; the next message is the change.
      let text = await told();
      const announced = (): number => text.split("event: change").length - 1;
      assert.equal(announced(), 1, text);
      const deadline = (await client.getBlock()).timestamp + 600n;
      const args = [quoteToken, 10n * ONE, 1n, deadline] as const;
      const allowed = [deployment.pool, 10n * ONE] as const;
      await confirm(
        await wallet.writeContract({ address: quoteToken, abi: tokenAbi, account: alice, functionName: "approve", args: allowed }),
      );
      await confirm(await wallet.writeContract({ ...pool, account: alice, functionName: "swap", args }));
      const sent = Date.now();
      while (announced() < 2) {
        assert.ok(Date.now() - sent < SEEN_WITHIN_MS, `no change was announced: ${text}`);
        text += await told();
      }
      // Sooner than the pages would have asked by themselves.
      assert.ok(Date.now() - sent < 8_000, `announced after ${Date.now() - sent} ms`);
    } finally {
      await reader.cancel();
    }
    assert.deepEqual(page.problems.slice(knownProblems), []);
  });
}

try {
  await main();
  process.stdout.write(`\nweb check passed: ${passed} checks\n`);
} catch (err) {
  process.stderr.write(`\n${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
  process.stdout.write(`web check FAILED after ${passed} checks\n`);
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  for (const child of children) child.kill();
  for (const tree of trees) stopTree(tree);
}
