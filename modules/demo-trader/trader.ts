/**
 * One step of the demo trader: read, decide, and send at most one claim or trade. It signs only after the
 * node has shown that it is on the network of the deployment.
 */

import { maxUint256, type Account, type Address, type Chain, type Hash, type PublicClient, type Transport, type WalletClient } from "viem";
import { faucetAbi, poolAbi, tokenAbi } from "../../consts/abi.ts";
import { DEMO_SLIPPAGE_BPS, type TraderSizes } from "../../consts/demo-trader.ts";
import type { Deployment } from "../../consts/deployment.ts";
import { BASE_SYMBOL, QUOTE_SYMBOL, TOKEN_DECIMALS } from "../../consts/tokens.ts";
import { formatUnitsFixed } from "../../utils/format.ts";
import type { Logger } from "../../utils/logger.ts";
import { tradeDeadline } from "../trade/deadline.ts";
import { TRADE_ABI } from "../trade/abi.ts";
import { minimumReceived } from "../trade/quote.ts";
import { readRefusal } from "../trade/refusal.ts";
import { planTrade } from "./plan.ts";

/** The longest one transaction is waited for. */
const CONFIRM_LIMIT_MS = 120_000;

export class TraderError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "TraderError";
    this.code = code;
  }
}

export interface TraderDeps {
  client: PublicClient;
  wallet: WalletClient<Transport, Chain, Account>;
  deployment: Deployment;
  /** True where blocks are made only when something happens. */
  blocksOnDemand: boolean;
  sizes: TraderSizes;
  log: Logger;
  random(): number;
  now(): number;
}

export type StepOutcome = "traded" | "claimed" | "waited";

export async function traderStep(deps: TraderDeps): Promise<StepOutcome> {
  const { client, wallet, deployment, log } = deps;
  const { account } = wallet;
  const chainId = await client.getChainId();
  if (chainId !== deployment.chainId) {
    throw new TraderError(
      "TRADER_WRONG_CHAIN",
      `the node is on chain ${chainId}, the deployment is on ${deployment.chainId}: nothing is signed`,
    );
  }
  if ((await client.getBalance({ address: account.address })) === 0n) {
    // A failure, not a wait: the run counts them, and says so as an error when the wallet stays empty.
    throw new TraderError("TRADER_NO_GAS", `the wallet ${account.address} has no test ETH to pay the network fee`);
  }

  const pool = { address: deployment.pool, abi: poolAbi } as const;
  const faucet = { address: deployment.faucet, abi: faucetAbi } as const;
  const [paused, baseToken, quoteToken, baseReserve, quoteReserve, maxTradeBps] = await Promise.all([
    client.readContract({ ...pool, functionName: "paused" }),
    client.readContract({ ...pool, functionName: "baseToken" }),
    client.readContract({ ...pool, functionName: "quoteToken" }),
    client.readContract({ ...pool, functionName: "baseReserve" }),
    client.readContract({ ...pool, functionName: "quoteReserve" }),
    client.readContract({ ...pool, functionName: "maxTradeBps" }),
  ]);
  const balance = (token: Address) =>
    client.readContract({ address: token, abi: tokenAbi, functionName: "balanceOf", args: [account.address] });
  const [baseBalance, quoteBalance] = await Promise.all([balance(baseToken), balance(quoteToken)]);
  const canClaim = await client.simulateContract({ ...faucet, account, functionName: "claim" }).then(
    () => true,
    (err: unknown) => {
      // Only the faucet's own refusal means "not now"; anything else is a failure.
      if (readRefusal(err).kind === "contract") return false;
      throw err;
    },
  );

  const situation = { paused, baseReserve, quoteReserve, maxTradeBps, baseBalance, quoteBalance, canClaim };
  const plan = planTrade(situation, deps.sizes, deps.random);
  if (plan.kind === "wait") {
    log.info("no trade this time", { code: "TRADER_WAITS", reason: plan.reason });
    return "waited";
  }

  const confirm = async (hash: Hash): Promise<void> => {
    const receipt = await client.waitForTransactionReceipt({ hash, timeout: CONFIRM_LIMIT_MS });
    if (receipt.status !== "success") throw new TraderError("TRADER_REFUSED", `the network refused transaction ${hash}`);
  };

  if (plan.kind === "claim") {
    const { request } = await client.simulateContract({ ...faucet, account, functionName: "claim" });
    const hash = await wallet.writeContract(request);
    await confirm(hash);
    log.info("test tokens claimed", { hash });
    return "claimed";
  }

  const { side, amountIn } = plan;
  const tokenIn = side === "buy" ? quoteToken : baseToken;
  const token = { address: tokenIn, abi: tokenAbi } as const;
  const allowed = await client.readContract({ ...token, functionName: "allowance", args: [account.address, deployment.pool] });
  if (allowed < amountIn) {
    // Its own wallet holds only test tokens, so it allows the pool once and for all.
    const approval = { ...token, account, functionName: "approve", args: [deployment.pool, maxUint256] } as const;
    const { request } = await client.simulateContract(approval);
    await confirm(await wallet.writeContract(request));
  }
  const amountOut = await client.readContract({ ...pool, functionName: "getAmountOut", args: [tokenIn, amountIn] });
  const block = await client.getBlock();
  const clock = BigInt(Math.floor(deps.now() / 1000));
  const { request } = await client.simulateContract({
    account,
    address: deployment.pool,
    abi: TRADE_ABI,
    functionName: "swap",
    args: [
      tokenIn,
      amountIn,
      minimumReceived(amountOut, DEMO_SLIPPAGE_BPS),
      tradeDeadline(block.timestamp, clock, deps.blocksOnDemand),
    ],
  });
  const hash = await wallet.writeContract(request);
  await confirm(hash);
  const paid = `${formatUnitsFixed(amountIn, TOKEN_DECIMALS, 2)} ${side === "buy" ? QUOTE_SYMBOL : BASE_SYMBOL}`;
  log.info("demo trade made", { side, paid, hash });
  return "traded";
}
