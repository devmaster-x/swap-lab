/** After a service asks a visitor to wait, what the page asks is held back, then sent once. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { pauseOnRefusal } from "../utils/request-pause.ts";

class Refusal extends Error {
  readonly retryAfterMs: number | null;
  constructor(name: string, retryAfterMs: number | null = null) {
    super(name);
    this.retryAfterMs = retryAfterMs;
  }
}

/** A clock that only moves when something sleeps, and a record of what was sent and how long was slept. */
function setup(waitMs: number | ((refusal: unknown) => number) = 15_000) {
  const clock = { nowMs: 1_000 };
  const sent: string[] = [];
  const slept: number[] = [];
  const pause = pauseOnRefusal({
    waitMs,
    isRefusal: (err) => err instanceof Refusal,
    now: () => clock.nowMs,
    sleep: (ms) => {
      slept.push(ms);
      clock.nowMs += ms;
      return Promise.resolve();
    },
  });
  const ask = (name: string, outcome: "answer" | "refusal" | "failure", retryAfterMs: number | null = null) => () => {
    sent.push(name);
    if (outcome === "refusal") return Promise.reject(new Refusal(name, retryAfterMs));
    return outcome === "failure" ? Promise.reject(new Error(name)) : Promise.resolve(name);
  };
  return { clock, sent, slept, pause, ask };
}

test("questions are sent at once while nothing was refused", async () => {
  const { pause, ask, sent, slept } = setup();
  assert.equal(await pause.run(ask("a", "answer")), "a");
  assert.equal(await pause.run(ask("b", "answer")), "b");
  assert.deepEqual(sent, ["a", "b"]);
  assert.deepEqual(slept, []);
  assert.equal(pause.leftMs(), 0);
});

test("after a refusal a question waits out the wait and is then sent once, instead of being refused", async () => {
  const { pause, ask, sent, slept, clock } = setup(15_000);
  await assert.rejects(pause.run(ask("a", "refusal")), Refusal);
  assert.equal(pause.leftMs(), 15_000);
  clock.nowMs += 4_000;
  assert.equal(await pause.run(ask("b", "answer")), "b");
  assert.deepEqual(slept, [11_000]);
  assert.deepEqual(sent, ["a", "b"]);
  assert.equal(await pause.run(ask("c", "answer")), "c");
  assert.deepEqual(slept, [11_000]);
  assert.deepEqual(sent, ["a", "b", "c"]);
});

test("a refusal met after a wait starts a new wait that the next question waits out", async () => {
  const { pause, ask, sent, slept } = setup(15_000);
  await assert.rejects(pause.run(ask("a", "refusal")), Refusal);
  await assert.rejects(pause.run(ask("b", "refusal")), (err) => err instanceof Refusal && err.message === "b");
  assert.deepEqual(slept, [15_000]);
  assert.equal(await pause.run(ask("c", "answer")), "c");
  assert.deepEqual(slept, [15_000, 15_000]);
  assert.deepEqual(sent, ["a", "b", "c"]);
});

test("the wait can depend on what the refusal said", async () => {
  const { pause, ask, slept } = setup((refusal) => (refusal as Refusal).retryAfterMs ?? 15_000);
  await assert.rejects(pause.run(ask("a", "refusal", 42_000)), Refusal);
  assert.equal(pause.leftMs(), 42_000);
  await pause.run(ask("b", "answer"));
  assert.deepEqual(slept, [42_000]);
});

test("another failure does not start a wait", async () => {
  const { pause, ask, sent, slept } = setup();
  await assert.rejects(pause.run(ask("a", "failure")), /a/);
  assert.equal(pause.leftMs(), 0);
  assert.equal(await pause.run(ask("b", "answer")), "b");
  assert.deepEqual(sent, ["a", "b"]);
  assert.deepEqual(slept, []);
});

test("a question given up while it waits sends nothing and ends with the reason it was given up for", async () => {
  const sent: string[] = [];
  const pause = pauseOnRefusal({ waitMs: 3_000, isRefusal: (err) => err instanceof Refusal });
  await assert.rejects(pause.run(() => Promise.reject(new Refusal("a"))), Refusal);
  const given = new AbortController();
  const waiting = pause.run(() => Promise.resolve(sent.push("b")), given.signal);
  setTimeout(() => given.abort(new Error("page left")), 20);
  await assert.rejects(waiting, /page left/);
  assert.equal(sent.length, 0);
  const early = new AbortController();
  early.abort(new Error("already gone"));
  await assert.rejects(pause.run(() => Promise.resolve(sent.push("c")), early.signal), /already gone/);
  assert.equal(sent.length, 0);
});

