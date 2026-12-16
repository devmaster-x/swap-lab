/**
 * The read-only interface the pages use. It answers only GET requests, from the stored data.
 *
 * It can also stand in front of the pages' server and pass every other request on to it, so that one web address
 * serves both.
 *
 * A new answer is one entry in ROUTES.
 */

import http from "node:http";
import { API_NO_DATA, API_TOO_MANY_REQUESTS, TOO_MANY_LEAST_WAIT_MS } from "../../consts/api.ts";
import { addressMatcher, visitorKey } from "../../utils/address.ts";
import type { Db } from "../../utils/db.ts";
import { safeError } from "../../utils/errors.ts";
import type { Logger } from "../../utils/logger.ts";
import { readerHealth, type HealthLimits } from "../health/reader-health.ts";
import { tradingState } from "../market/market.ts";
import { newestEvents, readStatus, recentAlerts } from "../storage/repository.ts";
import { busyPage, isNavigation } from "./busy-page.ts";
import { ApiRefusal } from "./errors.ts";
import { createLiveFeed, type LiveFeed } from "./live.ts";
import { ASSET_BUDGET_TIMES, forwardToPages, isPageAsset, isPageDataFetch, PAGE_METHODS } from "./pages.ts";
import { beforeParam, limitParam, rangeParam, traderParam } from "./params.ts";
import type { ApiError, HealthView } from "./types.ts";
import { createRequestLimit, visitorOf, type HeaderProblem, type ProxyTrust } from "./visitors.ts";
import { activityView, isWatched, marketView, tradesView, type ViewContext } from "./views.ts";

export interface ApiOptions {
  /** The stored data, or null while the reader has not made it yet. */
  database(): Db | null;
  chainId: number;
  log: Logger;
  now(): number;
  /** The web addresses whose pages may read the answers. */
  allowedOrigins: readonly string[];
  limits: HealthLimits;
  maxListeners: number;
  /** 0 = no limit. */
  maxConnectionsPerAddress: number;
  /** The most live connections one visitor may keep open; 0 = no limit. */
  maxListenersPerVisitor: number;
  /** The most requests one visitor may make at once, given again over each minute; 0 = no limit. */
  maxRequestsPerMinute: number;
  /** The header in which a host's proxy gives the visitor's address; null = the connection's own address. */
  clientAddressHeader: string | null;
  /** The proxies whose word in that header is taken: addresses, ranges, or names such as `loopback`. None = the header is ignored. */
  trustedProxies: readonly string[];
  /** Where the pages are made. When set, every request outside the interface is passed on to it. */
  pagesUrl?: URL | null;
  livePollMs: number;
  heartbeatMs: number;
  /** How long a connection may take to send a request's headers. Tests shorten it. */
  headersTimeoutMs?: number;
}

export interface Api {
  server: http.Server;
  live: LiveFeed;
  close(): Promise<void>;
}

interface Answer {
  status: number;
  body: unknown;
}

type Route = (context: ViewContext, query: URLSearchParams) => Answer;

const ok = (body: unknown): Answer => ({ status: 200, body });

const ROUTES: Record<string, Route> = {
  "/api/market": (context, query) => ok(marketView(context, rangeParam(query))),
  "/api/trades": (context, query) => ok(tradesView(context, limitParam(query, 20), traderParam(query))),
  "/api/activity": (context, query) => ok(activityView(context, limitParam(query, 50), beforeParam(query))),
  // The status code alone tells a monitor whether the data is current.
  "/api/health": (context) => {
    const body: HealthView = { health: readerHealth(readStatus(context.db), context.nowMs, context.limits) };
    return { status: body.health.state === "ok" ? 200 : 503, body };
  },
};

const LIVE_PATH = "/api/live";
/** Everything under this path is answered here; the rest belongs to the pages. */
const INTERFACE = "/api/";
const HEADERS_TIMEOUT_MS = 5_000;
/** The longest a client may take to send one whole request. */
const CLIENT_REQUEST_TIMEOUT_MS = 10_000;
/** The longest an overdue connection stays open past its time limit. */
const CHECK_CONNECTIONS_MS = 1_000;
/**
 * What a visitor who asked too often is told to wait, in whole seconds: until its allowance gives one more request,
 * but never less than the pages themselves wait at least, so that what the page waits is what it was told.
 */
function retryAfterSec(untilAllowedSec: number): number {
  return Math.max(TOO_MANY_LEAST_WAIT_MS / 1_000, untilAllowedSec);
}
/** How much of a requested path goes into the log. */
const LOGGED_PATH = 100;
/** How long a problem with the proxy's header is not told again. */
const TELL_AGAIN_MS = 3_600_000;
/** What is logged when a host's proxy header does not name the visitor. */
const UNUSABLE_HEADER: Record<HeaderProblem, { code: string; message: string }> = {
  "not-from-a-proxy": {
    code: "API_CLIENT_ADDRESS_UNTRUSTED",
    message:
      "a request carried the proxy's header on a connection from an address that is not in TRUSTED_PROXIES; " +
      "the header is ignored and the connection's address is used",
  },
  missing: {
    code: "API_CLIENT_ADDRESS_MISSING",
    message: "a request had no usable address in the proxy's header; its connection's address is used",
  },
  "not-an-address": {
    code: "API_CLIENT_ADDRESS_INVALID",
    message: "a request had no usable address in the proxy's header; its connection's address is used",
  },
};

