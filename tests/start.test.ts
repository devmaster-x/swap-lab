/** What the start script starts, with which settings, and what it says about the settings of a host. */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { loadConfig } from "../consts/config.ts";
import { SAME_ADDRESS } from "../consts/web.ts";
import { hostedEnv, hostingProblems, partEnv, spawnPlan } from "../scripts/start.ts";
import { ConfigError } from "../utils/env.ts";

const ROOT = path.resolve("project");
const KEY = `0x${"ab".repeat(32)}`;
const TRADER = "app/demo-trader.ts";
const problemsOf = (env: Record<string, string>) =>
  hostingProblems(env, loadConfig(hostedEnv(env), ROOT)).map((problem) => [problem.code, problem.setting]);

test("behind a host's port, a proxy that is not named or not listed and a limit of connections for one address are said at the start", () => {
  const hosted = { PORT: "8080", CLIENT_ADDRESS_HEADER: "X-Real-IP", TRUSTED_PROXIES: "private" };
  assert.deepEqual(problemsOf({ PORT: "8080" }), [
    ["CONFIG_NO_CLIENT_HEADER", "CLIENT_ADDRESS_HEADER"],
    ["CONFIG_CONNECTION_LIMIT_BEHIND_PROXY", "MAX_CONNECTIONS_PER_ADDRESS"],
  ]);
  assert.deepEqual(problemsOf({ ...hosted }), [["CONFIG_CONNECTION_LIMIT_BEHIND_PROXY", "MAX_CONNECTIONS_PER_ADDRESS"]]);
  assert.deepEqual(problemsOf({ ...hosted, MAX_CONNECTIONS_PER_ADDRESS: "0" }), []);
  // A header with no proxy listed is ignored, which leaves every visitor one allowance, with or without a host's port.
  assert.deepEqual(problemsOf({ PORT: "8080", CLIENT_ADDRESS_HEADER: "X-Real-IP", MAX_CONNECTIONS_PER_ADDRESS: "0" }), [
    ["CONFIG_NO_TRUSTED_PROXY", "TRUSTED_PROXIES"],
  ]);
  assert.deepEqual(problemsOf({ CLIENT_ADDRESS_HEADER: "X-Real-IP" }), [["CONFIG_NO_TRUSTED_PROXY", "TRUSTED_PROXIES"]]);
  assert.deepEqual(problemsOf({ CLIENT_ADDRESS_HEADER: "X-Real-IP", TRUSTED_PROXIES: "127.0.0.1" }), []);
  // Without a host's port the visitors connect themselves, and their own addresses are right.
  assert.deepEqual(problemsOf({}), []);
  const [header] = hostingProblems({ PORT: "8080" }, loadConfig({}, ROOT));
  assert.match(header?.message ?? "", /shares? one allowance/);
});

test("a range of proxies wider than a /8 of IPv4 or a /32 of IPv6 is said at the start, with or without a host's port", () => {
  const header = { CLIENT_ADDRESS_HEADER: "X-Real-IP", MAX_CONNECTIONS_PER_ADDRESS: "0" };
  const wide = [["CONFIG_WIDE_TRUSTED_PROXY", "TRUSTED_PROXIES"]];
  assert.deepEqual(problemsOf({ ...header, TRUSTED_PROXIES: "10.0.0.0/7" }), wide);
  assert.deepEqual(problemsOf({ ...header, TRUSTED_PROXIES: "2001::/31" }), wide);
  assert.deepEqual(problemsOf({ ...header, TRUSTED_PROXIES: "10.0.0.1, 0.0.0.0/1" }), wide);
  assert.deepEqual(problemsOf({ ...header, PORT: "8080", TRUSTED_PROXIES: "10.0.0.0/7" }), wide);
  // One line says every wide entry, and a /8 or a /32, a name, or an address is not wide.
  const [problem] = hostingProblems({}, loadConfig(hostedEnv({ ...header, TRUSTED_PROXIES: "10.0.0.0/7, ::/3, 10.0.0.0/8" }), ROOT));
  assert.match(problem?.message ?? "", /10\.0\.0\.0\/7, ::\/3/);
  assert.doesNotMatch(problem?.message ?? "", /10\.0\.0\.0\/8/);
  for (const TRUSTED_PROXIES of ["10.0.0.0/8", "2001:db8::/32", "private", "loopback", "127.0.0.1", "10.0.0.1, 192.168.0.0/16"]) {
    assert.deepEqual(problemsOf({ ...header, TRUSTED_PROXIES }), [], TRUSTED_PROXIES);
  }
});

test("every part of a site started on a host is told to ask for its data at the pages' own address", () => {
  assert.equal(hostedEnv({}).WEB_API_URL, SAME_ADDRESS);
  assert.equal(hostedEnv({ WEB_API_URL: "https://api.example" }).WEB_API_URL, SAME_ADDRESS);
});

