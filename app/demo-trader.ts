/** Starts the demo trader: small labelled trades from its own test wallet, so the chart moves by itself. */

import { createPublicClient, createWalletClient, defineChain, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { loadConfig, PROJECT_ROOT } from "../consts/config.ts";
import { loadTraderSettings } from "../consts/demo-trader.ts";
import { loadDeployment } from "../consts/deployment.ts";
import { NODE_REQUESTS } from "../consts/programs.ts";
import { registerWhenReady } from "../modules/demo-trader/register.ts";
import { runTrader } from "../modules/demo-trader/run.ts";
import { traderStep } from "../modules/demo-trader/trader.ts";
import { MIGRATIONS_DIR } from "../modules/storage/repository.ts";
import { openDb, runMigrations } from "../utils/db.ts";
import { loadDotEnv } from "../utils/env.ts";
import { safeError } from "../utils/errors.ts";
import { createLogger, type Logger } from "../utils/logger.ts";
import { runUntilSignal } from "../utils/signals.ts";
import { sleep } from "../utils/time.ts";

const SERVICE = "demo-trader";

async function main(): Promise<void> {
  loadDotEnv(PROJECT_ROOT);
  const config = loadConfig(process.env);
  const log = createLogger(SERVICE, { level: config.logLevel, file: { dir: config.logDir } });
  let secrets = [config.rpcUrl];
  try {
    const settings = loadTraderSettings(process.env);
    if (!settings.enabled) return log.info("switched off", { code: "TRADER_OFF" });
    secrets = [...secrets, settings.key, settings.key.slice(2)];
    const account = privateKeyToAccount(settings.key);
    const deployment = loadDeployment(config.deploymentFile, config.network.chainId);

    // The signature names this chain, so a node on any other network refuses the transaction.
    const chain = defineChain({
      id: config.network.chainId,
      name: config.network.name,
      nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
      rpcUrls: { default: { http: [config.rpcUrl] } },
    });
    const transport = http(config.rpcUrl, NODE_REQUESTS);
    const deps = {
      client: createPublicClient({ chain, transport }),
      wallet: createWalletClient({ account, chain, transport }),
      deployment,
      blocksOnDemand: config.network.longestQuietMs === null,
      sizes: settings.sizes,
      log,
      random: Math.random,
      now: Date.now,
    };

    await runUntilSignal(log, async (stop) => {
      // Noted before the first trade, so that no trade of it is ever shown without its label.
      const db = openDb(config.dbPath);
      runMigrations(db, MIGRATIONS_DIR, log);
      const registration = { db, deployment, address: account.address, log, now: Date.now, pause: sleep };
      const noted = await registerWhenReady(registration, stop);
      db.close();
      if (!noted) return;
      log.info("trading", { address: account.address, network: config.network.name, everySec: settings.everyMs / 1000 });
      const run = { step: () => traderStep(deps), log, everyMs: settings.everyMs, secrets, random: Math.random };
      await runTrader(run, stop);
    });
  } catch (err) {
    fail(log, err, secrets);
  }
}

function fail(log: Logger, err: unknown, secrets: string[] = []): void {
  const code = (err as { code?: unknown }).code;
  log.error("fatal", { code: typeof code === "string" ? code : "FATAL", error: safeError(err, secrets) });
  process.exitCode = 1;
}

main().catch((err: unknown) => fail(createLogger(SERVICE), err));
