import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { API_NO_DATA, API_TOO_MANY_REQUESTS, TOO_MANY_LEAST_WAIT_MS } from "../consts/api.ts";
import { pagesThemes } from "../modules/api/busy-page.ts";
import { createApi, limitPerAddress, type Api, type ApiOptions } from "../modules/api/server.ts";
import type { ActivityView, ApiError, HealthView, MarketView, TradesView } from "../modules/api/types.ts";
import { checkpoints, saveStatus } from "../modules/storage/repository.ts";
import type { Db } from "../utils/db.ts";
import { added, ALICE, BOB, marketDb, POOL_ADDRESS, QUOTE_TOKEN, swapped } from "./market-data.ts";
import { memoryDb, recordingLog, storeEvents, within } from "./helpers.ts";

const ORIGIN = "http://localhost:4300";
const PAGES_STYLE = fs.readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
const NOW = 105_000;

const filled = (): Db =>
  marketDb([
    added(1, 100, 200),
    swapped(2, "buy", { base: 20, quote: 50, reserves: [80, 250] }, { trader: ALICE }),
    swapped(3, "sell", { base: 20, quote: 40, reserves: [100, 210] }, { trader: BOB }),
  ]);

interface Started {
  api: Api;
  url: string;
  lines: ReturnType<typeof recordingLog>["lines"];
  get<T>(path: string, init?: RequestInit): Promise<{ status: number; body: T; headers: Headers }>;
}

async function start(t: TestContext, changes: Partial<ApiOptions> = {}, db: Db = filled()): Promise<Started> {
  const { log, lines } = recordingLog();
  const api = createApi({
    database: () => db,
    chainId: 31_337,
    log,
    now: () => NOW,
    allowedOrigins: [ORIGIN],
    limits: { staleAfterMs: 30_000, behindBlocks: 10, longestQuietMs: null },
    maxListeners: 2,
    maxConnectionsPerAddress: 0,
    maxListenersPerVisitor: 0,
    maxRequestsPerMinute: 0,
    clientAddressHeader: null,
    trustedProxies: [],
    // Checks run when a test asks for them.
    livePollMs: 3_600_000,
    heartbeatMs: 3_600_000,
    ...changes,
  });
  await new Promise<void>((resolve) => api.server.listen(0, "127.0.0.1", resolve));
  t.after(() => api.close());
  const url = `http://127.0.0.1:${(api.server.address() as AddressInfo).port}`;
  return {
    api,
    url,
    lines,
    get: async <T>(path: string, init?: RequestInit) => {
      const response = await fetch(url + path, init);
      return { status: response.status, body: (await response.json()) as T, headers: response.headers };
    },
  };
}

test("the market answer holds the price, its change, the volume, the pool and the switches", async (t) => {
  const { get } = await start(t);
  const { status, body } = await get<MarketView>("/api/market?range=1H");
  assert.equal(status, 200);
  assert.deepEqual(
    [body.pool, body.range, body.price, body.volume, body.poolValue, body.health.state],
    [POOL_ADDRESS, "1H", 2.1, 90, 420, "ok"],
  );
  assert.ok(Math.abs((body.change ?? 0) - 0.05) < 1e-12);
  assert.deepEqual(body.trading, { paused: false, maxTradeBps: null });
  assert.equal(body.series.at(-1)?.price, 2.1);
  assert.equal((await get<MarketView>("/api/market")).body.range, "24H");
});

test("trades come newest first, limited, and for one wallet when asked", async (t) => {
  const { get } = await start(t);
  const all = await get<TradesView>("/api/trades");
  assert.equal(all.body.quoteToken, QUOTE_TOKEN);
  assert.deepEqual(all.body.trades.map((trade) => trade.blockNumber), [3, 2]);
  assert.deepEqual((await get<TradesView>("/api/trades?limit=1")).body.trades.map((trade) => trade.blockNumber), [3]);
  // The wallet's address in whatever capitals the caller uses.
  const own = await get<TradesView>(`/api/trades?trader=${ALICE.toLowerCase()}`);
  assert.deepEqual(own.body.trades.map((trade) => [trade.blockNumber, trade.trader]), [[2, ALICE]]);
});

test("the activity answer pages through every event without internal values", async (t) => {
  const { get } = await start(t);
  const first = await get<ActivityView>("/api/activity?limit=2");
  assert.deepEqual(
    [first.body.events.map((event) => event.blockNumber), first.body.next, first.body.tradesLastDay],
    [[3, 2], "2:0", 2],
  );
  assert.ok(!("blockHash" in first.body.events[0]!));
  const rest = await get<ActivityView>(`/api/activity?limit=2&before=${first.body.next}`);
  assert.deepEqual([rest.body.events.map((event) => event.blockNumber), rest.body.next], [[1], null]);
  assert.equal((await get<ActivityView>("/api/activity?limit=3")).body.next, null);
});

test("unchecked input is refused with a named reason", async (t) => {
  const { get } = await start(t);
  const paths = [
    "/api/market?range=1Y",
    "/api/market?range=toString",
    "/api/market?range=1H&range=7D",
    "/api/trades?limit=0",
    "/api/trades?limit=101",
    "/api/trades?limit=1e2",
    "/api/trades?trader=0x12",
    "/api/trades?trader=%27%20OR%201",
    "/api/activity?before=1",
    "/api/activity?before=-1:0",
  ];
  for (const path of paths) {
    const { status, body } = await get<ApiError>(path);
    assert.deepEqual([status, body.error.code], [400, "API_BAD_REQUEST"], path);
  }
});

