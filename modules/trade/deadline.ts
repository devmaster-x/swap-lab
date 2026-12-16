/** The time limit signed with a trade. */

import { DEADLINE_SECONDS } from "../../consts/trade.ts";

/**
 * Block and clock times are in seconds. A chain that makes blocks only when something happens can show an old
 * newest block, so there the later of the two times counts. Elsewhere only the chain's time counts: a clock
 * set wrong on the visitor's computer must not stretch the limit.
 */
export function tradeDeadline(blockTime: bigint, clockTime: bigint, blocksOnDemand: boolean): bigint {
  const now = blocksOnDemand && clockTime > blockTime ? clockTime : blockTime;
  return now + DEADLINE_SECONDS;
}