/** The address a request asks for, or null when it cannot be read. */
function addressOf(request: http.IncomingMessage): URL | null {
  const target = request.url ?? "";
  return target.startsWith("/") && URL.canParse(`http://local${target}`) ? new URL(`http://local${target}`) : null;
}

/**
 * Keeps one address from taking every connection there is. An IPv6 address counts as the /64 it is in, as a visitor
 * does (`visitorKey`), so that a subscriber cannot have the limit again at each address of its own network.
 */
export function limitPerAddress(server: http.Server, most: number, log: Logger): void {
  if (most === 0) return;
  const open = new Map<string, number>();
  const told = new Set<string>();
  server.on("connection", (socket) => {
    const address = visitorKey(socket.remoteAddress ?? "");
    const count = open.get(address) ?? 0;
    if (count >= most) {
      // Said once for each address until it closes one, so a flood cannot fill the log.
      if (!told.has(address)) {
        log.warn("connections refused", { code: "API_TOO_MANY_CONNECTIONS", address, allowed: most });
      }
      told.add(address);
      socket.destroy();
      return;
    }
    open.set(address, count + 1);
    socket.once("close", () => {
      const left = (open.get(address) ?? 1) - 1;
      if (left === 0) open.delete(address);
      else open.set(address, left);
      told.delete(address);
    });
  });
}

