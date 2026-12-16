"use client";

import { useState } from "react";
import { useAccount } from "wagmi";
import { BASE_SYMBOL, TOKEN_DECIMALS } from "../../consts/tokens.ts";
import type { TradesView } from "../../modules/api/types.ts";
import { formatNumber, formatTime, formatUnitsFixed, shortHex } from "../../utils/format.ts";
import { useApi } from "../api.ts";
import { TraderTag } from "../trader-tag.tsx";
import { TxLink } from "../tx-link.tsx";

const ROWS = 15;

export function TradesTable() {
  const { address } = useAccount();
  const [ownOnly, setOwnOnly] = useState(false);
  const mine = ownOnly && address !== undefined;
  const { data, error, dataUpdatedAt } = useApi<TradesView>(
    `/api/trades?limit=${ROWS}${mine ? `&trader=${address}` : ""}`,
  );
  const trades = data?.trades ?? [];
  const own = (trader: string): boolean => trader.toLowerCase() === address?.toLowerCase();

  return (
    <section className="card" aria-labelledby="trades-title">
      <div className="row">
        <h2 id="trades-title">{mine ? "My trades" : "Recent trades"}</h2>
        {address === undefined ? null : (
          <div className="segment" role="group" aria-label="Which trades">
            <button type="button" aria-pressed={!mine} onClick={() => setOwnOnly(false)}>
              All
            </button>
            <button type="button" aria-pressed={mine} onClick={() => setOwnOnly(true)}>
              Mine
            </button>
          </div>
        )}
      </div>
      {trades.length === 0 ? (
        <p className="empty">
          {data === undefined
            ? error === null
              ? "Loading trades…"
              : "Trades cannot be shown now."
            : mine
              ? "This wallet has not traded yet."
              : "No trades yet."}
        </p>
      ) : (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">Time</th>
                <th scope="col">Side</th>
                <th scope="col" className="num">{BASE_SYMBOL}</th>
                <th scope="col" className="num">Price</th>
                <th scope="col" className="narrow-hide">Trader</th>
                <th scope="col">Transaction</th>
              </tr>
            </thead>
            <tbody>
              {trades.map((trade) => {
                const yours = own(trade.trader);
                return (
                  <tr key={`${trade.blockNumber}:${trade.logIndex}`}>
                    <td>{formatTime(trade.timestampMs, dataUpdatedAt)}</td>
                    <td>
                      <span className={`side ${trade.side}`}>
                        <i aria-hidden="true">{trade.side === "buy" ? "▲" : "▼"}</i>
                        {trade.side === "buy" ? "Buy" : "Sell"}
                      </span>
                      <TraderTag bot={trade.bot} own={yours} narrow />
                    </td>
                    <td className="num">{formatUnitsFixed(BigInt(trade.baseAmount), TOKEN_DECIMALS, 2)}</td>
                    <td className="num">{formatNumber(trade.price, 4)}</td>
                    <td title={trade.trader} className="narrow-hide">
                      {trade.bot || yours ? <TraderTag bot={trade.bot} own={yours} /> : shortHex(trade.trader)}
                    </td>
                    <td>
                      <TxLink hash={trade.txHash} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
