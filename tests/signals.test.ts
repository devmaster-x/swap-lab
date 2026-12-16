/** How a program that runs for as long as the site does is told to stop. */

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { runUntilSignal, type SignalSource } from "../utils/signals.ts";
import { recordingLog } from "./helpers.ts";

/** Stands in for the process: signals are sent by `emit`, and a call to `exit` is noted, not made. */
class FakeProcess extends EventEmitter implements SignalSource {
  readonly exits: number[] = [];
  exit(code: number): void {
    this.exits.push(code);
  }
  listening(): number {
    return this.listenerCount("SIGINT") + this.listenerCount("SIGTERM");
  }
}

test("the first signal aborts what the program runs, says so once, and the program is left to finish", async () => {
  for (const signal of ["SIGINT", "SIGTERM"]) {
    const source = new FakeProcess();
    const { log, lines } = recordingLog();
    const steps: string[] = [];
    await runUntilSignal(
      log,
      async (stop) => {
        steps.push(stop.aborted ? "stopped at the start" : "running");
        source.emit(signal);
        steps.push(stop.aborted ? "stopped" : "still running");
        // The program's own end: not cut short by the signal.
        steps.push("finished");
      },
      source,
    );
    assert.deepEqual(steps, ["running", "stopped", "finished"], signal);
    assert.deepEqual(lines.map((line) => line.msg), ["shutting down"], signal);
    assert.deepEqual(source.exits, [], signal);
  }
});

test("a second signal ends the program at once, without saying anything more", async () => {
  const source = new FakeProcess();
  const { log, lines } = recordingLog();
  await runUntilSignal(
    log,
    async (stop) => {
      source.emit("SIGINT");
      assert.deepEqual(source.exits, []);
      source.emit("SIGTERM");
      assert.deepEqual(source.exits, [0]);
      assert.equal(stop.aborted, true);
    },
    source,
  );
  assert.deepEqual(lines.map((line) => line.msg), ["shutting down"]);
});

test("the program is not told to stop until a signal comes, and no signal is listened for once it has ended", async () => {
  const source = new FakeProcess();
  const { log } = recordingLog();
  assert.equal(source.listening(), 0);
  let during = -1;
  await runUntilSignal(
    log,
    async (stop) => {
      assert.equal(stop.aborted, false);
      during = source.listening();
    },
    source,
  );
  assert.equal(during, 2);
  assert.equal(source.listening(), 0);
  // The program's failure is passed on, and no signal is listened for after that either.
  await assert.rejects(
    runUntilSignal(log, () => Promise.reject(new Error("the program failed")), source),
    /the program failed/,
  );
  assert.equal(source.listening(), 0);
});
