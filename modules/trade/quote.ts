/** The arithmetic of a trade preview. All amounts are in smallest units. */

export type ParsedAmount = { value: bigint } | { problem: "empty" | "invalid" | "too-precise" };

/** Reads a typed amount such as "25.5". Only digits with one optional point are accepted. */
export function parseAmount(text: string, decimals: number): ParsedAmount {
  const raw = text.trim();
  if (raw === "") return { problem: "empty" };
  const parts = /^(\d{0,30})(?:\.(\d*))?$/.exec(raw);
  const whole = parts?.[1] ?? "";
  const fraction = parts?.[2] ?? "";
  if (parts === null || (whole === "" && fraction === "")) return { problem: "invalid" };
  if (fraction.length > decimals) return { problem: "too-precise" };
  return { value: BigInt(whole + fraction.padEnd(decimals, "0")) };
}

/** The least the trade may pay out before it is refused. */
export function minimumReceived(amountOut: bigint, slippageBps: bigint): bigint {
  return (amountOut * (10_000n - slippageBps)) / 10_000n;
}

export function feeAmount(amountIn: bigint, feeBps: bigint): bigint {
  return (amountIn * feeBps) / 10_000n;
}

/** How much worse than the current price this trade's size makes it, as a share. The fee is shown apart. */
export function priceImpact(amountIn: bigint, reserveIn: bigint, feeBps: bigint): number {
  const net = amountIn * (10_000n - feeBps);
  const total = reserveIn * 10_000n + net;
  if (total === 0n) return 0;
  return Number((net * 1_000_000_000n) / total) / 1_000_000_000;
}
