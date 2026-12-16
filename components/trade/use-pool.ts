"use client";

import { useReadContracts } from "wagmi";
import { poolAbi } from "../../consts/abi.ts";
import { REFRESH_MS } from "../api.ts";
import { useSettings } from "../settings.tsx";

/** What the pool says about itself right now, read from the chain. */
export function usePool() {
  const { network, pool: address } = useSettings();
  const contract = { address, abi: poolAbi, chainId: network.chainId } as const;
  const { data, isError } = useReadContracts({
    allowFailure: false,
    contracts: [
      { ...contract, functionName: "paused" },
      { ...contract, functionName: "baseToken" },
      { ...contract, functionName: "quoteToken" },
      { ...contract, functionName: "baseReserve" },
      { ...contract, functionName: "quoteReserve" },
      { ...contract, functionName: "maxTradeBps" },
      { ...contract, functionName: "FEE_BPS" },
    ],
    query: { refetchInterval: REFRESH_MS },
  });
  if (data === undefined) return { pool: undefined, unreachable: isError };
  const [paused, baseToken, quoteToken, baseReserve, quoteReserve, maxTradeBps, feeBps] = data;
  return {
    pool: { paused, baseToken, quoteToken, baseReserve, quoteReserve, maxTradeBps, feeBps },
    unreachable: isError,
  };
}
