/** Where the contracts of one deployment are. */

import fs from "node:fs";
import path from "node:path";
import { isAddress, type Address } from "viem";
import { ConfigError } from "../utils/env.ts";

export interface Deployment {
  chainId: number;
  pool: Address;
  faucet: Address;
  /** The first block that can hold one of the contracts' events. */
  startBlock: number;
}

const KEY = "DEPLOYMENT_FILE";

/** Where `scripts/save-deployment.ts` writes a deployment, under the project's folder. */
export function deploymentFile(root: string, chainId: number): string {
  return path.join(root, "consts", "deployments", `${chainId}.json`);
}

export function parseDeployment(text: string, chainId: number): Deployment {
  const bad = (reason: string): ConfigError =>
    new ConfigError("CONFIG_BAD_DEPLOYMENT", KEY, `the deployment file ${reason}`);
  let value: Partial<Record<keyof Deployment, unknown>>;
  try {
    value = JSON.parse(text) ?? {};
  } catch {
    throw bad("is not valid JSON");
  }
  const { pool, faucet, startBlock } = value;
  if (value.chainId !== chainId) throw bad(`is for chain ${String(value.chainId)}, not ${chainId}`);
  if (typeof pool !== "string" || !isAddress(pool)) throw bad("has no valid pool address");
  if (typeof faucet !== "string" || !isAddress(faucet)) throw bad("has no valid faucet address");
  if (typeof startBlock !== "number" || !Number.isSafeInteger(startBlock) || startBlock < 0) {
    throw bad("has no valid start block");
  }
  return { chainId, pool, faucet, startBlock };
}

export function loadDeployment(file: string, chainId: number): Deployment {
  if (!fs.existsSync(file)) {
    throw new ConfigError(
      "CONFIG_NO_DEPLOYMENT",
      KEY,
      `no deployment file at ${file}; deploy the contracts, then run scripts/save-deployment.ts`,
    );
  }
  return parseDeployment(fs.readFileSync(file, "utf-8"), chainId);
}
