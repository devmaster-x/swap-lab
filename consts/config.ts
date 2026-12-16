/** Every setting of the server part, read and checked once at the start. */

import path from "node:path";
import { fileURLToPath } from "node:url";
import { addressMatcher, BadAddressEntry, RANGE_NAMES } from "../utils/address.ts";
import { ConfigError, envInt, envString, type Env } from "../utils/env.ts";
import type { HealthLimits } from "../modules/health/reader-health.ts";
import { deploymentFile } from "./deployment.ts";
import { isLogLevel, type LogLevel } from "../utils/logger.ts";
import { findNetwork, NETWORKS, type Network } from "./networks.ts";
import { DEFAULT_API_PORT, DEFAULT_WEB_PORT } from "./ports.ts";
import { isWebAddress } from "../utils/url.ts";

export const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export interface Config {
  network: Network;
  /** May contain an access key: never logged. */
  rpcUrl: string;
  /** Where the contracts are: written by `scripts/save-deployment.ts`. */
  deploymentFile: string;
  dbPath: string;
  logDir: string;
  logLevel: LogLevel;
  /** The wait between two reads once the newest block has been read. */
  pollMs: number;
  /** The most blocks asked for in one request; public network addresses limit it. */
  maxBlockRange: number;
  /** This many of the newest blocks are left unread until more have followed them. */
  settleBlocks: number;
  /** How many recent read positions are kept to find where a replaced chain parted. */
  checkpointsKept: number;
  /** Where the interface listens. Only this computer unless set otherwise. */
  apiHost: string;
  apiPort: number;
  /** The web addresses whose pages may read the interface's answers. */
  webOrigins: string[];
  /** Where the pages are made, when the interface passes page requests on so both share one address. */
  pagesUrl: URL | null;
  /** Without a completed read for this long, the data is called old. */
  staleAfterMs: number;
  /** This many blocks behind the newest one, the reader is called behind. Always more than it leaves unread. */
  behindBlocks: number;
  /** The wait between two looks of the watch. */
  watchEveryMs: number;
  /** How long trouble, or its end, must hold before the watch records it. */
  alertAfterMs: number;
  /** The most pages that may listen for changes at once. */
  maxListeners: number;
  /** The most open connections from one address; 0 = no limit, for use behind a host's proxy. */
  maxConnectionsPerAddress: number;
  /** The most live connections one visitor may keep open; 0 = no limit. */
  maxListenersPerVisitor: number;
  /** The most requests one visitor may make at once, given again over each minute; 0 = no limit. */
  maxRequestsPerMinute: number;
  /** The header in which a host's proxy gives the visitor's address; null = the connection's own address. */
  clientAddressHeader: string | null;
  /** The proxies whose word in that header is taken: addresses, ranges, or names such as `loopback`. None = the header is ignored. */
  trustedProxies: string[];
}

function parseRpcUrl(raw: string): string {
  if (!isWebAddress(raw)) {
    throw new ConfigError("CONFIG_BAD_RPC_URL", "RPC_URL", "RPC_URL must be an http or https address (value not shown)");
  }
  return raw;
}

/** A list of origins such as `http://localhost:4300`: no path, so it compares exactly with a browser's. */
function parseOrigins(raw: string): string[] {
  const origins = raw.split(",").map((entry) => entry.trim());
  if (!origins.every((entry) => isWebAddress(entry) && new URL(entry).origin === entry)) {
    throw new ConfigError(
      "CONFIG_BAD_ORIGIN",
      "WEB_ORIGINS",
      `WEB_ORIGINS must list web addresses without a path, separated by commas, got "${raw}"`,
    );
  }
  return origins;
}

/** Read only where a host's proxy sets it: anyone can send a header, so it is never trusted by default. */
function parseHeaderName(raw: string): string | null {
  if (raw === "") return null;
  if (!/^[A-Za-z0-9-]+$/.test(raw)) {
    throw new ConfigError("CONFIG_BAD_HEADER", "CLIENT_ADDRESS_HEADER", `CLIENT_ADDRESS_HEADER must be a header name, got "${raw}"`);
  }
  return raw.toLowerCase();
}

/** The connections that may tell the visitor's address in a header: anyone can send a header, so none is trusted by default. */
function parseTrustedProxies(raw: string): string[] {
  const entries = raw.split(",").map((entry) => entry.trim()).filter((entry) => entry !== "");
  try {
    addressMatcher(entries);
  } catch (err) {
    if (!(err instanceof BadAddressEntry)) throw err;
    const rule = err.everyAddress
      ? "TRUSTED_PROXIES must not hold a range of no bits (a /0): it names every address, so any visitor could name itself in the header"
      : `TRUSTED_PROXIES must list addresses, ranges such as 10.0.0.0/8, or ${RANGE_NAMES.join(" or ")}, separated by commas`;
    throw new ConfigError("CONFIG_BAD_PROXY", "TRUSTED_PROXIES", `${rule}; got "${err.entry}"`);
  }
  return entries;
}

