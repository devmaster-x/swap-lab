/** The live feed on its own: it looks for changes by itself and drops a listener that does not read. */

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { ServerResponse } from "node:http";
import { test, type TestContext } from "node:test";
import { createLiveFeed } from "../modules/api/live.ts";

function listener() {
  const written: string[] = [];
  const stand = Object.assign(new EventEmitter(), {
    written,
    writableLength: 0,
    destroyed: false,
    writeHead: () => {},
    write: (text: string) => void written.push(text),
    destroy: () => {
      stand.destroyed = true;
      stand.emit("close");
    },
    end: () => {},
  });
  return { stand, response: stand as unknown as ServerResponse };
}

function feed(t: TestContext, version: () => string, maxPerVisitor = 0) {
  const live = createLiveFeed({
    version,
    pollMs: 10,
    heartbeatMs: 3_600_000,
    maxListeners: 5,
    maxPerVisitor,
    onError: () => {},
  });
  t.after(() => live.close());
  return live;
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("a change is announced without anyone asking", async (t) => {
  let version = "one";
  const live = feed(t, () => version);
  const { stand, response } = listener();
  live.add(response, {}, "one");
  version = "two";
  for (let attempt = 0; attempt < 100 && !stand.written.some((text) => text.includes("two")); attempt++) {
    await pause(10);
  }
  assert.ok(stand.written.some((text) => text.includes("two")), stand.written.join());
});

test("a listener that lets too much pile up is dropped, and the others still hear", (t) => {
  let version = "one";
  const live = feed(t, () => version);
  const slow = listener();
  const quick = listener();
  live.add(slow.response, {}, "one");
  live.add(quick.response, {}, "two");
  slow.stand.writableLength = 70 * 1024;
  version = "two";
  live.check();
  assert.deepEqual([slow.stand.destroyed, quick.stand.destroyed, live.listeners], [true, false, 1]);
  assert.ok(quick.stand.written.at(-1)?.includes("two"));
});

test("one visitor keeps only so many connections open, and closing one makes room", (t) => {
  const live = feed(t, () => "one", 2);
  const first = listener();
  assert.ok(live.add(first.response, {}, "visitor"));
  assert.ok(live.add(listener().response, {}, "visitor"));
  assert.equal(live.add(listener().response, {}, "visitor"), false);
  // Another visitor is not held back by this one.
  assert.ok(live.add(listener().response, {}, "another"));
  first.stand.destroy();
  assert.ok(live.add(listener().response, {}, "visitor"));
  assert.equal(live.listeners, 3);
});
