/** The banner at the top of every page, while the page's questions are held back after a 429. */

import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { register } from "node:module";
import { test, type TestContext } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { API_TOO_MANY_REQUESTS } from "../consts/api.ts";
import { NETWORKS } from "../consts/networks.ts";
import type { WebSettings } from "../consts/web.ts";
import { askService, isTooMany } from "../components/ask-service.ts";

register("./tsx-hooks.ts", import.meta.url);
const { DataBanner } = await import("../components/data-banner.tsx");
const { SettingsContext } = await import("../components/settings.tsx");

const settings: WebSettings = {
  network: NETWORKS[0]!,
  rpcUrl: "http://127.0.0.1:8545",
  apiUrl: "http://127.0.0.1:4310",
  pool: "0x0000000000000000000000000000000000000001",
  faucet: "0x0000000000000000000000000000000000000002",
  walletConnectId: null,
  sampleData: false,
};
const render = (error: Error | null = null): string =>
  renderToStaticMarkup(createElement(SettingsContext.Provider, { value: settings }, createElement(DataBanner, { error })));

const NOTHING = '<div role="status"></div>';
const never = new AbortController().signal;

/** A data service that answers every question with a 429 naming `retryAfter` seconds. */
async function refusingService(t: TestContext, retryAfter: string): Promise<string> {
  const server = http.createServer((_, response) => {
    response.writeHead(429, { "Content-Type": "application/json", "Retry-After": retryAfter });
    response.end(JSON.stringify({ error: { code: API_TOO_MANY_REQUESTS, message: "too many requests" } }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/market`;
}

test("a page that asks during a wait is told how long it is held, in the announced area, until it is sent or given up", async (t) => {
  const url = await refusingService(t, "30");
  assert.equal(render(), NOTHING);
  // One page is refused; the visitor moves to another, whose first question is then held back, not refused.
  await assert.rejects(askService(url, never), (err) => isTooMany(err));
  assert.equal(render(), NOTHING);
  const leaving = new AbortController();
  const held = askService(url, leaving.signal);
  assert.equal(
    render(),
    '<div role="status"><p class="banner">The data service has had too many requests from your connection, so this page waits 30 seconds before it asks again. Anything shown here may be old.</p></div>',
  );
  // The wait is told over a failure the page had before, because it is what the page is doing now.
  assert.match(render(new Error("network")), /waits 30 seconds before it asks again/);
  assert.doesNotMatch(render(new Error("network")), /cannot be reached/);
  leaving.abort(new Error("page left"));
  await assert.rejects(held, /page left/);
  assert.equal(render(), NOTHING);
});
