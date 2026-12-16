/**
 * The demo trader's own settings. Only its program reads them: no other part ever holds its key.
 */

import { ConfigError, envFlag, envInt, envString, type Env } from "../utils/env.ts";
import { TOKEN_DECIMALS } from "./tokens.ts";

/** A demo trade is refused if it would pay out this much less than just read, in hundredths of a percent. */
export const DEMO_SLIPPAGE_BPS = 100n;

export interface TraderSizes {
  /** The smallest and largest trade, in smallest units of the quote token. */
  minQuote: bigint;
  maxQuote: bigint;
}

export type TraderSettings =
  | { enabled: false }
  | {
      enabled: true;
      /** A test wallet's key: never logged. */
      key: `0x${string}`;
      /** The usual wait between two trades. */
      everyMs: number;
      sizes: TraderSizes;
    };

const ONE = 10n ** BigInt(TOKEN_DECIMALS);

export function loadTraderSettings(env: Env): TraderSettings {
  if (!envFlag(env, "DEMO_TRADER", true)) return { enabled: false };
  const key = envString(env, "DEMO_TRADER_KEY", "");
  if (key === "") {
    throw new ConfigError(
      "CONFIG_NO_TRADER_KEY",
      "DEMO_TRADER_KEY",
      "DEMO_TRADER_KEY is empty: give the key of a test wallet, or set DEMO_TRADER=false",
    );
  }
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) {
    throw new ConfigError(
      "CONFIG_BAD_TRADER_KEY",
      "DEMO_TRADER_KEY",
      "DEMO_TRADER_KEY must be 0x followed by 64 hexadecimal digits (value not shown)",
    );
  }
  const min = envInt(env, "DEMO_TRADER_MIN_DUSD", 20, { min: 1, max: 100_000 });
  const max = envInt(env, "DEMO_TRADER_MAX_DUSD", 200, { min, max: 100_000 });
  return {
    enabled: true,
    key: key as `0x${string}`,
    everyMs: envInt(env, "DEMO_TRADER_EVERY_SEC", 180, { min: 1, max: 86_400 }) * 1000,
    sizes: { minQuote: BigInt(min) * ONE, maxQuote: BigInt(max) * ONE },
  };
}
