/** The page's questions to the data service wait out a 429 and are then sent once. */

import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import {
  API_TOO_MANY_REQUESTS,
  TOO_MANY_LEAST_WAIT_MS,
  TOO_MANY_MOST_WAIT_MS,
  TOO_MANY_WAIT_MS,
  tooManyWaitMs,
} from "../consts/api.ts";
import { askAgainAfterWait, createAskService, isTooMany, retryOnce } from "../components/ask-service.ts";
import { ApiProblem } from "../modules/api/ask.ts";

const never = new AbortController().signal;

/** A service that refuses the first `refusals` questions with a 429, naming `retryAfter` seconds of wait unless it is null, and answers the rest. */
async function service(
  t: TestContext,
  refusals: number,
  retryAfter: string | null = "20",
): Promise<{ url: string; asked: () => number }> {
  let asked = 0;
  const server = http.createServer((_, response) => {
    asked += 1;
    if (asked <= refusals) {
      response.writeHead(429, { "Content-Type": "application/json", ...(retryAfter === null ? {} : { "Retry-After": retryAfter }) });
      response.end(JSON.stringify({ error: { code: API_TOO_MANY_REQUESTS, message: "too many requests" } }));
    } else {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ answer: asked }));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, asked: () => asked };
}

function clockAndSleeps() {
  const clock = { nowMs: 0 };
  const slept: number[] = [];
  return {
    slept,
    options: {
      now: () => clock.nowMs,
      sleep: (ms: number) => {
        slept.push(ms);
        clock.nowMs += ms;
        return Promise.resolve();
      },
    },
  };
}

test("a question asked during the wait after a 429 waits it out and sends exactly one request", async (t) => {
  const { url, asked } = await service(t, 1);
  const { slept, options } = clockAndSleeps();
  const ask = createAskService(options);
  await assert.rejects(ask(`${url}/api/market`, never), (err) => isTooMany(err));
  assert.equal(asked(), 1);
  // A live change announces itself at once: the question is held, not refused, and not sent twice.
  assert.deepEqual(await ask<{ answer: number }>(`${url}/api/market`, never), { answer: 2 });
  assert.equal(asked(), 2);
  // The wait is the one the service named: 20 seconds, not the page's own 15.
  assert.deepEqual(slept, [20_000]);
  // Once the wait is over, the next question goes out at once.
  assert.deepEqual(await ask<{ answer: number }>(`${url}/api/market`, never), { answer: 3 });
  assert.equal(asked(), 3);
  assert.deepEqual(slept, [20_000]);
});

test("the wait after a refusal is what the service's Retry-After says, within the page's limits, and its own when none is said", async (t) => {
  const waitedAfter = async (retryAfter: string | null): Promise<number[]> => {
    const { url } = await service(t, 1, retryAfter);
    const { slept, options } = clockAndSleeps();
    const ask = createAskService(options);
    await assert.rejects(ask(url, never), (err) => isTooMany(err));
    await ask(url, never);
    return slept;
  };
  assert.deepEqual(await waitedAfter("30"), [30_000]);
  // One pair of limits, the page's (five seconds to a minute), holds the service's word and then the page's own wait.
  assert.deepEqual(await waitedAfter("1"), [TOO_MANY_LEAST_WAIT_MS]);
  assert.deepEqual(await waitedAfter("0"), [TOO_MANY_LEAST_WAIT_MS]);
  assert.deepEqual(await waitedAfter("3600"), [TOO_MANY_MOST_WAIT_MS]);
  // Nothing said, or nothing that can be read: the page's usual wait.
  assert.deepEqual(await waitedAfter(null), [TOO_MANY_WAIT_MS]);
  assert.deepEqual(await waitedAfter("soon"), [TOO_MANY_WAIT_MS]);
});

test("a question given up while it waits sends nothing", async (t) => {
  const { url, asked } = await service(t, 1);
  const ask = createAskService();
  await assert.rejects(ask(url, never), (err) => isTooMany(err));
  const given = new AbortController();
  const waiting = ask(url, given.signal);
  setTimeout(() => given.abort(new Error("page left")), 20);
  await assert.rejects(waiting, /page left/);
  assert.equal(asked(), 1);
});

test("the wait follows the service's own, but never under 5 seconds or over 60", () => {
  const refusal = (retryAfterMs: unknown) => Object.assign(new ApiProblem(API_TOO_MANY_REQUESTS), { retryAfterMs });
  assert.equal(tooManyWaitMs(refusal(30_000)), 30_000);
  assert.equal(tooManyWaitMs(refusal(1_000)), TOO_MANY_LEAST_WAIT_MS);
  assert.equal(tooManyWaitMs(refusal(0)), TOO_MANY_LEAST_WAIT_MS);
  assert.equal(tooManyWaitMs(refusal(600_000)), TOO_MANY_MOST_WAIT_MS);
  for (const none of [null, undefined, Number.NaN, Infinity, "30", {}]) {
    assert.equal(tooManyWaitMs(refusal(none)), TOO_MANY_WAIT_MS, String(none));
  }
  assert.equal(tooManyWaitMs(new ApiProblem(API_TOO_MANY_REQUESTS)), TOO_MANY_WAIT_MS);
  assert.equal(tooManyWaitMs(new Error("other")), TOO_MANY_WAIT_MS);
  assert.equal(tooManyWaitMs(null), TOO_MANY_WAIT_MS);
});

