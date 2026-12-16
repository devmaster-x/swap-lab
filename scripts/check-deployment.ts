/** Checks a new deployment on its chain. Settings: `CHAIN_ID`, `RPC_URL`, `DEPLOYMENT_FILE`. */

import { loadConfig, PROJECT_ROOT } from "../consts/config.ts";
import { loadDeployment } from "../consts/deployment.ts";
import { deploymentProblems } from "../modules/deployment/check.ts";
import { loadDotEnv } from "../utils/env.ts";
import { safeError } from "../utils/errors.ts";

async function main(): Promise<void> {
  loadDotEnv(PROJECT_ROOT);
  const config = loadConfig(process.env);
  try {
    const deployment = loadDeployment(config.deploymentFile, config.network.chainId);
    const problems = await deploymentProblems(config.rpcUrl, deployment);
    for (const problem of problems) process.stdout.write(`PROBLEM: ${problem}\n`);
    if (problems.length === 0) process.stdout.write("the deployment is as expected\n");
    else process.exitCode = 1;
  } catch (err) {
    process.stderr.write(`${safeError(err, [config.rpcUrl])}\n`);
    process.exitCode = 1;
  }
}

await main();
