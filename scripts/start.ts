/**
 * Runs the whole app on a server, behind one web address: the chain reader, the watch, the data service with
 * the pages behind it and, unless DEMO_TRADER=false, the demo trader. The pages must be built first
 * (`pnpm web:build`). A part that stops takes the rest with it, so that the host starts everything again.
 * Usage: node scripts/start.ts
 *
 * The app listens on PORT, which hosts set, or else on API_PORT. Only the data service is reached from
 * outside; it passes page requests on to the pages' server, which listens on this machine alone (WEB_PORT).
 */

import { spawn, type ChildProcess } from "node:child_process";
import { loadConfig, PROJECT_ROOT, type Config } from "../consts/config.ts";
import { loadTraderSettings } from "../consts/demo-trader.ts";
import { DEFAULT_API_PORT, DEFAULT_WEB_PORT } from "../consts/ports.ts";
import { SAME_ADDRESS } from "../consts/web.ts";
import { wideRanges } from "../utils/address.ts";
import { ConfigError, envInt, envString, loadDotEnv, type Env } from "../utils/env.ts";
import { createLogger } from "../utils/logger.ts";
import { startNext } from "./next.ts";

const SERVICE = "start";
const INSIDE = "127.0.0.1";
const DEMO_TRADER_PROGRAM = "app/demo-trader.ts";
/** The programs without which the site is not one. */
const SITE_PROGRAMS = ["app/reader.ts", "app/watchdog.ts", "app/api-server.ts"];

/** What every part is started with: one address for the pages and the data. */
export function hostedEnv(env: Env): Env {
  const port = envInt(env, "PORT", envInt(env, "API_PORT", DEFAULT_API_PORT, { min: 1, max: 65_535 }), { min: 1, max: 65_535 });
  const webPort = envInt(env, "WEB_PORT", DEFAULT_WEB_PORT, { min: 1, max: 65_535 });
  return {
    ...env,
    API_HOST: envString(env, "API_HOST", "0.0.0.0"),
    API_PORT: String(port),
    WEB_PORT: String(webPort),
    PAGES_URL: `http://${INSIDE}:${webPort}`,
    WEB_API_URL: SAME_ADDRESS,
  };
}

export interface HostingProblem {
  code: string;
  setting: string;
  message: string;
}

/**
 * What would make the site fail for every visitor at once behind a host. A host gives the port in `PORT` and
 * puts a proxy in front, so that every connection comes from the proxy, and each limit for one visitor or one
 * address then counts all visitors together. The header that names the visitor is read only on a connection from
 * a proxy that is listed, so a header with no proxy listed does nothing. And what lets a visitor name itself: a
 * list of proxies with a range so wide that a visitor's own connection may be in it.
 */
export function hostingProblems(
  env: Env,
  config: Pick<Config, "clientAddressHeader" | "trustedProxies" | "maxConnectionsPerAddress">,
): HostingProblem[] {
  const problems: HostingProblem[] = [];
  if (config.clientAddressHeader !== null && config.trustedProxies.length === 0) {
    problems.push({
      code: "CONFIG_NO_TRUSTED_PROXY",
      setting: "TRUSTED_PROXIES",
      message:
        "CLIENT_ADDRESS_HEADER is set but TRUSTED_PROXIES names no proxy, so the header is ignored: " +
        "all visitors behind a proxy share one allowance of requests and of live connections",
    });
  }
  const wide = wideRanges(config.trustedProxies);
  if (wide.length > 0) {
    problems.push({
      code: "CONFIG_WIDE_TRUSTED_PROXY",
      setting: "TRUSTED_PROXIES",
      message:
        `TRUSTED_PROXIES lists ranges wider than a /8 of IPv4 or a /32 of IPv6: ${wide.join(", ")}; ` +
        "a visitor connecting from any address in them can name itself in the header, so list only what the host's proxy comes from",
    });
  }
  if (envString(env, "PORT", "") === "") return problems;
  if (config.clientAddressHeader === null) {
    problems.push({
      code: "CONFIG_NO_CLIENT_HEADER",
      setting: "CLIENT_ADDRESS_HEADER",
      message:
        "PORT is set, so a proxy probably stands in front, but CLIENT_ADDRESS_HEADER does not name the header with the " +
        "visitor's address: all visitors share one allowance of requests and of live connections",
    });
  }
  if (config.maxConnectionsPerAddress !== 0) {
    problems.push({
      code: "CONFIG_CONNECTION_LIMIT_BEHIND_PROXY",
      setting: "MAX_CONNECTIONS_PER_ADDRESS",
      message:
        "PORT is set, so a proxy probably stands in front and every connection comes from its address: " +
        `all visitors together may keep only ${config.maxConnectionsPerAddress} connections open; set it to 0 and let the proxy limit them`,
    });
  }
  return problems;
}