test("a clock set back cannot hold the wait", async (t) => {
  const pause = pauseOnRefusal({ waitMs: 15_000, isRefusal: (err) => err instanceof Refusal });
  await assert.rejects(pause.run(() => Promise.reject(new Refusal("a"))), Refusal);
  assert.ok(pause.leftMs() > 14_000);
  const wallClock = Date.now();
  t.mock.method(Date, "now", () => wallClock - 3_600_000);
  assert.ok(pause.leftMs() <= 15_000, `the wait left is ${pause.leftMs()} ms an hour after the clock was set back`);
});

test("a question already given up is not sent, even when no wait is running", async () => {
  const sent: string[] = [];
  const pause = pauseOnRefusal({ waitMs: 15_000, isRefusal: (err) => err instanceof Refusal });
  const gone = new AbortController();
  gone.abort(new Error("page left"));
  await assert.rejects(pause.run(() => Promise.resolve(sent.push("a")), gone.signal), /page left/);
  assert.equal(sent.length, 0);
});

/** Like `setup`, but a sleep ends only when the test says so, so a refusal can arrive while a question waits. */
function manualSetup() {
  const clock = { nowMs: 1_000 };
  const sent: string[] = [];
  const sleeps: Array<{ ms: number; signal: AbortSignal | undefined; wake: () => void }> = [];
  const pause = pauseOnRefusal({
    waitMs: (refusal) => (refusal as Refusal).retryAfterMs ?? 15_000,
    isRefusal: (err) => err instanceof Refusal,
    now: () => clock.nowMs,
    sleep: (ms, signal) =>
      new Promise<void>((resolve, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
        sleeps.push({
          ms,
          signal,
          wake: () => {
            clock.nowMs += ms;
            resolve();
          },
        });
      }),
  });
  /** A question already on its way, which the service refuses when the test says so. */
  const onItsWay = (name: string) => {
    let refuse = (_retryAfterMs: number | null): void => undefined;
    const done = pause.run(
      () =>
        new Promise<string>((_, reject) => {
          refuse = (retryAfterMs) => reject(new Refusal(name, retryAfterMs));
          sent.push(name);
        }),
    );
    return { done, refuse: (retryAfterMs: number | null = null) => refuse(retryAfterMs) };
  };
  const held = (name: string, signal?: AbortSignal) =>
    pause.run(() => {
      sent.push(name);
      return Promise.resolve(name);
    }, signal);
  const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
  return { clock, sent, sleeps, pause, onItsWay, held, settle };
}

test("a refusal that arrives while a question waits makes it wait again, and it is sent once, after the last wait", async () => {
  const { sent, sleeps, onItsWay, held, settle } = manualSetup();
  const first = onItsWay("first");
  const second = onItsWay("second");
  first.refuse();
  await assert.rejects(first.done, Refusal);
  const waiting = held("held");
  assert.deepEqual(
    sleeps.map((sleep) => sleep.ms),
    [15_000],
  );
  // The second question was already on its way when the wait began; the service refuses it for longer.
  second.refuse(40_000);
  await assert.rejects(second.done, Refusal);
  sleeps[0]!.wake();
  await settle();
  assert.deepEqual(
    sleeps.map((sleep) => sleep.ms),
    [15_000, 25_000],
  );
  assert.deepEqual(sent, ["first", "second"]);
  sleeps[1]!.wake();
  assert.equal(await waiting, "held");
  assert.deepEqual(sent, ["first", "second", "held"]);
  assert.equal(sleeps.length, 2);
});

