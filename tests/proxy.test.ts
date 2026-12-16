/** Which requests get a content security policy from the proxy that runs before every page. */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { isPageAsset } from "../modules/api/pages.ts";

/**
 * The matcher is read from the file itself: Next reads it without running the file, so it must be written out
 * there, and the file cannot be loaded by a test, for it names Next's own modules.
 */
const source = /matcher: \[\{ source: "([^"]+)" \}\]/.exec(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "proxy.ts"), "utf8"))?.[1];

test("the proxy skips the pages' own files, and every other path, resized images included, gets a policy", () => {
  assert.ok(source !== undefined, "the matcher is not written out in proxy.ts");
  const proxied = (requested: string): boolean => new RegExp(`^${source}$`).test(requested);
  for (const file of ["/_next/static/chunks/app.js", "/_next/static/css/app.css", "/icon.svg"]) {
    assert.deepEqual([isPageAsset(file), proxied(file)], [true, false], file);
  }
  for (const page of ["/", "/activity", "/_next/image", "/_next/data/app.json", "/api/market"]) {
    assert.deepEqual([isPageAsset(page), proxied(page)], [false, true], page);
  }
});