test("only known addresses and only reading are answered", async (t) => {
  const { get, lines } = await start(t);
  for (const path of ["/", "/api", "/api/constructor", "/api/market/..%2f.."]) {
    assert.equal((await get<ApiError>(path)).status, 404, path);
  }
  for (const method of ["POST", "DELETE", "OPTIONS"]) {
    const { status, body, headers } = await get<ApiError>("/api/market", { method });
    assert.deepEqual([status, body.error.code, headers.get("allow")], [405, "API_METHOD_NOT_ALLOWED", "GET"]);
  }
  assert.ok(lines.some((line) => line.level === "warn" && line.fields.code === "API_METHOD_NOT_ALLOWED"));
});

test("only the project's own pages may read the answers from a browser", async (t) => {
  const { get } = await start(t);
  const allowed = await get("/api/market", { headers: { Origin: ORIGIN } });
  assert.equal(allowed.headers.get("access-control-allow-origin"), ORIGIN);
  assert.equal(allowed.headers.get("x-content-type-options"), "nosniff");
  assert.equal(allowed.headers.get("cache-control"), "no-store");
  for (const origin of ["http://evil.example", "http://localhost:4300.evil.example", "null"]) {
    const other = await get("/api/market", { headers: { Origin: origin } });
    assert.equal(other.headers.get("access-control-allow-origin"), null, origin);
  }
});

test("without data, or with data of another network, the answer says so", async (t) => {
  const cases: Array<[Partial<ApiOptions>, string]> = [
    [{ database: () => null }, API_NO_DATA],
    [{ database: () => memoryDb() }, API_NO_DATA],
    [{ chainId: 84_532 }, "API_OTHER_CHAIN"],
  ];
  for (const [changes, code] of cases) {
    const { get } = await start(t, changes);
    const { status, body } = await get<ApiError>("/api/market");
    assert.deepEqual([status, body.error.code], [503, code]);
  }
  // The pages act on these words, so what the service sends and what they name must be the same words.
  assert.deepEqual([API_NO_DATA, API_TOO_MANY_REQUESTS], ["API_NO_DATA", "API_TOO_MANY_REQUESTS"]);
});

test("a failure inside tells the caller nothing about it", async (t) => {
  const { get, lines } = await start(t, {
    database: () => {
      throw new Error("secret path /data/key");
    },
  });
  const { status, body } = await get<ApiError>("/api/market");
  assert.deepEqual([status, body.error.code], [500, "API_FAILED"]);
  assert.ok(!JSON.stringify(body).includes("secret"));
  assert.ok(lines.some((line) => line.level === "error" && String(line.fields.error).includes("secret path")));
});

test("the health answer's status code says whether the data is current", async (t) => {
  let now = NOW;
  const { get } = await start(t, { now: () => now });
  assert.deepEqual([(await get("/api/health")).status], [200]);
  now = 100_000 + 30_001;
  const stale = await get<HealthView>("/api/health");
  assert.deepEqual([stale.status, stale.body.health.state, stale.body.health.ageMs], [503, "stale", 30_001]);
});

test("a reader far behind the newest block is called behind", async (t) => {
  const db = filled();
  const position = checkpoints(db)[0]!;
  saveStatus(db, position, { headBlock: 14, readBlock: 3, readAtMs: NOW });
  const { get } = await start(t, {}, db);
  assert.equal((await get<HealthView>("/api/health")).body.health.state, "behind");
  saveStatus(db, position, { headBlock: 13, readBlock: 3, readAtMs: NOW });
  assert.equal((await get<HealthView>("/api/health")).body.health.state, "ok");
});

/** Opens a bare connection that sends nothing, and says whether the service has closed it. */
async function silent(t: TestContext, url: string): Promise<{ closed: () => boolean; end: () => void }> {
  const socket = net.connect(Number(new URL(url).port), "127.0.0.1");
  let closed = false;
  socket.on("close", () => (closed = true));
  socket.on("error", () => {});
  socket.resume();
  t.after(() => void socket.destroy());
  await new Promise<void>((resolve) => socket.once("connect", () => resolve()));
  return { closed: () => closed, end: () => void socket.destroy() };
}

test("one address may hold only so many connections, and a closed one makes room", async (t) => {
  const { url, lines } = await start(t, { maxConnectionsPerAddress: 2 });
  const first = await silent(t, url);
  const second = await silent(t, url);
  const third = await silent(t, url);
  await until(third.closed);
  const fourth = await silent(t, url);
  await until(fourth.closed);
  assert.deepEqual([first.closed(), second.closed()], [false, false]);
  assert.equal(lines.filter((line) => line.fields.code === "API_TOO_MANY_CONNECTIONS").length, 1);
  first.end();
  await new Promise((r) => setTimeout(r, 50));
  const again = await silent(t, url);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(again.closed(), false);
});

