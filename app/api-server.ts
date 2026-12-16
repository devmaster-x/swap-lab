/** Starts the read-only interface. */

import { healthLimits, loadConfig, PROJECT_ROOT } from "../consts/config.ts";
import { createApi } from "../modules/api/server.ts";
import { readerDatabase } from "../modules/storage/ready.ts";
import { loadDotEnv } from "../utils/env.ts";
import { safeError } from "../utils/errors.ts";
import { createLogger, type Logger } from "../utils/logger.ts";
import { runUntilSignal } from "../utils/signals.ts";

const SERVICE = "api";
const LIVE_POLL_MS = 1_000;
const HEARTBEAT_MS = 15_000;

async function main(): Promise<void> {
  loadDotEnv(PROJECT_ROOT);
  const config = loadConfig(process.env);
  const log = createLogger(SERVICE, { level: config.logLevel, file: { dir: config.logDir } });

  const store = readerDatabase(config.dbPath);

  const api = createApi({
    database: store.open,
    chainId: config.network.chainId,
    log,
    now: Date.now,
    allowedOrigins: config.webOrigins,
    limits: healthLimits(config),
    maxListeners: config.maxListeners,
    maxConnectionsPerAddress: config.maxConnectionsPerAddress,
    maxListenersPerVisitor: config.maxListenersPerVisitor,
    maxRequestsPerMinute: config.maxRequestsPerMinute,
    clientAddressHeader: config.clientAddressHeader,
    trustedProxies: config.trustedProxies,
    pagesUrl: config.pagesUrl,
    livePollMs: LIVE_POLL_MS,
    heartbeatMs: HEARTBEAT_MS,
  });
  api.server.on("error", (err) => fail(log, err));
  await runUntilSignal(log, async (stop) => {
    api.server.listen(config.apiPort, config.apiHost, () => {
      const pages = config.pagesUrl?.origin ?? null;
      log.info("listening", { host: config.apiHost, port: config.apiPort, network: config.network.name, pages });
    });
    await new Promise<void>((resolve) => stop.addEventListener("abort", () => resolve(), { once: true }));
    await api.close();
    store.close();
  });
}

function fail(log: Logger, err: unknown): void {
  const code = (err as { code?: unknown }).code;
  log.error("fatal", { code: typeof code === "string" ? code : "FATAL", error: safeError(err) });
  process.exitCode = 1;
}

main().catch((err: unknown) => fail(createLogger(SERVICE), err));
