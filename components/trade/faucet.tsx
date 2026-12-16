"use client";

import { useAccount, useBalance, usePublicClient, useReadContracts, useSimulateContract, useWriteContract } from "wagmi";
import { faucetAbi } from "../../consts/abi.ts";
import { BASE_SYMBOL, QUOTE_SYMBOL, TOKEN_DECIMALS } from "../../consts/tokens.ts";
import { readRefusal, refusalMessage } from "../../modules/trade/refusal.ts";
import { formatUnitsFixed } from "../../utils/format.ts";
import { REFRESH_MS } from "../api.ts";
import { useSettings } from "../settings.tsx";
import { StatusMessage } from "./status-message.tsx";
import { busyLabel, useTransaction } from "./use-transaction.ts";

/** Free test tokens, and where to get the coin that pays network fees. */
export function Faucet() {
  const { network, faucet } = useSettings();
  const { address, chainId } = useAccount();
  const publicClient = usePublicClient({ chainId: network.chainId });
  const { writeContractAsync } = useWriteContract();
  const transaction = useTransaction(QUOTE_SYMBOL);
  const connected = address !== undefined && chainId === network.chainId;
  const contract = { address: faucet, abi: faucetAbi, chainId: network.chainId } as const;

  const amounts = useReadContracts({
    allowFailure: false,
    contracts: [
      { ...contract, functionName: "baseAmount" },
      { ...contract, functionName: "quoteAmount" },
    ],
  });
  const check = useSimulateContract({
    ...contract,
    functionName: "claim",
    account: address,
    query: { enabled: connected, retry: false, refetchInterval: REFRESH_MS },
  });
  const gas = useBalance({ address, chainId: network.chainId, query: { enabled: connected } });
  const noGas = gas.data?.value === 0n;
  const refusal = check.isError
    ? refusalMessage(readRefusal(check.error), { paySymbol: QUOTE_SYMBOL, nowMs: check.errorUpdatedAt })
    : null;

  const given =
    amounts.data === undefined
      ? "Free test tokens"
      : `${formatUnitsFixed(amounts.data[0], TOKEN_DECIMALS, 0)} ${BASE_SYMBOL} and ` +
        `${formatUnitsFixed(amounts.data[1], TOKEN_DECIMALS, 0)} ${QUOTE_SYMBOL}`;

  function claim(): void {
    void transaction.run(
      async () => {
        const { request } = await publicClient!.simulateContract({ ...contract, functionName: "claim", account: address! });
        // With the network named, nothing is sent if the wallet has moved to another one.
        return writeContractAsync({ ...request, chainId: network.chainId });
      },
      () => `${given} are in your wallet.`,
    );
  }

  return (
    <div className="faucet">
      <p className="help">
        {given}, once a day for each wallet.
        {connected
          ? ""
          : address === undefined
            ? " Connect a wallet to claim them."
            : ` Switch your wallet to ${network.name} to claim them.`}
      </p>
      {connected ? (
        <>
          <button type="button" onClick={claim}
            disabled={transaction.busy || noGas || check.data === undefined || check.isError}>
            {busyLabel(transaction.state) ?? "Get test tokens"}
          </button>
          <StatusMessage transaction={transaction.state}
            hint={refusal === null || noGas ? null : { kind: "info", text: refusal }} />
        </>
      ) : null}
      {network.gasFaucetsUrl === null ? null : (
        <p className="help">
          {noGas ? "Your wallet has no test ETH for network fees. " : "Network fees are paid in test ETH. "}
          <a href={network.gasFaucetsUrl} target="_blank" rel="noreferrer">
            Free test ETH faucets
          </a>
        </p>
      )}
    </div>
  );
}