/** Settings that one part alone may hold: no other part, the pages' server included, has a use for them. */
const PRIVATE_TO: Record<string, string> = { DEMO_TRADER_KEY: DEMO_TRADER_PROGRAM };
/** What a part that is not one of the programs is called: the pages' server. */
const PAGES_PART = "pages";

/**
 * The settings one part is started with: all of them, but those that belong to another part. Those are empty, not
 * missing: a part reads the project's .env file too, which never replaces a setting that is present.
 */
export function partEnv<Settings extends Env>(env: Settings, part: string): Settings {
  const given: Env = { ...env };
  for (const [setting, owner] of Object.entries(PRIVATE_TO)) if (owner !== part) given[setting] = "";
  return given as Settings;
}

/** One part of the site, as it is started. */
export interface PartPlan<Settings extends Env = Env> {
  /** What it is called in the log: a program's path, or `pages`. */
  name: string;
  kind: "program" | "pages";
  /** What follows the runtime's own name on the command line. */
  args: string[];
  /** The settings it is started with: all of them, but those that belong to another part. */
  env: Settings;
}

export interface SpawnPlan<Settings extends Env = Env> {
  parts: Array<PartPlan<Settings>>;
  /** Why the demo trader is not among them, when its settings are wrong; null when it is, or is switched off. */
  traderLeftOut: ConfigError | null;
}

/**
 * The parts to start, each with the settings it is given. A demo trader whose settings are wrong, a missing key
 * above all, is left out and said so: the site does not stop for it, and a host would only start it again to the
 * same end.
 */
export function spawnPlan<Settings extends Env>(env: Settings): SpawnPlan<Settings> {
  const programs = [...SITE_PROGRAMS];
  let traderLeftOut: ConfigError | null = null;
  try {
    if (loadTraderSettings(env).enabled) programs.push(DEMO_TRADER_PROGRAM);
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err;
    traderLeftOut = err;
  }
  const webPort = envInt(env, "WEB_PORT", DEFAULT_WEB_PORT, { min: 1, max: 65_535 });
  const parts: Array<PartPlan<Settings>> = programs.map((program) => ({
    name: program,
    kind: "program",
    args: ["--disable-warning=ExperimentalWarning", program],
    env: partEnv(env, program),
  }));
  parts.push({
    name: PAGES_PART,
    kind: "pages",
    args: ["start", "--port", String(webPort), "--hostname", INSIDE],
    env: partEnv(env, PAGES_PART),
  });
  return { parts, traderLeftOut };
}

function main(): void {
  loadDotEnv(PROJECT_ROOT);
  const env = hostedEnv(process.env) as NodeJS.ProcessEnv;
  // Refuses a wrong setting here, once, before any part starts.
  const config = loadConfig(env);
  const log = createLogger(SERVICE, { level: config.logLevel, file: { dir: config.logDir } });
  for (const { message, ...fields } of hostingProblems(env, config)) log.warn(message, fields);

  const parts = new Map<ChildProcess, string>();
  let stopping = false;
  const stop = (code: number): void => {
    if (stopping) return;
    stopping = true;
    for (const child of parts.keys()) child.kill();
    process.exitCode = code;
  };
  const keep = (name: string, child: ChildProcess): void => {
    parts.set(child, name);
    child.on("error", (err) => {
      log.error("a part could not be started", { code: "START_PART_FAILED", part: name, error: err.message });
      stop(1);
    });
    child.on("exit", (code) => {
      parts.delete(child);
      if (stopping) return;
      log.error("a part stopped; stopping the rest", { code: "START_PART_STOPPED", part: name, exitCode: code });
      stop(1);
    });
  };
  const { parts: plan, traderLeftOut } = spawnPlan(env);
  if (traderLeftOut !== null) {
    log.error("the demo trader is not started, and the rest is: its settings are wrong", {
      code: "START_TRADER_LEFT_OUT",
      reason: traderLeftOut.code,
      setting: traderLeftOut.key,
      error: traderLeftOut.message,
    });
  }
  for (const part of plan) {
    keep(
      part.name,
      part.kind === "pages"
        ? startNext(part.args, { env: part.env })
        : spawn(process.execPath, part.args, { cwd: PROJECT_ROOT, env: part.env, stdio: "inherit" }),
    );
  }
  log.info("started", { parts: [...parts.values()], port: config.apiPort, network: config.network.name });

  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, () => {
      log.info("shutting down");
      stop(0);
    });
  }
}

if (import.meta.main) {
  try {
    main();
  } catch (err) {
    const code = (err as { code?: unknown }).code;
    const error = err instanceof Error ? err.message : String(err);
    createLogger(SERVICE).error("fatal", { code: typeof code === "string" ? code : "FATAL", error });
    process.exitCode = 1;
  }
}