export function createApi(options: ApiOptions): Api {
  const { log } = options;
  const pages = options.pagesUrl ?? null;

  function database(): Db {
    const db = options.database();
    if (db === null) throw new ApiRefusal(503, API_NO_DATA, "no data has been read yet");
    return db;
  }

  /** Changes when the newest event or alert, the pause switch, the limit, the reader's state or the watch does. */
  function version(): string {
    const db = options.database();
    if (db === null) return "none";
    const newest = newestEvents(db, 1)[0];
    const { state } = readerHealth(readStatus(db), options.now(), options.limits);
    const { paused, maxTradeBps } = tradingState(db);
    const alert = recentAlerts(db, 1)[0];
    const watched = isWatched(db, options.now(), options.limits);
    return [newest?.blockHash, newest?.logIndex, state, paused, maxTradeBps, alert?.openedMs, alert?.closedMs, watched]
      .join(":");
  }

  const live = createLiveFeed({
    version,
    pollMs: options.livePollMs,
    heartbeatMs: options.heartbeatMs,
    maxListeners: options.maxListeners,
    maxPerVisitor: options.maxListenersPerVisitor,
    onError: (err) => log.error("live check failed", { code: "API_LIVE_FAILED", error: safeError(err) }),
  });

  function headers(origin: string | undefined): Record<string, string> {
    const common: Record<string, string> = {
      "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
      "X-Content-Type-Options": "nosniff",
      Vary: "Origin",
    };
    if (origin !== undefined && options.allowedOrigins.includes(origin)) common["Access-Control-Allow-Origin"] = origin;
    return common;
  }

  function send(response: http.ServerResponse, answer: Answer, extra: Record<string, string>): void {
    response.writeHead(answer.status, { ...extra, "Content-Type": "application/json; charset=utf-8" });
    response.end(JSON.stringify(answer.body));
  }

  /** A browser moving to a page is shown a page that says how long to wait; anything else gets the usual error. */
  function tooManyRequests(
    request: http.IncomingMessage,
    response: http.ServerResponse,
    base: Record<string, string>,
    waitSec: number,
  ): void {
    // A page on another web address can read the wait only if it is named.
    const refused = { ...base, "Retry-After": String(waitSec), "Access-Control-Expose-Headers": "Retry-After" };
    if (isNavigation(request.headers)) {
      const page = busyPage(waitSec);
      response.writeHead(429, { ...refused, ...page.headers });
      response.end(page.html);
      return;
    }
    const body: ApiError = { error: { code: API_TOO_MANY_REQUESTS, message: "too many requests; ask again shortly" } };
    send(response, { status: 429, body }, refused);
  }

  const requests = createRequestLimit(options.maxRequestsPerMinute, options.now);
  /** The pages' own files have an allowance of their own: one page needs dozens of them, and they must not use up the visitor's questions. */
  const filesPerMinute = options.maxRequestsPerMinute * ASSET_BUDGET_TIMES;
  const files = createRequestLimit(filesPerMinute, options.now);
  const toldAboutHeader = new Map<HeaderProblem, { atMs: number; unsaid: number }>();
  /**
   * Said once an hour for each kind of problem, so that visitors who send a forged header cannot fill the log, and
   * a problem that comes back later, or never went, is not lost: the line says how many requests it left unsaid.
   */
  function headerUnusable(problem: HeaderProblem, connection: string): void {
    const nowMs = options.now();
    const told = toldAboutHeader.get(problem);
    if (told !== undefined && nowMs >= told.atMs && nowMs - told.atMs < TELL_AGAIN_MS) {
      told.unsaid += 1;
      return;
    }
    toldAboutHeader.set(problem, { atMs: nowMs, unsaid: 0 });
    const { code, message } = UNUSABLE_HEADER[problem];
    log.warn(message, { code, header: options.clientAddressHeader, connection, unsaid: told?.unsaid ?? 0 });
  }
  const trust: ProxyTrust | null =
    options.clientAddressHeader === null
      ? null
      : { header: options.clientAddressHeader, isProxy: addressMatcher(options.trustedProxies) };

  function handle(request: http.IncomingMessage, response: http.ServerResponse): void {
    const base = headers(request.headers.origin);
    const visitor = visitorOf(request, trust, headerUnusable);
    const url = addressOf(request);
    const forFile = pages !== null && url !== null && (isPageAsset(url.pathname) || isPageDataFetch(request.headers, url, INTERFACE));
    const asked = (forFile ? files : requests).ask(visitor);
    if (!asked.allowed) {
      // Said once for each visitor until it is allowed again, so a flood cannot fill the log.
      if (asked.first) {
        log.warn("requests refused", {
          code: API_TOO_MANY_REQUESTS,
          visitor,
          budget: forFile ? "files" : "requests",
          allowedPerMinute: forFile ? filesPerMinute : options.maxRequestsPerMinute,
        });
      }
      tooManyRequests(request, response, base, retryAfterSec(asked.waitSec));
      return;
    }
    let path = "";
    try {
      if (url === null) throw new ApiRefusal(400, "API_BAD_REQUEST", "the address cannot be read");
      path = url.pathname;
      if (pages !== null && !path.startsWith(INTERFACE)) {
        if (!PAGE_METHODS.includes(request.method ?? "")) {
          base.Allow = PAGE_METHODS.join(", ");
          throw new ApiRefusal(405, "API_METHOD_NOT_ALLOWED", "only GET and HEAD are answered");
        }
        const shown = path.slice(0, LOGGED_PATH);
        const unreachable = (err: Error): void => {
          log.error("the pages did not answer", { code: "API_PAGES_UNREACHABLE", path: shown, error: safeError(err) });
          const body: ApiError = { error: { code: "API_PAGES_UNREACHABLE", message: "the pages cannot be shown now" } };
          send(response, { status: 502, body }, base);
        };
        const broke = (err: Error): void => {
          log.error("the pages' answer broke off", { code: "API_PAGES_BROKE", path: shown, error: safeError(err) });
        };
        forwardToPages(pages, request, response, unreachable, broke);
        return;
      }
      const route = Object.hasOwn(ROUTES, path) ? ROUTES[path] : undefined;
      if (route === undefined && path !== LIVE_PATH) throw new ApiRefusal(404, "API_NOT_FOUND", "there is nothing here");
      if (request.method !== "GET") {
        base.Allow = "GET";
        throw new ApiRefusal(405, "API_METHOD_NOT_ALLOWED", "only GET is answered");
      }
      if (route === undefined) {
        if (!live.add(response, base, visitor)) {
          throw new ApiRefusal(503, "API_TOO_MANY_LISTENERS", "no more live connections fit; ask again later");
        }
        return;
      }
      const context = { db: database(), chainId: options.chainId, nowMs: options.now(), limits: options.limits };
      const answer = route(context, url.searchParams);
      send(response, answer, base);
      log.debug("answered", { path, status: answer.status });
    } catch (err) {
      if (err instanceof ApiRefusal) {
        const body: ApiError = { error: { code: err.code, message: err.message } };
        send(response, { status: err.status, body }, base);
        log.warn("request refused", { code: err.code, path: path.slice(0, LOGGED_PATH), status: err.status });
        return;
      }
      // The caller learns only that it failed; the cause goes to the log.
      log.error("request failed", { code: "API_FAILED", path: path.slice(0, LOGGED_PATH), error: safeError(err) });
      if (response.headersSent) {
        response.destroy();
        return;
      }
      const body: ApiError = { error: { code: "API_FAILED", message: "the request could not be answered" } };
      send(response, { status: 500, body }, base);
    }
  }

  const headersTimeout = options.headersTimeoutMs ?? HEADERS_TIMEOUT_MS;
  const server = http.createServer(
    {
      headersTimeout,
      requestTimeout: Math.max(headersTimeout, CLIENT_REQUEST_TIMEOUT_MS),
      // Without this the limits above are looked at only twice a minute.
      connectionsCheckingInterval: Math.min(headersTimeout, CHECK_CONNECTIONS_MS),
    },
    handle,
  );
  server.maxConnections = options.maxListeners + 200;
  limitPerAddress(server, options.maxConnectionsPerAddress, log);

  return {
    server,
    live,
    close: () =>
      new Promise((resolve) => {
        live.close();
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