/** The pages' server stands behind the interface on the same machine or network, reached without encryption. */
function parsePagesUrl(raw: string): URL | null {
  if (raw === "") return null;
  const url = URL.canParse(raw) ? new URL(raw) : null;
  if (url === null || url.protocol !== "http:" || url.origin !== raw.replace(/\/+$/, "")) {
    throw new ConfigError("CONFIG_BAD_PAGES_URL", "PAGES_URL", `PAGES_URL must be an http address without a path, got "${raw}"`);
  }
  return url;
}

/** When the stored data is called current: the same for the pages, the health address and the watch. */
export function healthLimits(config: Config): HealthLimits {
  const { staleAfterMs, behindBlocks, network } = config;
  return { staleAfterMs, behindBlocks, longestQuietMs: network.longestQuietMs };
}

export function loadConfig(env: Env, root: string = PROJECT_ROOT): Config {
  const chainId = envInt(env, "CHAIN_ID", 31_337, { min: 1, max: Number.MAX_SAFE_INTEGER });
  const network = findNetwork(chainId);
  if (network === null) {
    throw new ConfigError(
      "CONFIG_UNKNOWN_CHAIN",
      "CHAIN_ID",
      `CHAIN_ID must be one of ${NETWORKS.map((n) => n.chainId).join(", ")}, got ${chainId}`,
    );
  }
  const logLevel = envString(env, "LOG_LEVEL", "info");
  if (!isLogLevel(logLevel)) {
    throw new ConfigError("CONFIG_BAD_LOG_LEVEL", "LOG_LEVEL", `LOG_LEVEL must be debug, info, warn or error, got "${logLevel}"`);
  }
  const staleAfterSec = envInt(env, "STALE_AFTER_SEC", 30, { min: 5, max: 3_600 });
  const settleBlocks = envInt(env, "SETTLE_BLOCKS", network.reader.settleBlocks, { min: 0, max: 1_000 });
  // The watch counts as absent after `staleAfterSec` without a look. A look that is missed altogether, and the next
  // one late by as much as a whole interval, are three intervals without one: that must not make it so, or
  // "nobody is watching" would show at each late look.
  const longestWatchSec = Math.max(1, Math.floor(staleAfterSec / 3));
  return {
    network,
    rpcUrl: parseRpcUrl(envString(env, "RPC_URL", network.rpcUrl)),
    deploymentFile: path.resolve(root, envString(env, "DEPLOYMENT_FILE", deploymentFile(root, chainId))),
    dbPath: path.resolve(root, envString(env, "DB_PATH", path.join("data", `${chainId}.db`))),
    logDir: path.resolve(root, envString(env, "LOG_DIR", "logs")),
    logLevel,
    pollMs: envInt(env, "POLL_SEC", 2, { min: 1, max: 600 }) * 1000,
    maxBlockRange: envInt(env, "MAX_BLOCK_RANGE", network.reader.maxBlockRange, { min: 1, max: 10_000 }),
    settleBlocks,
    checkpointsKept: envInt(env, "CHECKPOINTS_KEPT", 128, { min: 2, max: 10_000 }),
    apiHost: envString(env, "API_HOST", "127.0.0.1"),
    apiPort: envInt(env, "API_PORT", DEFAULT_API_PORT, { min: 1, max: 65_535 }),
    webOrigins: parseOrigins(
      envString(env, "WEB_ORIGINS", `http://localhost:${DEFAULT_WEB_PORT},http://127.0.0.1:${DEFAULT_WEB_PORT}`),
    ),
    pagesUrl: parsePagesUrl(envString(env, "PAGES_URL", "")),
    staleAfterMs: staleAfterSec * 1000,
    // A reader that leaves this many blocks unread on purpose would be called behind for ever.
    behindBlocks: envInt(env, "BEHIND_BLOCKS", network.reader.behindBlocks, { min: settleBlocks + 1, max: 100_000 }),
    watchEveryMs: envInt(env, "WATCH_SEC", Math.min(5, longestWatchSec), { min: 1, max: longestWatchSec }) * 1000,
    alertAfterMs: envInt(env, "ALERT_AFTER_SEC", 15, { min: 0, max: 3_600 }) * 1000,
    maxListeners: envInt(env, "MAX_LISTENERS", 200, { min: 1, max: 10_000 }),
    maxConnectionsPerAddress: envInt(env, "MAX_CONNECTIONS_PER_ADDRESS", 20, { min: 0, max: 10_000 }),
    maxListenersPerVisitor: envInt(env, "MAX_LISTENERS_PER_VISITOR", 6, { min: 0, max: 10_000 }),
    maxRequestsPerMinute: envInt(env, "MAX_REQUESTS_PER_MINUTE", 300, { min: 0, max: 100_000 }),
    clientAddressHeader: parseHeaderName(envString(env, "CLIENT_ADDRESS_HEADER", "")),
    trustedProxies: parseTrustedProxies(envString(env, "TRUSTED_PROXIES", "")),
  };
}