test("a demo trader that cannot be set up is left out and said so, and the rest is still started", () => {
  const started = (env: Record<string, string>) => spawnPlan(env).parts.filter((part) => part.kind === "program").map((part) => part.name);
  assert.ok(!started({}).includes(TRADER));
  assert.deepEqual(started({ DEMO_TRADER: "true", DEMO_TRADER_KEY: KEY }).slice(0, 3), ["app/reader.ts", "app/watchdog.ts", "app/api-server.ts"]);
  assert.ok(started({ DEMO_TRADER: "true", DEMO_TRADER_KEY: KEY }).includes(TRADER));
  assert.ok(!started({ DEMO_TRADER: "false" }).includes(TRADER));
  assert.equal(spawnPlan({ DEMO_TRADER: "false" }).traderLeftOut, null);

  const noKey = spawnPlan({});
  assert.equal(started({}).length, 3);
  // The pages' server is started all the same.
  assert.equal(noKey.parts.at(-1)?.kind, "pages");
  assert.ok(noKey.traderLeftOut instanceof ConfigError);
  assert.equal(noKey.traderLeftOut.code, "CONFIG_NO_TRADER_KEY");
  const badKey = spawnPlan({ DEMO_TRADER_KEY: "SECRET-KEY" });
  assert.equal(badKey.traderLeftOut?.code, "CONFIG_BAD_TRADER_KEY");
  assert.ok(!String(badKey.traderLeftOut?.message).includes("SECRET-KEY"));
  assert.equal(spawnPlan({ DEMO_TRADER_KEY: KEY, DEMO_TRADER_MIN_DUSD: "50", DEMO_TRADER_MAX_DUSD: "10" }).traderLeftOut?.code, "CONFIG_OUT_OF_RANGE");
});

test("the demo trader's key goes to the demo trader alone", () => {
  const env = { DEMO_TRADER_KEY: KEY, RPC_URL: "https://node.example", LOG_LEVEL: "info" };
  assert.equal(partEnv(env, TRADER).DEMO_TRADER_KEY, KEY);
  for (const part of ["app/reader.ts", "app/watchdog.ts", "app/api-server.ts", "pages"]) {
    const given = partEnv(env, part);
    // Empty, not missing: a part reads the project's .env file too, which never replaces a setting that is present.
    assert.equal(given.DEMO_TRADER_KEY, "", part);
    assert.deepEqual([given.RPC_URL, given.LOG_LEVEL], ["https://node.example", "info"]);
  }
  assert.equal(env.DEMO_TRADER_KEY, KEY);
});

test("a part that reads the project's .env file keeps the empty key it was given", (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "swap-lab-start-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  fs.writeFileSync(path.join(folder, ".env"), `DEMO_TRADER_KEY=${KEY}\n`);
  const envFile = pathToFileURL(path.join(import.meta.dirname, "..", "utils", "env.ts")).href;
  const script = `import { loadDotEnv } from ${JSON.stringify(envFile)}; loadDotEnv(process.argv[1]); process.stdout.write(JSON.stringify(process.env.DEMO_TRADER_KEY));`;
  const readBy = (part: string): string =>
    JSON.parse(
      execFileSync(process.execPath, ["--disable-warning=ExperimentalWarning", "--input-type=module", "-e", script, folder], {
        encoding: "utf-8",
        env: { ...partEnv({ ...process.env, DEMO_TRADER_KEY: KEY }, part), PATH: process.env.PATH },
      }),
    );
  assert.equal(readBy("app/reader.ts"), "");
  assert.equal(readBy(TRADER), KEY);
});

test("every part is started with the settings meant for it, never with all of them", () => {
  const env = { DEMO_TRADER: "true", DEMO_TRADER_KEY: KEY, RPC_URL: "https://node.example", WEB_PORT: "4301" };
  const { parts, traderLeftOut } = spawnPlan(env);
  assert.equal(traderLeftOut, null);
  assert.deepEqual(
    parts.map((part) => [part.name, part.kind]),
    [["app/reader.ts", "program"], ["app/watchdog.ts", "program"], ["app/api-server.ts", "program"], [TRADER, "program"], ["pages", "pages"]],
  );
  for (const part of parts) {
    // The key is the demo trader's alone; the others are given it empty, and everything else as it is.
    assert.equal(part.env.DEMO_TRADER_KEY, part.name === TRADER ? KEY : "", part.name);
    assert.deepEqual([part.env.RPC_URL, part.env.WEB_PORT], ["https://node.example", "4301"], part.name);
  }
  // A program is run by its path, and the pages' server by the port it is given.
  assert.deepEqual(parts[0]?.args, ["--disable-warning=ExperimentalWarning", "app/reader.ts"]);
  assert.deepEqual(parts.at(-1)?.args, ["start", "--port", "4301", "--hostname", "127.0.0.1"]);
  assert.equal(env.DEMO_TRADER_KEY, KEY);
  // With no demo trader there is no part that holds the key at all.
  const without = spawnPlan({ DEMO_TRADER: "false", DEMO_TRADER_KEY: KEY }).parts;
  assert.ok(without.every((part) => part.env.DEMO_TRADER_KEY === ""));
});
