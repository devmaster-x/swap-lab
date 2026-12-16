"use client";

import { useConnectModal } from "@rainbow-me/rainbowkit";
import { useId, useState } from "react";
import { parseEventLogs, type TransactionReceipt } from "viem";
import {
  useAccount,
  useBalance,
  usePublicClient,
  useReadContract,
  useReadContracts,
  useSimulateContract,
  useSwitchChain,
  useWriteContract,
} from "wagmi";
import { poolAbi, tokenAbi } from "../../consts/abi.ts";
import { BASE_SYMBOL, QUOTE_SYMBOL, TOKEN_DECIMALS } from "../../consts/tokens.ts";
import { DEADLINE_SECONDS, SLIPPAGE_BPS } from "../../consts/trade.ts";
import { TRADE_ABI } from "../../modules/trade/abi.ts";
import { tradeDeadline } from "../../modules/trade/deadline.ts";
import { nextStep } from "../../modules/trade/next-step.ts";
import { feeAmount, minimumReceived, parseAmount, priceImpact } from "../../modules/trade/quote.ts";
import { readRefusal, refusalMessage } from "../../modules/trade/refusal.ts";
import { formatBps, formatPercent, formatUnitsFixed } from "../../utils/format.ts";
import { REFRESH_MS } from "../api.ts";
import { useSettings } from "../settings.tsx";
import { Faucet } from "./faucet.tsx";
import { StatusMessage } from "./status-message.tsx";
import { usePool } from "./use-pool.ts";
import { busyLabel, useTransaction } from "./use-transaction.ts";

type Side = "buy" | "sell";

const STARTING_AMOUNT: Record<Side, string> = { buy: "250", sell: "100" };
/** A time limit no check can fail on: the real one is set at the moment of signing. */
const NO_DEADLINE = 2n ** 64n;

const show = (units: bigint, places: number): string => formatUnitsFixed(units, TOKEN_DECIMALS, places);