test("connections from addresses in one IPv6 /64 count as one address's, and from two /64s or two IPv4 addresses as two", () => {
  const { log, lines } = recordingLog();
  const server = http.createServer();
  limitPerAddress(server, 2, log);
  /** A connection that has not been closed by the service, until its `destroy` is called. */
  const connect = (remoteAddress: string) => {
    const socket = Object.assign(new EventEmitter(), { remoteAddress, destroyed: false, destroy: () => void (socket.destroyed = true) });
    server.emit("connection", socket);
    return socket;
  };
  // A subscriber who connects from a new address in the /64 each time has the connections of one address.
  const inOne = ["2001:db8:1:2::1", "2001:db8:1:2:ffff::7", "2001:DB8:1:2::9", "2001:db8:1:2:0:0:0:a"].map(connect);
  assert.deepEqual(inOne.map((socket) => socket.destroyed), [false, false, true, true]);
  // The next /64, and each IPv4 address, have connections of their own.
  const others = ["2001:db8:1:3::1", "2001:db8:1:3::2", "203.0.113.1", "203.0.113.1", "203.0.113.2"].map(connect);
  assert.deepEqual(others.map((socket) => socket.destroyed), [false, false, false, false, false]);
  assert.equal(connect("203.0.113.1").destroyed, true);
  // The refusal is told once for the /64, by the name that the visitors have.
  assert.deepEqual(
    lines.filter((line) => line.fields.code === "API_TOO_MANY_CONNECTIONS").map((line) => line.fields.address),
    ["2001:db8:1:2::/64", "203.0.113.1"],
  );
  // A closed connection makes room in the /64, whichever address of it was closed.
  inOne[0]?.emit("close");
  assert.equal(connect("2001:db8:1:2::77").destroyed, false);
  assert.equal(connect("2001:db8:1:2::78").destroyed, true);
});

test("a connection that sends nothing is closed soon after its time limit", async (t) => {
  const { url } = await start(t, { headersTimeoutMs: 100 });
  const idle = await silent(t, url);
  await until(idle.closed);
});

test("a long address is cut short in the log", async (t) => {
  const { get, lines } = await start(t);
  await get(`/${"a".repeat(5_000)}`);
  const refused = lines.find((line) => line.fields.code === "API_NOT_FOUND");
  assert.equal(String(refused?.fields.path).length, 100);
});

/** Opens a live connection and collects what arrives. */
function listen(url: string): Promise<{ status: number; text: () => string; close: () => void }> {
  return new Promise((resolve, reject) => {
    const request = http.get(`${url}/api/live`, { headers: { Origin: ORIGIN } }, (response) => {
      let received = "";
      response.setEncoding("utf-8");
      response.on("data", (chunk: string) => (received += chunk));
      response.on("error", () => {});
      response.once(response.statusCode === 200 ? "data" : "end", () =>
        resolve({ status: response.statusCode ?? 0, text: () => received, close: () => request.destroy() }),
      );
    });
    request.on("error", reject);
  });
}

