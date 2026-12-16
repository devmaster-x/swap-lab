/** Waiting for a part of the app to be ready. */

import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { waitUntilOk } from "../utils/http.ts";
import { within } from "./helpers.ts";

async function server(t: TestContext, answer: (response: http.ServerResponse, asked: number) => void) {
  let asked = 0;
  const running = http.createServer((_, response) => answer(response, ++asked));
  await new Promise<void>((resolve) => running.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    running.closeAllConnections();
    running.close();
  });
  return { url: `http://127.0.0.1:${(running.address() as AddressInfo).port}`, asked: () => asked };
}

test("waiting goes on until the answer is a success", async (t) => {
  const part = await server(t, (response, asked) => response.writeHead(asked < 3 ? 503 : 200).end("answer"));
  await waitUntilOk(part.url, 5_000, 10);
  assert.equal(part.asked(), 3);
});

test("a part that is never ready ends the waiting with an error", async (t) => {
  const part = await server(t, (response) => response.writeHead(503).end());
  await assert.rejects(waitUntilOk(part.url, 100, 10), /did not answer within/);
  assert.ok(part.asked() > 1);
});

test("a request that is never answered cannot outlast the limit", async (t) => {
  const part = await server(t, () => {});
  await assert.rejects(within(waitUntilOk(part.url, 200, 10)), /did not answer within/);
});