test("the pause tells what it holds each time that changes, and stops telling a listener that left", async () => {
  const { clock, pause, onItsWay, held, sleeps } = manualSetup();
  const seen: Array<{ held: number; waitMs: number }> = [];
  const stop = pause.subscribe(() => seen.push(pause.state()));
  assert.deepEqual(pause.state(), { held: 0, waitMs: 0 });
  assert.equal(pause.state(), pause.state());
  const first = onItsWay("first");
  first.refuse();
  await assert.rejects(first.done, Refusal);
  // A wait with nothing held back is nothing to tell.
  assert.equal(seen.length, 0);
  const a = held("a");
  clock.nowMs += 5_000;
  const b = held("b");
  assert.deepEqual(seen, [
    { held: 1, waitMs: 15_000 },
    { held: 2, waitMs: 10_000 },
  ]);
  sleeps[0]!.wake();
  await a;
  assert.deepEqual(pause.state(), { held: 1, waitMs: 10_000 });
  sleeps[1]!.wake();
  await b;
  assert.deepEqual(pause.state(), { held: 0, waitMs: 0 });
  assert.equal(seen.length, 4);
  stop();
  await assert.rejects(held("c", AbortSignal.abort(new Error("gone"))), /gone/);
  assert.equal(seen.length, 4);
});

test("a refusal met while a question is held tells the longer wait at once", async () => {
  const { pause, onItsWay, held, sleeps, settle } = manualSetup();
  const first = onItsWay("first");
  const second = onItsWay("second");
  first.refuse();
  await assert.rejects(first.done, Refusal);
  const waiting = held("held");
  assert.deepEqual(pause.state(), { held: 1, waitMs: 15_000 });
  second.refuse(40_000);
  await assert.rejects(second.done, Refusal);
  assert.deepEqual(pause.state(), { held: 1, waitMs: 40_000 });
  sleeps[0]!.wake();
  await settle();
  sleeps[1]!.wake();
  await waiting;
  assert.deepEqual(pause.state(), { held: 0, waitMs: 0 });
});

test("a question given up while it is held is no longer counted", async () => {
  const { pause, onItsWay, held } = manualSetup();
  const first = onItsWay("first");
  first.refuse();
  await assert.rejects(first.done, Refusal);
  const given = new AbortController();
  const waiting = held("held", given.signal);
  assert.equal(pause.state().held, 1);
  given.abort(new Error("page left"));
  await assert.rejects(waiting, /page left/);
  assert.deepEqual(pause.state(), { held: 0, waitMs: 0 });
});

test("the end of a wait is told once, at its end, and a wait lengthened meanwhile is told at its new end", async () => {
  const { pause, onItsWay, sleeps, settle } = manualSetup();
  let ended = 0;
  pause.onWaitEnd(() => (ended += 1));
  const first = onItsWay("first");
  const second = onItsWay("second");
  first.refuse();
  await assert.rejects(first.done, Refusal);
  second.refuse(40_000);
  await assert.rejects(second.done, Refusal);
  assert.deepEqual(
    sleeps.map((sleep) => sleep.ms),
    [15_000],
  );
  sleeps[0]!.wake();
  await settle();
  assert.equal(ended, 0);
  assert.deepEqual(
    sleeps.map((sleep) => sleep.ms),
    [15_000, 25_000],
  );
  sleeps[1]!.wake();
  await settle();
  assert.equal(ended, 1);
  assert.equal(pause.leftMs(), 0);
});

test("nothing is timed for the end of a wait while nothing listens, and a listener that comes during one is told its end", async () => {
  const { pause, onItsWay, sleeps, settle } = manualSetup();
  const first = onItsWay("first");
  first.refuse();
  await assert.rejects(first.done, Refusal);
  assert.equal(sleeps.length, 0);
  let ended = 0;
  pause.onWaitEnd(() => (ended += 1));
  assert.deepEqual(
    sleeps.map((sleep) => sleep.ms),
    [15_000],
  );
  sleeps[0]!.wake();
  await settle();
  assert.equal(ended, 1);
});

test("a listener that left is not told, and a wait that comes after is not timed for it", async () => {
  const { pause, onItsWay, sleeps, settle } = manualSetup();
  let ended = 0;
  const stop = pause.onWaitEnd(() => (ended += 1));
  const first = onItsWay("first");
  first.refuse();
  await assert.rejects(first.done, Refusal);
  assert.equal(sleeps.length, 1);
  assert.equal(sleeps[0]!.signal?.aborted, false);
  stop();
  // Its timer is given up, so nothing is left running for a page that no longer listens.
  assert.equal(sleeps[0]!.signal?.aborted, true);
  sleeps[0]!.wake();
  await settle();
  assert.equal(ended, 0);
  const second = onItsWay("second");
  second.refuse();
  await assert.rejects(second.done, Refusal);
  assert.equal(sleeps.length, 1);
  assert.equal(ended, 0);
});
