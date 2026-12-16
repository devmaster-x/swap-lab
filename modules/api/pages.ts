/**
 * Passes a request on to the server that makes the pages, so that the pages and the data share one web
 * address. Only the data service is then reached from outside.
 */

import http from "node:http";

/** Meant for one connection between two servers, and not passed on. */
const HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);
/**
 * Say that a body follows, which is not passed on: with a length and no body, the pages' server would take the
 * next request on the same connection for the rest of this one.
 */
const REQUEST_BODY_HEADERS = new Set(["content-length", "expect"]);
/** The longest the pages' server may take to begin its answer. */
const ANSWER_WITHIN_MS = 30_000;

/** A page needs dozens of its own files at once: scripts, styles, fonts and the icon. The pages use no resized images. */
const FILE_PATHS = { startingWith: "/_next/static/", exactly: ["/icon.svg"] };
/** What Next adds to the fetch of a page's data, which it makes as links come into view: this header, and `_rsc` in the query. */
const PAGE_DATA_FETCH = { header: "rsc", query: "_rsc" };
/** The pages' own files, and the fetches of a page's data, are asked for this many times as often as pages and data, each visitor having an allowance for each. */
export const ASSET_BUDGET_TIMES = 4;

/** Whether this path is one of the pages' own files, as against a page or a question to the data service. */
export function isPageAsset(path: string): boolean {
  return path.startsWith(FILE_PATHS.startingWith) || FILE_PATHS.exactly.includes(path);
}

/**
 * Whether this is the fetch of a page's data that Next makes, as against a question to the data service: a page
 * view makes several, so they share the allowance of the pages' own files. Only a path outside the interface can
 * be one, so that no question to the data service gets a larger allowance by carrying the header.
 */
export function isPageDataFetch(headers: http.IncomingHttpHeaders, url: URL, interfacePath: string): boolean {
  if (url.pathname.startsWith(interfacePath)) return false;
  return headers[PAGE_DATA_FETCH.header] === "1" || url.searchParams.has(PAGE_DATA_FETCH.query);
}

/** The only requests a page or one of its files needs. */
export const PAGE_METHODS: readonly string[] = ["GET", "HEAD"];

function passedOn(headers: http.IncomingHttpHeaders, notPassed: ReadonlySet<string> = new Set()): http.OutgoingHttpHeaders {
  return Object.fromEntries(
    Object.entries(headers).filter(([name]) => !HOP_HEADERS.has(name.toLowerCase()) && !notPassed.has(name.toLowerCase())),
  );
}

/**
 * Answers `response` with what the pages' server says. `unreachable` is called instead when that server gives
 * no answer. An answer that breaks off part way closes the connection and is told to `broke`, unless the
 * visitor had left by then.
 */
export function forwardToPages(
  pages: URL,
  request: http.IncomingMessage,
  response: http.ServerResponse,
  unreachable: (err: Error) => void,
  broke: (err: Error) => void,
): void {
  let visitorLeft = false;
  let told = false;
  const breakOff = (err: Error): void => {
    if (!visitorLeft && !told) {
      told = true;
      broke(err);
    }
    response.destroy();
  };
  const upstream = http.request(
    {
      hostname: pages.hostname,
      port: pages.port,
      path: request.url,
      method: request.method,
      headers: passedOn(request.headers, REQUEST_BODY_HEADERS),
      timeout: ANSWER_WITHIN_MS,
    },
    (answer) => {
      response.writeHead(answer.statusCode ?? 502, passedOn(answer.headers));
      answer.on("error", breakOff);
      answer.pipe(response);
    },
  );
  upstream.on("timeout", () => upstream.destroy(new Error("the pages did not answer in time")));
  upstream.on("error", (err) => {
    if (response.headersSent) breakOff(err);
    else unreachable(err);
  });
  // A visitor who leaves does not keep the pages' server working.
  response.on("close", () => {
    visitorLeft = !response.writableFinished;
    upstream.destroy();
  });
  upstream.end();
}
