/**
 * Reads a deployment from the chain and lists what is not as it should be right after deploying.
 * Roles cannot be listed on the chain: only the faucet and the owner are asked about.
 */

import { createPublicClient, http, type Address, type PublicClient } from "viem";
import { faucetAbi, poolAbi, tokenAbi } from "../../consts/abi.ts";
import type { Deployment } from "../../consts/deployment.ts";

/** What the chain says about one of the two tokens. */
export interface TokenFacts {
  faucetHandsOutAnother: boolean;
  faucetCanCreate: boolean;
  ownerCanCreate: boolean;
  ownerCanAllowOthers: boolean;
  poolReserve: bigint;
  poolBalance: bigint;
  ownerBalance: bigint;
}

export interface DeploymentFacts {
  paused: boolean;
  base: TokenFacts;
  quote: TokenFacts;
}

const SIDES = ["base", "quote"] as const;

export function problemsIn(facts: DeploymentFacts): string[] {
  const problems: string[] = [];
  if (facts.paused) problems.push("the pool is paused");
  for (const side of SIDES) {
    const token = facts[side];
    if (token.faucetHandsOutAnother) {
      problems.push(`the faucet hands out another ${side} token than the pool trades`);
    }
    if (!token.faucetCanCreate) problems.push(`the faucet cannot create the ${side} token`);
    if (token.ownerCanCreate) problems.push(`the owner can still create the ${side} token`);
    if (token.ownerCanAllowOthers) problems.push(`the owner can still allow others to create the ${side} token`);
    if (token.poolReserve === 0n) problems.push(`the pool holds no ${side} token`);
    if (token.poolBalance < token.poolReserve) problems.push(`the pool holds less ${side} token than it records`);
    if (token.ownerBalance === 0n) problems.push(`the owner has no ${side} token to repair the price with`);
  }
  return problems;
}

export async function deploymentProblems(rpcUrl: string, deployment: Deployment): Promise<string[]> {
  const client = createPublicClient({ transport: http(rpcUrl) });
  const chainId = await client.getChainId();
  if (chainId !== deployment.chainId) return [`the node is on chain ${chainId}, not ${deployment.chainId}`];
  for (const name of ["pool", "faucet"] as const) {
    if ((await client.getCode({ address: deployment[name] })) === undefined) {
      return [`there is no contract at the ${name} address`];
    }
  }

  return problemsIn(await deploymentFacts(client, deployment));
}

/** What the chain says about the parts of a deployment. */
export async function deploymentFacts(
  client: Pick<PublicClient, "readContract">,
  deployment: Deployment,
): Promise<DeploymentFacts> {
  const pool = { address: deployment.pool, abi: poolAbi } as const;
  const faucet = { address: deployment.faucet, abi: faucetAbi } as const;
  const owner = await client.readContract({ ...pool, functionName: "owner" });

  async function tokenFacts(side: (typeof SIDES)[number]): Promise<TokenFacts> {
    const address: Address = await client.readContract({ ...pool, functionName: `${side}Token` });
    const token = { address, abi: tokenAbi } as const;
    const minter = await client.readContract({ ...token, functionName: "MINTER_ROLE" });
    const admin = await client.readContract({ ...token, functionName: "DEFAULT_ADMIN_ROLE" });
    const has = (role: typeof minter, account: Address) =>
      client.readContract({ ...token, functionName: "hasRole", args: [role, account] });
    const balance = (account: Address) => client.readContract({ ...token, functionName: "balanceOf", args: [account] });
    return {
      faucetHandsOutAnother: (await client.readContract({ ...faucet, functionName: `${side}Token` })) !== address,
      faucetCanCreate: await has(minter, deployment.faucet),
      ownerCanCreate: await has(minter, owner),
      ownerCanAllowOthers: await has(admin, owner),
      poolReserve: await client.readContract({ ...pool, functionName: `${side}Reserve` }),
      poolBalance: await balance(deployment.pool),
      ownerBalance: await balance(owner),
    };
  }

  return {
    paused: await client.readContract({ ...pool, functionName: "paused" }),
    base: await tokenFacts("base"),
    quote: await tokenFacts("quote"),
  };
}
