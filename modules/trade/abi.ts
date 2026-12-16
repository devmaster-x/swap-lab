/** The pool's interface together with the errors its tokens raise during a trade, so both can be read. */

import { poolAbi, tokenAbi } from "../../consts/abi.ts";

export const TRADE_ABI = [...poolAbi, ...tokenAbi.filter((item) => item.type === "error")] as const;
