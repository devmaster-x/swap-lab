/** What each contract event means, in plain words. */

import { BASE_SYMBOL, QUOTE_SYMBOL, TOKEN_DECIMALS } from "../../consts/tokens.ts";
import { formatBps, formatUnitsFixed, shortHex } from "../../utils/format.ts";

export interface EventText {
  title: string;
  detail: string;
}

type Args = Record<string, string>;

const NOBODY = /^0x0{40}$/i;

const tokens = (value: string | undefined, symbol: string): string =>
  `${formatUnitsFixed(BigInt(value ?? "0"), TOKEN_DECIMALS, 2)} ${symbol}`;

const bps = (value: string | undefined): string => formatBps(Number(value ?? "0"));

const both = (args: Args): string =>
  `${tokens(args.baseAmount, BASE_SYMBOL)} and ${tokens(args.quoteAmount, QUOTE_SYMBOL)}`;

const DESCRIPTIONS: Record<string, (args: Args, quoteToken: string) => EventText> = {
  Swap: (args, quoteToken) => {
    const buy = args.tokenIn?.toLowerCase() === quoteToken.toLowerCase();
    const base = tokens(buy ? args.amountOut : args.amountIn, BASE_SYMBOL);
    const quote = tokens(buy ? args.amountIn : args.amountOut, QUOTE_SYMBOL);
    return { title: "Trade", detail: `${buy ? "Bought" : "Sold"} ${base} for ${quote}` };
  },
  Claimed: (args) => ({ title: "Test tokens claimed", detail: both(args) }),
  LiquidityAdded: (args) => ({ title: "Tokens added to the pool", detail: both(args) }),
  MaxTradeChanged: (args) =>
    args.previousBps === "0"
      ? { title: "Trade limit set", detail: `Largest trade ${bps(args.newBps)} of the pool` }
      : { title: "Trade limit changed", detail: `Largest trade ${bps(args.previousBps)} to ${bps(args.newBps)}` },
  Paused: (args) => ({ title: "Trading paused", detail: `By ${shortHex(args.account ?? "")}` }),
  Unpaused: (args) => ({ title: "Trading resumed", detail: `By ${shortHex(args.account ?? "")}` }),
  OwnershipTransferStarted: (args) => ({
    title: "Owner change started",
    detail: `Offered to ${shortHex(args.newOwner ?? "")}`,
  }),
  OwnershipTransferred: (args) =>
    NOBODY.test(args.previousOwner ?? "")
      ? { title: "Owner set", detail: shortHex(args.newOwner ?? "") }
      : { title: "Owner changed", detail: `Now ${shortHex(args.newOwner ?? "")}` },
};

/** How much of a volume the demo trader made, never rounded up to more than it is. */
export function botShare(volume: number, botVolume: number): string | null {
  if (botVolume <= 0 || volume <= 0) return null;
  const percent = Math.floor((botVolume / volume) * 100);
  return percent < 1 ? "under 1% by the demo bot" : `${Math.min(percent, 100)}% by the demo bot`;
}

export function describeEvent(name: string, args: Args, quoteToken: string): EventText {
  const describe = Object.hasOwn(DESCRIPTIONS, name) ? DESCRIPTIONS[name] : undefined;
  return describe === undefined ? { title: name, detail: "" } : describe(args, quoteToken);
}
