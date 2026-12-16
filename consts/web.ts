/**
 * What the web pages are told when a page is served. Everything here reaches the visitor's browser, so it
 * holds no secret: the server's node address (`RPC_URL`) is never used.
 */

import path from "node:path";
import { ConfigError, envFlag, envInt, envString, type Env } from "../utils/env.ts";
import { isWebAddress } from "../utils/url.ts";
import { deploymentFile, loadDeployment, type Deployment } from "./deployment.ts";
import { findNetwork, type Network } from "./networks.ts";
import { DEFAULT_API_PORT } from "./ports.ts";

export interface WebSettings {
  network: Network;
  /** The node address the browser reads from. Public. */
  rpcUrl: string;
  /** Where the data service is; empty when it is at the pages' own address. */
  apiUrl: string;
  pool: Deployment["pool"];
  faucet: Deployment["faucet"];
  /** Needed only to offer wallets on a phone by QR code; null offers browser wallets only. */
  walletConnectId: string | null;
  /** The trade history was made by a script, and the pages must say so. */
  sampleData: boolean;
}

/** As `WEB_API_URL`: the data service is reached at the pages' own address. */
export const SAME_ADDRESS = "/";

function publicAddress(env: Env, key: string, fallback: string): string {
  const value = envString(env, key, fallback);
  if (!isWebAddress(value)) {
    throw new ConfigError("CONFIG_BAD_ADDRESS", key, `${key} must be an http or https address, got "${value}"`);
  }
  return value.replace(/\/+$/, "");
}

/** `root` is the project's folder: the web framework's built files do not know where they came from. */
export function loadWebSettings(env: Env, root: string): WebSettings {
  const chainId = envInt(env, "CHAIN_ID", 31_337, { min: 1, max: Number.MAX_SAFE_INTEGER });
  const network = findNetwork(chainId);
  if (network === null) {
    throw new ConfigError("CONFIG_UNKNOWN_CHAIN", "CHAIN_ID", `CHAIN_ID ${chainId} is not a known test network`);
  }
  const file = path.resolve(root, envString(env, "DEPLOYMENT_FILE", deploymentFile(root, chainId)));
  const { pool, faucet } = loadDeployment(file, chainId);
  return {
    network,
    rpcUrl: publicAddress(env, "WEB_RPC_URL", network.rpcUrl),
    apiUrl:
      envString(env, "WEB_API_URL", "") === SAME_ADDRESS
        ? ""
        : publicAddress(env, "WEB_API_URL", `http://127.0.0.1:${DEFAULT_API_PORT}`),
    pool,
    faucet,
    walletConnectId: envString(env, "WALLETCONNECT_PROJECT_ID", "") || null,
    sampleData: envFlag(env, "SAMPLE_DATA", false),
  };
}