export function TradePanel() {
  const { network, pool: poolAddress } = useSettings();
  const { address, chainId, isConnected } = useAccount();
  const { openConnectModal } = useConnectModal();
  const { switchChain, isError: switchFailed } = useSwitchChain();
  const publicClient = usePublicClient({ chainId: network.chainId });
  const { writeContractAsync } = useWriteContract();
  const amountId = useId();
  const [side, setSide] = useState<Side>("buy");
  const [text, setText] = useState(STARTING_AMOUNT.buy);

  const [paySymbol, getSymbol] = side === "buy" ? [QUOTE_SYMBOL, BASE_SYMBOL] : [BASE_SYMBOL, QUOTE_SYMBOL];
  const transaction = useTransaction(paySymbol);
  const { pool, unreachable: poolUnreachable } = usePool();
  const tokenIn = side === "buy" ? pool?.quoteToken : pool?.baseToken;
  const tokenOut = side === "buy" ? pool?.baseToken : pool?.quoteToken;
  const reserveIn = side === "buy" ? pool?.quoteReserve : pool?.baseReserve;
  const amount = parseAmount(text, TOKEN_DECIMALS);
  const value = "value" in amount ? amount.value : undefined;
  const context = (nowMs: number) => ({ paySymbol, nowMs });

  const quote = useReadContract({
    address: poolAddress,
    abi: poolAbi,
    chainId: network.chainId,
    functionName: "getAmountOut",
    args: tokenIn === undefined || value === undefined ? undefined : [tokenIn, value],
    query: { enabled: tokenIn !== undefined && value !== undefined, refetchInterval: REFRESH_MS, retry: false },
  });
  const quoteRefusal = quote.isError ? readRefusal(quote.error) : null;
  const amountOut = quote.isError ? undefined : quote.data;
  const minimum = amountOut === undefined ? undefined : minimumReceived(amountOut, SLIPPAGE_BPS);
  let sizeProblem: string | null | undefined = amountOut === undefined ? undefined : null;
  if (quoteRefusal?.kind === "contract") sizeProblem = refusalMessage(quoteRefusal, context(quote.errorUpdatedAt));

  const connectedHere = isConnected && chainId === network.chainId;
  const token = { abi: tokenAbi, chainId: network.chainId } as const;
  const wallet = useReadContracts({
    allowFailure: false,
    contracts:
      tokenIn === undefined || tokenOut === undefined || address === undefined
        ? []
        : [
            { ...token, address: tokenIn, functionName: "balanceOf", args: [address] },
            { ...token, address: tokenOut, functionName: "balanceOf", args: [address] },
            { ...token, address: tokenIn, functionName: "allowance", args: [address, poolAddress] },
          ],
    query: { enabled: connectedHere && tokenIn !== undefined, refetchInterval: REFRESH_MS },
  });
  const [balance, otherBalance, allowance] = (wallet.data ?? []) as Array<bigint | undefined>;
  const gas = useBalance({
    address,
    chainId: network.chainId,
    query: { enabled: connectedHere, refetchInterval: REFRESH_MS },
  });

  const canCheck =
    connectedHere && value !== undefined && minimum !== undefined && pool?.paused === false &&
    balance !== undefined && balance >= value && allowance !== undefined && allowance >= value;
  const check = useSimulateContract({
    address: poolAddress,
    abi: TRADE_ABI,
    chainId: network.chainId,
    functionName: "swap",
    args: canCheck ? [tokenIn!, value, minimum, NO_DEADLINE] : undefined,
    account: address,
    // Asked again by itself, so one failed question does not leave the button blocked.
    query: { enabled: canCheck, retry: false, refetchInterval: REFRESH_MS },
  });
  let tradeProblem: string | null | undefined = check.data === undefined ? undefined : null;
  if (check.isError) tradeProblem = refusalMessage(readRefusal(check.error), context(check.errorUpdatedAt));

  const step = nextStep({
    side,
    paySymbol,
    networkName: network.name,
    amount,
    connected: isConnected,
    rightNetwork: chainId === network.chainId,
    switchFailed,
    paused: pool?.paused,
    sizeProblem,
    balance,
    otherBalance,
    gas: gas.data?.value,
    allowance,
    tradeProblem,
    unreachable: poolUnreachable || wallet.isError || gas.isError || quoteRefusal?.kind === "other",
  });

  function approve(): void {
    void transaction.run(
      async () => {
        const { request } = await publicClient!.simulateContract({
          account: address!,
          address: tokenIn!,
          abi: tokenAbi,
          functionName: "approve",
          args: [poolAddress, value!],
        });
        // With the network named, nothing is sent if the wallet has moved to another one.
        return writeContractAsync({ ...request, chainId: network.chainId });
      },
      () => `The pool may now take ${show(value!, 2)} ${paySymbol}. Press the button again to trade.`,
    );
  }

  function trade(): void {
    // The amount and minimum on screen are the ones signed.
    const shown = { tokenIn: tokenIn!, amountIn: value!, minimum: minimum! };
    void transaction.run(
      async () => {
        const block = await publicClient!.getBlock();
        const clock = BigInt(Math.floor(Date.now() / 1000));
        const deadline = tradeDeadline(block.timestamp, clock, network.longestQuietMs === null);
        const { request } = await publicClient!.simulateContract({
          account: address!,
          address: poolAddress,
          abi: TRADE_ABI,
          functionName: "swap",
          args: [shown.tokenIn, shown.amountIn, shown.minimum, deadline],
        });
        return writeContractAsync({ ...request, chainId: network.chainId });
      },
      (receipt: TransactionReceipt) => {
        const [swap] = parseEventLogs({ abi: poolAbi, logs: receipt.logs, eventName: "Swap" });
        return swap === undefined
          ? "Trade confirmed."
          : `Trade confirmed: you received ${show(swap.args.amountOut, 4)} ${getSymbol}.`;
      },
    );
  }

  const actions = {
    connect: () => openConnectModal?.(),
    switch: () => switchChain({ chainId: network.chainId }),
    approve,
    swap: trade,
    none: () => {},
  };

  function choose(next: Side): void {
    setSide(next);
    setText(STARTING_AMOUNT[next]);
    transaction.reset();
  }

  const known = value !== undefined && amountOut !== undefined;
  const maximum =
    pool === undefined || reserveIn === undefined ? undefined : (reserveIn * pool.maxTradeBps) / 10_000n;

  return (
    <section className="card swap" aria-labelledby={`${amountId}-title`}>
      <div className="row">
        <h2 id={`${amountId}-title`}>Trade</h2>
        <div className="segment" role="group" aria-label="Direction">
          {(["buy", "sell"] as const).map((option) => (
            <button key={option} type="button" aria-pressed={side === option} disabled={transaction.busy}
              onClick={() => choose(option)}>
              {option === "buy" ? "Buy" : "Sell"} {BASE_SYMBOL}
            </button>
          ))}
        </div>
      </div>

      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (step.enabled && !transaction.busy) actions[step.action]();
        }}
      >
        <label htmlFor={amountId}>
          You pay{balance === undefined || !connectedHere ? "" : ` · balance ${show(balance, 2)} ${paySymbol}`}
        </label>
        <div className="field">
          <input id={amountId} inputMode="decimal" autoComplete="off" value={text} readOnly={transaction.busy}
            onChange={(event) => {
              setText(event.target.value);
              transaction.reset();
            }}
          />
          <span className="token">{paySymbol}</span>
        </div>
        <label htmlFor={`${amountId}-out`}>You receive, estimated</label>
        <div className="field">
          <output id={`${amountId}-out`} htmlFor={amountId}>
            {known ? show(amountOut, 4) : "–"}
          </output>
          <span className="token">{getSymbol}</span>
        </div>
        <dl>
          <dt>Price impact</dt>
          <dd>
            {known && reserveIn !== undefined && pool !== undefined
              ? formatPercent(priceImpact(value, reserveIn, pool.feeBps))
              : "–"}
          </dd>
          <dt>Pool fee{pool === undefined ? "" : `, ${formatPercent(Number(pool.feeBps) / 10_000, 1)}`}</dt>
          <dd>{known && pool !== undefined ? `${show(feeAmount(value, pool.feeBps), 4)} ${paySymbol}` : "–"}</dd>
          <dt>Minimum received, {formatPercent(Number(SLIPPAGE_BPS) / 10_000, 1)} slippage</dt>
          <dd>{minimum === undefined || !known ? "–" : `${show(minimum, 4)} ${getSymbol}`}</dd>
          <dt>
            Largest trade allowed
            {pool === undefined ? "" : `, ${formatBps(pool.maxTradeBps)} of the pool`}
          </dt>
          <dd>{maximum === undefined ? "–" : `${show(maximum, 2)} ${paySymbol}`}</dd>
          <dt>Expires if not confirmed in</dt>
          <dd>{String(DEADLINE_SECONDS / 60n)} minutes</dd>
        </dl>
        <button type="submit" className="primary" disabled={!step.enabled || transaction.busy}>
          {busyLabel(transaction.state) ?? step.label}
        </button>
      </form>
      <StatusMessage transaction={transaction.state} hint={step.message} />
      <Faucet />
    </section>
  );
}
