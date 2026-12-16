/** Starts the chain reader. */

import { loadConfig, PROJECT_ROOT } from "../consts/config.ts";
import { loadDeployment } from "../consts/deployment.ts";
import { connect, runReader } from "../modules/reader/service.ts";
import { createViemChain } from "../modules/reader/viem-chain.ts";
import { bindDeployment, MIGRATIONS_DIR } from "../modules/storage/repository.ts";
import { openDb, runMigrations } from "../utils/db.ts";
import { loadDotEnv } from "../utils/env.ts";
import { safeError } from "../utils/errors.ts";
import { createLogger } from "../utils/logger.ts";
import { runUntilSignal } from "../utils/signals.ts";

const SERVICE = "chain-reader";

async function main(): Promise<void> {
  loadDotEnv(PROJECT_ROOT);
  const config = loadConfig(process.env);
  const log = createLogger(SERVICE, { level: config.logLevel, file: { dir: config.logDir } });
  const secrets = [config.rpcUrl];
  try {
    const deployment = loadDeployment(config.deploymentFile, config.network.chainId);
    const db = openDb(config.dbPath);
    runMigrations(db, MIGRATIONS_DIR, log);
    const chain = createViemChain(config.rpcUrl, deployment);

    await runUntilSignal(log, async (stop) => {
      const service = { log, pollMs: config.pollMs, secrets };
      const verified = await connect(chain, deployment, service, stop);
      if (verified === null) return db.close();
      bindDeployment(db, verified);
      log.info("starting", { network: config.network.name, pool: deployment.pool, startBlock: deployment.startBlock });
      await runReader(
        {
          ...service,
          db,
          chain,
          startBlock: deployment.startBlock,
          quoteToken: verified.quoteToken,
          maxBlockRange: config.maxBlockRange,
          settleBlocks: config.settleBlocks,
          checkpointsKept: config.checkpointsKept,
          now: Date.now,
        },
        stop,
      );
      db.close();
    });
  } catch (err) {
    fail(log, err, secrets);
  }
}

function fail(log: ReturnType<typeof createLogger>, err: unknown, secrets: string[] = []): void {
  const code = (err as { code?: unknown }).code;
  log.error("fatal", { code: typeof code === "string" ? code : "FATAL", error: safeError(err, secrets) });
  process.exitCode = 1;
}

main().catch((err: unknown) => fail(createLogger(SERVICE), err));
