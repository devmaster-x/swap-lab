/**
 * Notes where a deployment put the contracts, from the record the deploy script leaves.
 * Usage: node scripts/save-deployment.ts <chain id>
 */

import fs from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "../consts/config.ts";
import { deploymentFile, parseDeployment, type Deployment } from "../consts/deployment.ts";
import { findNetwork } from "../consts/networks.ts";

interface Record_ {
  chain?: number;
  transactions?: Array<{ transactionType?: string; contractName?: string; contractAddress?: string; hash?: string }>;
  receipts?: Array<{ transactionHash?: string; blockNumber?: string; status?: string }>;
}

export function deploymentFromRecord(record: Record_, chainId: number): Deployment {
  if (record.chain !== chainId) throw new Error(`the record is for chain ${record.chain}, not ${chainId}`);
  const transactions = record.transactions ?? [];
  const receipts = new Map((record.receipts ?? []).map((r) => [r.transactionHash, r]));
  const unfinished = transactions.filter((t) => receipts.get(t.hash)?.status !== "0x1");
  if (transactions.length === 0 || unfinished.length > 0) {
    throw new Error(`the deployment is not complete: ${unfinished.length} of ${transactions.length} transactions`);
  }
  const created = (name: string): { address: string; block: number } => {
    const found = transactions.filter((t) => t.transactionType === "CREATE" && t.contractName === name);
    const [one] = found;
    if (found.length !== 1 || one?.contractAddress === undefined) {
      throw new Error(`the record must create ${name} exactly once, it does ${found.length} times`);
    }
    return { address: one.contractAddress, block: Number(receipts.get(one.hash)?.blockNumber) };
  };
  const pool = created("SwapPool");
  const faucet = created("Faucet");
  const startBlock = Math.min(pool.block, faucet.block);
  return parseDeployment(
    JSON.stringify({ chainId, pool: pool.address, faucet: faucet.address, startBlock }),
    chainId,
  );
}

export function saveDeployment(chainId: number, target: string, root: string = PROJECT_ROOT): Deployment {
  const source = path.join(root, "broadcast", "Deploy.s.sol", String(chainId), "run-latest.json");
  const deployment = deploymentFromRecord(JSON.parse(fs.readFileSync(source, "utf-8")) as Record_, chainId);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, `${JSON.stringify(deployment, null, 2)}\n`);
  return deployment;
}

if (import.meta.main) {
  const chainId = Number(process.argv[2]);
  if (findNetwork(chainId) === null) {
    process.stderr.write("Usage: node scripts/save-deployment.ts <chain id listed in consts/networks.ts>\n");
    process.exitCode = 2;
  } else {
    const target = deploymentFile(PROJECT_ROOT, chainId);
    saveDeployment(chainId, target);
    process.stdout.write(`written: ${target}\n`);
  }
}