const until = async (done: () => boolean): Promise<void> => {
  for (let attempt = 0; attempt < 200 && !done(); attempt++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(done(), "the expected state did not come");
};

const changes = (text: string): number => text.split("event: change").length - 1;

test("a listening page hears at once, and again only when the data changes", async (t) => {
  const db = filled();
  const { api, url } = await start(t, {}, db);
  const listener = await listen(url);
  assert.equal(changes(listener.text()), 1);
  api.live.check();
  storeEvents(db, [swapped(4, "buy", { base: 1, quote: 3, reserves: [99, 213] })], 4, 100_000);
  api.live.check();
  api.live.check();
  await until(() => changes(listener.text()) === 2);
  // A new block without events is no change.
  storeEvents(db, [], 5, 100_000);
  api.live.check();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(changes(listener.text()), 2);
  listener.close();
});

test("only so many pages may listen, and a closed one makes room", async (t) => {
  const { api, url, get } = await start(t);
  const first = await listen(url);
  await listen(url);
  const full = await get<ApiError>("/api/live");
  assert.deepEqual([full.status, full.body.error.code], [503, "API_TOO_MANY_LISTENERS"]);
  first.close();
  await until(() => api.live.listeners === 1);
  assert.equal((await listen(url)).status, 200);
});

/** A server that makes pages, as the interface sees it when it stands in front. */
async function pagesServer(t: TestContext, answer: http.RequestListener) {
  const asked: Array<{ method?: string; url?: string; headers: http.IncomingHttpHeaders }> = [];
  const server = http.createServer((request, response) => {
    asked.push({ method: request.method, url: request.url, headers: request.headers });
    answer(request, response);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { asked, server, url: new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}`) };
}

test("in front of the pages, a page request is passed on whole and the data is still answered here", async (t) => {
  const pages = await pagesServer(t, (_, response) => {
    response.writeHead(203, { "Content-Type": "text/html", "Content-Security-Policy": "frame-ancestors 'none'", "Proxy-Authenticate": "Basic" });
    response.end("<p>a page</p>");
  });
  const { url, get } = await start(t, { pagesUrl: pages.url });
  const page = await fetch(`${url}/activity?tab=2`, { headers: { Accept: "text/html", "X-Real-IP": "203.0.113.9" } });
  assert.deepEqual([page.status, await page.text()], [203, "<p>a page</p>"]);
  // The pages' own headers, not the interface's, and nothing meant for one connection only.
  assert.equal(page.headers.get("content-security-policy"), "frame-ancestors 'none'");
  assert.equal(page.headers.get("proxy-authenticate"), null);
  const [asked] = pages.asked;
  assert.deepEqual([asked?.method, asked?.url, asked?.headers.accept], ["GET", "/activity?tab=2", "text/html"]);
  assert.equal(asked?.headers["x-real-ip"], "203.0.113.9");
  assert.equal((await fetch(`${url}/`, { method: "HEAD" })).status, 203);

  // Looked at by status first: a page's status here would mean the request was passed on.
  assert.equal((await fetch(`${url}/api/market`)).status, 200);
  assert.equal((await fetch(`${url}/api/secret`)).status, 404);
  assert.equal((await get<ApiError>("/api/secret")).body.error.code, "API_NOT_FOUND");
  assert.equal((await fetch(`${url}/api`)).status, 203);
  assert.equal(pages.asked.length, 3);
});

test("in front of the pages, only reading is passed on", async (t) => {
  const pages = await pagesServer(t, (_, response) => response.end("page"));
  const { url } = await start(t, { pagesUrl: pages.url });
  for (const method of ["POST", "PUT", "DELETE"]) {
    const refused = await fetch(`${url}/`, { method });
    assert.deepEqual([refused.status, refused.headers.get("allow")], [405, "GET, HEAD"]);
    assert.equal(((await refused.json()) as ApiError).error.code, "API_METHOD_NOT_ALLOWED");
  }
  assert.equal(pages.asked.length, 0);
});

/** A page request that carries a body, which no page request should. */
function getWithBody(url: string, headers: http.OutgoingHttpHeaders): Promise<number> {
  return new Promise((resolve, reject) => {
    const request = http.request(url, { method: "GET", agent: false, headers }, (response) => {
      response.resume();
      response.on("end", () => resolve(response.statusCode ?? 0));
    });
    request.on("error", reject);
    request.end("hello");
  });
}

test("a page request that carries a body does not spoil the connection to the pages for the next visitor", async (t) => {
  const pages = await pagesServer(t, (_, response) => response.end("page"));
  const { url } = await start(t, { pagesUrl: pages.url });
  const statuses = [await getWithBody(`${url}/`, { "Content-Length": "5" })];
  for (let visitor = 0; visitor < 3; visitor++) statuses.push((await fetch(`${url}/`)).status);
  assert.deepEqual(statuses, [200, 200, 200, 200]);
  // The pages' server is told nothing about a body that is not passed on.
  for (const asked of pages.asked) assert.deepEqual([asked.headers["content-length"], asked.headers.expect], [undefined, undefined]);
});

test("a page request that asks to be told to go on first does not pass that on, and the next visitor is served", async (t) => {
  const pages = await pagesServer(t, (_, response) => response.end("page"));
  const { url } = await start(t, { pagesUrl: pages.url });
  const asking = await new Promise<number>((resolve, reject) => {
    const request = http.request(`${url}/`, { method: "GET", agent: false, headers: { Expect: "100-continue" } }, (response) => {
      response.resume();
      response.on("end", () => resolve(response.statusCode ?? 0));
    });
    request.on("error", reject);
    request.end();
  });
  const statuses = [asking];
  for (let visitor = 0; visitor < 3; visitor++) statuses.push((await fetch(`${url}/`)).status);
  assert.deepEqual(statuses, [200, 200, 200, 200]);
  assert.equal(pages.asked.length, 4);
  for (const asked of pages.asked) assert.equal(asked.headers.expect, undefined);
});

test("pages that do not answer are a named failure, and the data is still served", async (t) => {
  const pages = await pagesServer(t, () => {});
  const down = new URL(pages.url.href);
  pages.server.close();
  const { get, lines } = await start(t, { pagesUrl: down });
  const answer = await get<ApiError>("/");
  assert.deepEqual([answer.status, answer.body.error.code], [502, "API_PAGES_UNREACHABLE"]);
  assert.ok(lines.some((l) => l.level === "error" && l.fields.code === "API_PAGES_UNREACHABLE" && l.fields.path === "/"));
  assert.equal((await get<MarketView>("/api/market")).status, 200);
});

test("a page that breaks off closes the connection, and a visitor who leaves frees the pages' server", async (t) => {
  let closed = 0;
  const pages = await pagesServer(t, (request, response) => {
    response.on("close", () => (closed += 1));
    response.writeHead(200, { "Content-Type": "text/plain" });
    response.write("first part");
    if (request.url === "/breaks") setTimeout(() => response.destroy(), 20);
  });
  const { url } = await start(t, { pagesUrl: pages.url });
  await assert.rejects((await fetch(`${url}/breaks`)).text());

  const leaving = new AbortController();
  const answer = await fetch(`${url}/stays-open`, { signal: leaving.signal });
  assert.equal(answer.status, 200);
  leaving.abort();
  await within(
    (async () => {
      while (closed < 2) await new Promise((resolve) => setTimeout(resolve, 10));
    })(),
  );
});

test("a page that breaks off after its headers is logged once with its address, and a visitor who leaves is not", async (t) => {
  const pages = await pagesServer(t, (request, response) => {
    response.writeHead(200, { "Content-Type": "text/plain" });
    response.write("first part");
    if (request.url?.startsWith("/breaks")) setTimeout(() => response.destroy(), 20);
  });
  const { url, lines } = await start(t, { pagesUrl: pages.url });
  const broke = () => lines.filter((l) => l.fields.code === "API_PAGES_BROKE");

  const leaving = new AbortController();
  const answer = await fetch(`${url}/stays-open`, { signal: leaving.signal });
  assert.equal(answer.status, 200);
  leaving.abort();
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(broke(), []);

  await assert.rejects((await fetch(`${url}/breaks/${"b".repeat(200)}`)).text());
  await until(() => broke().length > 0);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(broke().length, 1);
  const [line] = broke();
  assert.equal(line?.level, "error");
  assert.equal(String(line?.fields.path).length, 100);
  assert.ok(String(line?.fields.path).startsWith("/breaks"));
});

test("without pages behind it, the interface answers nothing else", async (t) => {
  const { get } = await start(t);
  assert.equal((await get<ApiError>("/")).body.error.code, "API_NOT_FOUND");
});

test("a visitor who asks too often is refused for a while, and this is logged once", async (t) => {
  let now = NOW;
  const { get, lines } = await start(t, { maxRequestsPerMinute: 3, now: () => now });
  const statuses: number[] = [];
  for (let i = 0; i < 6; i++) statuses.push((await get<unknown>("/api/health")).status);
  assert.deepEqual(statuses, [200, 200, 200, 429, 429, 429]);
  const refused = await get<ApiError>("/api/market");
  assert.deepEqual([refused.body.error.code, refused.headers.get("retry-after")], [API_TOO_MANY_REQUESTS, "20"]);
  assert.equal(lines.filter((l) => l.fields.code === "API_TOO_MANY_REQUESTS").length, 1);
  now += 20_000;
  assert.equal((await get<unknown>("/api/health")).status, 200);
});

test("a refusal for asking too often names its wait in a header that a page on the project's web address may read", async (t) => {
  const { get } = await start(t, { maxRequestsPerMinute: 1 });
  const asked = { headers: { Origin: ORIGIN } };
  assert.equal((await get<unknown>("/api/health", asked)).status, 200);
  const refused = await get<ApiError>("/api/health", asked);
  assert.deepEqual([refused.status, refused.body.error.code], [429, API_TOO_MANY_REQUESTS]);
  assert.deepEqual(
    [refused.headers.get("retry-after"), refused.headers.get("access-control-expose-headers"), refused.headers.get("access-control-allow-origin")],
    ["60", "Retry-After", ORIGIN],
  );
  // An answer that is not a refusal has no reason to name it.
  const allowed = await start(t);
  assert.equal((await allowed.get<unknown>("/api/health", asked)).headers.get("access-control-expose-headers"), null);
});

test("a browser moving to a page, when refused for asking too often, is shown a page of its own that says how long to wait", async (t) => {
  const pages = await pagesServer(t, (_, response) => response.end("page"));
  const { url, lines } = await start(t, { pagesUrl: pages.url, maxRequestsPerMinute: 1 });
  const navigations: Array<Record<string, string>> = [{ Accept: "text/html,application/xhtml+xml,*/*;q=0.8" }, { "Sec-Fetch-Dest": "document", Accept: "*/*" }];
  assert.equal((await fetch(`${url}/activity`, { headers: navigations[0] })).status, 200);
  for (const headers of navigations) {
    const refused = await fetch(`${url}/activity`, { headers: { ...headers, Origin: ORIGIN } });
    const html = await refused.text();
    assert.deepEqual(
      [refused.status, refused.headers.get("content-type"), refused.headers.get("retry-after"), refused.headers.get("cache-control")],
      [429, "text/html; charset=utf-8", "60", "no-store"],
    );
    assert.equal(refused.headers.get("access-control-expose-headers"), "Retry-After");
    assert.match(html, /Too many requests\. Wait 60 seconds, then reload\./);
    // A page of its own: nothing to run and nothing to load.
    assert.doesNotMatch(html, /<script|<link|<img|<iframe|<form|\bon[a-z]+=|\bsrc=|\bhref=|url\(|@import/i);
    // Its one style is the only thing its policy lets in, so the policy must name that very style.
    const style = /<style>(.*)<\/style>/.exec(html)?.[1] ?? "";
    const hash = createHash("sha256").update(style).digest("base64");
    const policy = refused.headers.get("content-security-policy") ?? "";
    assert.ok(policy.startsWith("default-src 'none'; style-src 'sha256-" + hash + "'"), policy);
    assert.doesNotMatch(policy, /script-src|unsafe/);
    // It looks as the pages do: dark, and light where the browser asks for light, in the colours of their own style file.
    const [dark, light] = [...PAGES_STYLE.matchAll(/--page: (#[0-9a-f]{6});[\s\S]*?--ink: (#[0-9a-f]{6});/g)].map((m) => ({ page: m[1], ink: m[2] }));
    assert.ok(dark !== undefined && light !== undefined && dark.page !== light.page, "both themes are read from app/globals.css");
    assert.ok(style.includes(`html{color-scheme:dark;background:${dark.page};color:${dark.ink}}`), style);
    assert.ok(style.includes(`@media (prefers-color-scheme:light){html{color-scheme:light;background:${light.page};color:${light.ink}}}`), style);
  }
  // It was refused here: the pages never saw it.
  assert.equal(pages.asked.length, 1);
  assert.equal(lines.filter((l) => l.fields.code === API_TOO_MANY_REQUESTS).length, 1);
});

test("a refused visitor is told to wait until its allowance gives one more request, and never less than the pages' least wait", async (t) => {
  let now = NOW;
  const pages = await pagesServer(t, (_, response) => response.end("page"));
  const { url } = await start(t, { pagesUrl: pages.url, maxRequestsPerMinute: 10, now: () => now });
  for (let i = 0; i < 10; i++) assert.equal((await fetch(`${url}/api/health`)).status, 200);
  const waits = async (): Promise<[string | null, string | null]> => {
    const data = await fetch(`${url}/api/health`);
    const page = await fetch(`${url}/activity`, { headers: { "Sec-Fetch-Dest": "document" } });
    assert.deepEqual([data.status, page.status], [429, 429]);
    return [data.headers.get("retry-after"), /Wait (\d+) seconds?,/.exec(await page.text())?.[1] ?? null];
  };
  // Ten a minute is one every six seconds, and none is left; the header and the page say the same.
  assert.deepEqual(await waits(), ["6", "6"]);
  // Half of one is back: three seconds would do, but the pages never wait less than their least.
  now += 3_000;
  assert.equal(TOO_MANY_LEAST_WAIT_MS / 1000, 5);
  assert.deepEqual(await waits(), ["5", "5"]);
  // A slower allowance is a longer wait, and the wait shortens as the allowance returns.
  const slow = await start(t, { maxRequestsPerMinute: 2, now: () => now });
  for (let i = 0; i < 2; i++) assert.equal((await slow.get<unknown>("/api/health")).status, 200);
  assert.equal((await slow.get<ApiError>("/api/health")).headers.get("retry-after"), "30");
  now += 15_000;
  assert.equal((await slow.get<ApiError>("/api/health")).headers.get("retry-after"), "15");
});

test("the colours of the refusal page are read from the pages' own style file, and a file without them stops the start", () => {
  assert.deepEqual(pagesThemes(PAGES_STYLE), { dark: { page: "#0b0b0b", ink: "#efefef" }, light: { page: "#f9f9f9", ink: "#191919" } });
  const themes = ":root { --page: #111111; --ink: #eeeeee; } @media (prefers-color-scheme: light) { :root { --page: #fafafa; --ink: #101010; } }";
  assert.deepEqual(pagesThemes(themes), { dark: { page: "#111111", ink: "#eeeeee" }, light: { page: "#fafafa", ink: "#101010" } });
  for (const css of ["", ":root { --page: #111111; }", ":root { --page: #111111; --ink: #eeeeee; }", ":root { --page: red; --ink: blue; }"]) {
    assert.throws(() => pagesThemes(css), /the colour --(page|ink) is not in the pages' style file/, css);
  }
});

test("every other refusal for asking too often keeps the data service's error", async (t) => {
  const { get } = await start(t, { maxRequestsPerMinute: 1 });
  assert.equal((await get<unknown>("/api/health")).status, 200);
  const others: Array<Record<string, string>> = [
    {},
    { Accept: "application/json" },
    { Accept: "*/*", "Sec-Fetch-Dest": "empty" },
    { Accept: "text/css,*/*;q=0.1", "Sec-Fetch-Dest": "style" },
    { Accept: "*/*", "Sec-Fetch-Dest": "script" },
  ];
  for (const headers of others) {
    const refused = await get<ApiError>("/api/market", { headers });
    assert.deepEqual([refused.status, refused.body.error.code, refused.headers.get("retry-after")], [429, API_TOO_MANY_REQUESTS, "60"], JSON.stringify(headers));
    assert.match(refused.headers.get("content-type") ?? "", /^application\/json/);
  }
});

/** A GET whose address is sent as it stands, where `fetch` would first tidy it. */
function getRaw(url: string, path: string): Promise<{ status: number; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const { hostname, port } = new URL(url);
    http
      .get({ hostname, port, path, agent: false }, (response) => {
        response.resume();
        response.on("end", () => resolve({ status: response.statusCode ?? 0, headers: response.headers }));
      })
      .on("error", reject);
  });
}

test("the pages' own files have an allowance of their own, and do not use up the visitor's other requests", async (t) => {
  const pages = await pagesServer(t, (_, response) => response.end("file"));
  const { url, lines } = await start(t, { pagesUrl: pages.url, maxRequestsPerMinute: 2 });
  const files = ["/_next/static/chunks/app.js", "/_next/static/css/app.css", "/_next/static/media/font.woff2", "/icon.svg?7f3a"];
  const statusOf = async (path: string) => (await fetch(url + path)).status;

  // A page needs far more files than the visitor's requests allow, and every one of them is answered.
  const answered: number[] = [];
  for (let i = 0; i < 8; i++) answered.push(await statusOf(files[i % files.length] ?? ""));
  assert.deepEqual(answered, Array(8).fill(200));
  // The questions are still there to ask: two, then the usual refusal.
  assert.deepEqual([await statusOf("/api/health"), await statusOf("/activity"), await statusOf("/api/health")], [200, 200, 429]);
  // Used up, the questions leave the files as they were; the files, used up, leave the questions.
  assert.equal(await statusOf(files[0] ?? ""), 429);
  const budgets = lines.filter((l) => l.fields.code === API_TOO_MANY_REQUESTS).map((l) => [l.fields.budget, l.fields.allowedPerMinute]);
  assert.deepEqual(budgets, [["requests", 2], ["files", 8]]);
});

test("the fetches of a page's data that Next makes as links come into view have the files' allowance, not the questions'", async (t) => {
  const pages = await pagesServer(t, (_, response) => response.end("data of a page"));
  const { url, lines } = await start(t, { pagesUrl: pages.url, maxRequestsPerMinute: 2 });
  // Next names them in a header and in the query; either is enough, and a page view makes three or more of them.
  const fetches: Array<[string, Record<string, string>]> = [
    ["/activity?_rsc=1kx9a", { RSC: "1", "Next-Router-Prefetch": "1" }],
    ["/how-it-is-built?_rsc=1kx9a", {}],
    ["/?x=1", { RSC: "1" }],
  ];
  const statuses: number[] = [];
  for (let i = 0; i < 8; i++) {
    const [path, headers] = fetches[i % fetches.length] ?? ["/", {}];
    statuses.push((await fetch(url + path, { headers })).status);
  }
  assert.deepEqual(statuses, Array(8).fill(200));
  // The questions are still there to ask: two, then the usual refusal.
  const asked = [await fetch(`${url}/api/health`), await fetch(`${url}/api/health`), await fetch(`${url}/api/health`)];
  assert.deepEqual(asked.map((answer) => answer.status), [200, 200, 429]);
  // The files' allowance used up, a fetch is refused as a refused file is: kept by no cache, with the wait.
  const refused = await fetch(`${url}/activity?_rsc=1kx9a`, { headers: { RSC: "1", Origin: ORIGIN } });
  assert.deepEqual(
    [refused.status, refused.headers.get("cache-control"), refused.headers.get("retry-after"), refused.headers.get("access-control-expose-headers")],
    [429, "no-store", "8", "Retry-After"],
  );
  const budgets = lines.filter((l) => l.fields.code === API_TOO_MANY_REQUESTS).map((l) => [l.fields.budget, l.fields.allowedPerMinute]);
  assert.deepEqual(budgets, [["requests", 2], ["files", 8]]);
});

test("a question to the data service is a question, whatever header or query it carries", async (t) => {
  const pages = await pagesServer(t, (_, response) => response.end("page"));
  const { url } = await start(t, { pagesUrl: pages.url, maxRequestsPerMinute: 2 });
  const answered: number[] = [];
  for (const [path, headers] of [["/api/market?_rsc=1", {}], ["/api/market", { RSC: "1" }], ["/api/market?_rsc=2", { RSC: "1" }], ["/api/health", {}]] as const) {
    answered.push((await fetch(url + path, { headers })).status);
  }
  assert.deepEqual(answered, [200, 200, 429, 429]);
});

test("a file that is refused is not kept by any cache, and says how long to wait", async (t) => {
  const pages = await pagesServer(t, (_, response) => {
    response.writeHead(200, { "Cache-Control": "public, max-age=31536000, immutable" });
    response.end("file");
  });
  const { url } = await start(t, { pagesUrl: pages.url, maxRequestsPerMinute: 1 });
  const chunk = `${url}/_next/static/chunks/app.js`;
  for (let i = 0; i < 4; i++) {
    const answer = await fetch(chunk, { headers: { Accept: "*/*", "Sec-Fetch-Dest": "script", Origin: ORIGIN } });
    assert.equal(answer.status, 200);
    assert.equal(answer.headers.get("cache-control"), "public, max-age=31536000, immutable");
    await answer.arrayBuffer();
  }
  const refused = await fetch(chunk, { headers: { Accept: "*/*", "Sec-Fetch-Dest": "script", Origin: ORIGIN } });
  assert.deepEqual(
    [refused.status, refused.headers.get("cache-control"), refused.headers.get("retry-after"), refused.headers.get("access-control-expose-headers")],
    [429, "no-store", "15", "Retry-After"],
  );
  assert.equal(((await refused.json()) as ApiError).error.code, API_TOO_MANY_REQUESTS);
});

test("a path that only looks like one of the pages' files uses the visitor's requests", async (t) => {
  const pages = await pagesServer(t, (_, response) => response.end("page"));
  const { url } = await start(t, { pagesUrl: pages.url, maxRequestsPerMinute: 1 });
  // The data is asked for by a path that is tidied to /api/health, and the other paths are not files.
  assert.equal((await getRaw(url, "/_next/static/../api/health")).status, 200);
  for (const path of ["/_next/static/%2e%2e/api/health", "/_next/staticx/a.js", "/_next/data/app.json", "/icon.svgx", "/_next/image?url=%2Fa.png&w=64&q=75"]) {
    assert.equal((await getRaw(url, path)).status, 429, path);
  }
});

test("without pages behind it, nothing is a file of theirs", async (t) => {
  const { get } = await start(t, { maxRequestsPerMinute: 1 });
  assert.equal((await get<ApiError>("/_next/static/chunks/app.js")).status, 404);
  assert.equal((await get<ApiError>("/_next/static/chunks/app.js")).status, 429);
});

test("requests for pages count as well", async (t) => {
  const pages = await pagesServer(t, (_, response) => response.end("page"));
  const { url } = await start(t, { pagesUrl: pages.url, maxRequestsPerMinute: 2 });
  const statuses: number[] = [];
  for (let i = 0; i < 3; i++) statuses.push((await fetch(`${url}/`)).status);
  assert.deepEqual([statuses, pages.asked.length], [[200, 200, 429], 2]);
});

test("behind a host's proxy each visitor is told apart by the header the proxy sets, and only then", async (t) => {
  const from = (address: string): RequestInit => ({ headers: { "X-Real-IP": address } });
  const behind = await start(t, { maxRequestsPerMinute: 1, clientAddressHeader: "x-real-ip", trustedProxies: ["loopback"] });
  assert.equal((await behind.get<unknown>("/api/health", from("203.0.113.1"))).status, 200);
  assert.equal((await behind.get<unknown>("/api/health", from("203.0.113.1"))).status, 429);
  assert.equal((await behind.get<unknown>("/api/health", from("203.0.113.2"))).status, 200);
  assert.ok(behind.lines.some((l) => l.fields.code === "API_TOO_MANY_REQUESTS" && l.fields.visitor === "203.0.113.1"));

  // Without a proxy named, a header anyone can send changes nothing.
  const direct = await start(t, { maxRequestsPerMinute: 1 });
  assert.equal((await direct.get<unknown>("/api/health", from("203.0.113.1"))).status, 200);
  assert.equal((await direct.get<unknown>("/api/health", from("203.0.113.2"))).status, 429);
});

test("behind a host's proxy a header that holds no address gives no new allowance, and the log says so once", async (t) => {
  const behind = await start(t, { maxRequestsPerMinute: 1, clientAddressHeader: "x-real-ip", trustedProxies: ["127.0.0.1"] });
  const asked = async (headers: Record<string, string>) => (await behind.get<unknown>("/api/health", { headers })).status;
  // Whatever the visitor writes in the header is no new visitor; with no header the connection's address stands.
  assert.deepEqual(
    [await asked({ "X-Real-IP": "forged-1" }), await asked({ "X-Real-IP": "forged-2" }), await asked({ "X-Real-IP": "forged-3" })],
    [200, 429, 429],
  );
  assert.equal(await asked({}), 429);
  assert.equal(await asked({ "X-Real-IP": "203.0.113.5" }), 200);
  const told = (code: string) => behind.lines.filter((l) => l.fields.code === code);
  assert.deepEqual([told("API_CLIENT_ADDRESS_INVALID").length, told("API_CLIENT_ADDRESS_MISSING").length], [1, 1]);
  assert.deepEqual([told("API_CLIENT_ADDRESS_INVALID")[0]?.level, told("API_CLIENT_ADDRESS_INVALID")[0]?.fields.header], ["warn", "x-real-ip"]);
  assert.ok(!JSON.stringify(behind.lines).includes("forged-"));
});

test("a header from a connection that is not a listed proxy gives no new allowance, whatever addresses it holds, and the log says so once", async (t) => {
  const { get, lines } = await start(t, { maxRequestsPerMinute: 3, clientAddressHeader: "x-real-ip", trustedProxies: ["10.9.8.7"] });
  const statuses: number[] = [];
  for (let i = 1; i <= 8; i++) statuses.push((await get<unknown>("/api/health", { headers: { "X-Real-IP": `203.0.113.${i}` } })).status);
  assert.deepEqual(statuses, [200, 200, 200, 429, 429, 429, 429, 429]);
  const told = lines.filter((l) => l.fields.code === "API_CLIENT_ADDRESS_UNTRUSTED");
  assert.equal(told.length, 1);
  assert.deepEqual([told[0]?.level, told[0]?.fields.header, told[0]?.fields.connection], ["warn", "x-real-ip", "127.0.0.1"]);
  assert.ok(!JSON.stringify(lines).includes("203.0.113."));
  // The visitor that was refused is the connection's, not any address the header named.
  assert.ok(lines.some((l) => l.fields.code === API_TOO_MANY_REQUESTS && l.fields.visitor === "127.0.0.1"));
  // A listed proxy needs no such word, and with no proxy listed at all the header is ignored too.
  const listed = await start(t, { maxRequestsPerMinute: 1, clientAddressHeader: "x-real-ip", trustedProxies: ["127.0.0.1"] });
  assert.equal((await listed.get<unknown>("/api/health", { headers: { "X-Real-IP": "203.0.113.1" } })).status, 200);
  assert.equal((await listed.get<unknown>("/api/health", { headers: { "X-Real-IP": "203.0.113.2" } })).status, 200);
  assert.equal(listed.lines.filter((l) => l.fields.code === "API_CLIENT_ADDRESS_UNTRUSTED").length, 0);
  const none = await start(t, { maxRequestsPerMinute: 1, clientAddressHeader: "x-real-ip" });
  assert.equal((await none.get<unknown>("/api/health", { headers: { "X-Real-IP": "203.0.113.1" } })).status, 200);
  assert.equal((await none.get<unknown>("/api/health", { headers: { "X-Real-IP": "203.0.113.2" } })).status, 429);
});

test("a problem with the proxy's header is told once an hour, with the count of those left unsaid, so a returning one is not lost", async (t) => {
  let now = NOW;
  const { get, lines } = await start(t, { clientAddressHeader: "x-real-ip", trustedProxies: ["127.0.0.1"], now: () => now });
  const told = () => lines.filter((l) => l.fields.code === "API_CLIENT_ADDRESS_INVALID").map((l) => [l.level, l.fields.unsaid]);
  const ask = async (value: string) => (await get<unknown>("/api/health", { headers: { "X-Real-IP": value } })).status;
  for (let i = 0; i < 4; i++) await ask("forged");
  assert.deepEqual(told(), [["warn", 0]]);
  // Another kind of problem has its own time, and a good request is no problem.
  await ask("203.0.113.5");
  await get<unknown>("/api/health");
  assert.deepEqual(told(), [["warn", 0]]);
  assert.equal(lines.filter((l) => l.fields.code === "API_CLIENT_ADDRESS_MISSING").length, 1);
  now += 3_599_000;
  await ask("forged");
  assert.equal(told().length, 1);
  now += 1_000;
  await ask("forged");
  assert.deepEqual(told(), [["warn", 0], ["warn", 4]]);
  // A clock set back does not hold the line back for ever.
  now -= 2 * 3_600_000;
  await ask("forged");
  assert.deepEqual(told(), [["warn", 0], ["warn", 4], ["warn", 0]]);
});

test("one visitor cannot take every live connection", async (t) => {
  const { url, get } = await start(t, { maxListeners: 5, maxListenersPerVisitor: 2 });
  await listen(url);
  await listen(url);
  const full = await get<ApiError>("/api/live");
  assert.deepEqual([full.status, full.body.error.code], [503, "API_TOO_MANY_LISTENERS"]);
});
