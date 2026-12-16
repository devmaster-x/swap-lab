"use client";

import { useState } from "react";
import { DEFAULT_RANGE, RANGE_KEYS, RANGES, type RangeKey } from "../../consts/ranges.ts";
import { BASE_SYMBOL, QUOTE_SYMBOL } from "../../consts/tokens.ts";
import type { MarketView } from "../../modules/api/types.ts";
import { botShare } from "../../modules/market/describe.ts";
import { formatNumber, formatPercent } from "../../utils/format.ts";
import { useApi } from "../api.ts";
import { DataBanner } from "../data-banner.tsx";
import { Tile } from "../tile.tsx";
import { TradePanel } from "../trade/trade-panel.tsx";
import { PriceChart } from "./price-chart.tsx";
import { TradesTable } from "./trades-table.tsx";

function ChangeValue({ change }: { change: number | null }) {
  if (change === null) return <>–</>;
  const up = change >= 0;
  return (
    <span className={up ? "up" : "down"}>
      <span aria-hidden="true">{up ? "▲" : "▼"} </span>
      {up ? "+" : ""}
      {formatPercent(change)}
    </span>
  );
}

export function MarketPage() {
  const [range, setRange] = useState<RangeKey>(DEFAULT_RANGE);
  const { data, error } = useApi<MarketView>(`/api/market?range=${range}`, { keep: true });
  // The labels follow the data shown, which can still be the previous range's for a moment.
  const rangeName = RANGES[data?.range ?? range].name;
  const price = data?.price ?? null;
  const poolValue = data?.poolValue ?? null;
  const byBot = data === undefined ? null : botShare(data.volume, data.botVolume);

  return (
    <>
      <h1 className="hidden-label">Trade {BASE_SYMBOL} for {QUOTE_SYMBOL}</h1>
      <DataBanner health={data?.health} pool={data?.pool} error={error} />
      <div className="tiles">
        <Tile label={`Demo price, 1 ${BASE_SYMBOL}`} note={`${QUOTE_SYMBOL}, from this pool only`}>
          {price === null ? "–" : formatNumber(price, 4)}
        </Tile>
        <Tile label="Change, selected range" note={rangeName}>
          <ChangeValue change={data?.change ?? null} />
        </Tile>
        <Tile label="Volume, selected range" note={byBot === null ? QUOTE_SYMBOL : `${QUOTE_SYMBOL}, ${byBot}`}>
          {data === undefined ? "–" : formatNumber(data.volume, 0)}
        </Tile>
        <Tile label="Pool size" note={`${QUOTE_SYMBOL} value`}>
          {poolValue === null ? "–" : formatNumber(poolValue, 0)}
        </Tile>
      </div>
      <div className="trade">
        <section className="card" aria-labelledby="chart-title">
          <div className="row">
            <h2 id="chart-title">
              {BASE_SYMBOL} price in {QUOTE_SYMBOL}
            </h2>
            <div className="segment" role="group" aria-label="Chart range">
              {RANGE_KEYS.map((key) => (
                <button key={key} type="button" aria-pressed={range === key} onClick={() => setRange(key)}>
                  {key}
                </button>
              ))}
            </div>
          </div>
          <PriceChart points={data?.series ?? []} />
          {data !== undefined && data.series.length === 0 ? <p className="empty">No price yet.</p> : null}
          {byBot === null ? null : <p className="help">Price and volume include trades by the demo bot.</p>}
        </section>
        <TradePanel />
      </div>
      <TradesTable />
    </>
  );
}