test("a failed question is tried once more, but a 429 is not: its wait is the answer", () => {
  const refused = new ApiProblem(API_TOO_MANY_REQUESTS);
  assert.equal(retryOnce(0, new ApiProblem("API_UNREACHABLE")), true);
  assert.equal(retryOnce(1, new ApiProblem("API_UNREACHABLE")), false);
  assert.equal(retryOnce(0, refused), false);
  assert.equal(isTooMany(refused), true);
  assert.equal(isTooMany(new ApiProblem("API_NO_DATA")), false);
  assert.equal(isTooMany(new Error(API_TOO_MANY_REQUESTS)), false);
});

/** Parts of a data service: each `/refused…` refuses its first question for 5 seconds, `/broken` always fails, the rest answers. */
async function pagesService(t: TestContext): Promise<{ url: string; asked: (path: string) => number }> {
  const counts = new Map<string, number>();
  const server = http.createServer((request, response) => {
    const path = request.url ?? "";
    const count = (counts.get(path) ?? 0) + 1;
    counts.set(path, count);
    const refuse = path.startsWith("/refused") && count === 1;
    const broken = path === "/broken";
    response.writeHead(refuse ? 429 : broken ? 502 : 200, {
      "Content-Type": "application/json",
      ...(refuse ? { "Retry-After": "5" } : {}),
    });
    response.end(JSON.stringify(refuse ? { error: { code: API_TOO_MANY_REQUESTS, message: "too many" } } : broken ? { error: { code: "API_UNREACHABLE" } } : { answer: count }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, asked: (path) => counts.get(path) ?? 0 };
}

/** A clock that moves only when a sleep is woken by the test, and the sleeps still waiting. */
function waitingClock() {
  const clock = { nowMs: 0 };
  const sleeps: Array<{ ms: number; wake: () => void }> = [];
  return {
    sleeps,
    options: {
      now: () => clock.nowMs,
      sleep: (ms: number, signal?: AbortSignal) =>
        new Promise<void>((resolve, reject) => {
          signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
          sleeps.push({
            ms,
            wake: () => {
              clock.nowMs += ms;
              resolve();
            },
          });
        }),
    },
  };
}

async function until(done: () => boolean): Promise<void> {
  for (let tries = 0; tries < 400 && !done(); tries += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(done(), "the page did not reach the state in time");
}

test("when the wait after a 429 is over, what was refused is asked again at once, what is held is asked once, and a failure of another kind is left to its own timing", async (t) => {
  const { url, asked } = await pagesService(t);
  const { sleeps, options } = waitingClock();
  const ask = createAskService(options);
  const queryClient = new QueryClient();
  const stop = askAgainAfterWait(ask.pause, queryClient);
  const watch = (path: string, retry: boolean) => {
    const observer = new QueryObserver<unknown, Error>(queryClient, {
      queryKey: [path],
      queryFn: ({ signal }) => ask(`${url}${path}`, signal),
      retry: retry ? retryOnce : false,
      refetchInterval: 10_000,
    });
    const unsubscribe = observer.subscribe(() => undefined);
    t.after(unsubscribe);
    return observer;
  };
  t.after(() => {
    stop();
    queryClient.clear();
  });

  const broken = watch("/broken", false);
  await until(() => broken.getCurrentResult().status === "error");
  // Two questions are on their way together when the service refuses them both.
  const idle = watch("/refused-idle", true);
  const timed = watch("/refused-timed", true);
  await until(() => idle.getCurrentResult().status === "error" && timed.getCurrentResult().status === "error");
  assert.ok(isTooMany(idle.getCurrentResult().error));
  // The timed refresh of one comes during the wait, and a page opened during it asks too: both are held, not sent.
  void timed.refetch();
  const other = watch("/other", true);
  await until(() => sleeps.length === 3);
  assert.deepEqual(
    sleeps.map((sleep) => sleep.ms),
    [5_000, 5_000, 5_000],
  );
  assert.deepEqual([asked("/broken"), asked("/refused-idle"), asked("/refused-timed"), asked("/other")], [1, 1, 1, 0]);

  // The wait is over after 5 seconds, and the page asks then, with no timed refresh of 10 seconds in between.
  for (const sleep of sleeps) sleep.wake();
  await until(() => [idle, timed, other].every((observer) => observer.getCurrentResult().status === "success"));
  assert.equal(idle.getCurrentResult().error, null);
  // The refused question is asked again once; the held ones are sent once, not asked again as well.
  assert.deepEqual([asked("/broken"), asked("/refused-idle"), asked("/refused-timed"), asked("/other")], [1, 2, 2, 1]);
  assert.equal(broken.getCurrentResult().status, "error");
});

test("at the end of a wait only a question that was refused and is not being asked is asked again", async () => {
  const { options } = clockAndSleeps();
  let predicate: ((query: { state: { error: unknown; fetchStatus: string } }) => boolean) | undefined;
  const queryClient = {
    invalidateQueries: (filters?: { predicate?: typeof predicate }) => {
      predicate = filters?.predicate;
      return Promise.resolve();
    },
  };
  const pause = createAskService(options).pause;
  askAgainAfterWait(pause, queryClient as unknown as QueryClient);
  await assert.rejects(pause.run(() => Promise.reject(new ApiProblem(API_TOO_MANY_REQUESTS))), (err) => isTooMany(err));
  await until(() => predicate !== undefined);
  const matches = (error: unknown, fetchStatus: string): boolean | undefined => predicate?.({ state: { error, fetchStatus } });
  assert.equal(matches(new ApiProblem(API_TOO_MANY_REQUESTS), "idle"), true);
  // One already being asked would be cancelled and asked again, though it is about to be sent.
  assert.equal(matches(new ApiProblem(API_TOO_MANY_REQUESTS), "fetching"), false);
  assert.equal(matches(new ApiProblem("API_UNREACHABLE"), "idle"), false);
  assert.equal(matches(null, "idle"), false);
});
