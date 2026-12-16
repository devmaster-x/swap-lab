"use client";

import {
  AreaSeries,
  ColorType,
  createChart,
  HistogramSeries,
  type IChartApi,
  type ISeriesApi,
  type TickMarkType,
  type Time,
} from "lightweight-charts";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { QUOTE_SYMBOL } from "../../consts/tokens.ts";
import type { SeriesPoint } from "../../modules/market/market.ts";
import { chartAxis, type ChartAxis } from "../../utils/chart-axis.ts";
import { formatNumber, formatTime } from "../../utils/format.ts";

/** The rows of the table that shows the chart's newest values. */
const TABLE_ROWS = 12;

interface Drawn {
  chart: IChartApi;
  price: ISeriesApi<"Area">;
  volume: ISeriesApi<"Histogram">;
}

function colours({ chart, price, volume }: Drawn): void {
  const style = getComputedStyle(document.documentElement);
  const of = (name: string): string => style.getPropertyValue(name).trim();
  chart.applyOptions({
    layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: of("--muted") },
    grid: { vertLines: { visible: false }, horzLines: { color: of("--grid") } },
  });
  price.applyOptions({ lineColor: of("--series"), topColor: `${of("--series")}2e`, bottomColor: `${of("--series")}08` });
  volume.applyOptions({ color: `${of("--series")}80` });
}

/** `axis` is asked at each use, since the chart keeps these functions while its values change. */
function draw(element: HTMLElement, axis: () => ChartAxis): Drawn {
  const chart = createChart(element, {
    autoSize: true,
    // The credit the library asks for is written under the chart, where it covers no values.
    layout: { attributionLogo: false },
    rightPriceScale: { borderVisible: false },
    localization: { timeFormatter: (time: Time) => axis().label(time) },
    // The library's third argument is a locale, not a time zone, so it is not passed on.
    timeScale: {
      borderVisible: false,
      timeVisible: true,
      secondsVisible: false,
      tickMarkFormatter: (time: Time, kind: TickMarkType) => axis().label(time, kind),
    },
    handleScroll: false,
    handleScale: false,
  });
  const price = chart.addSeries(AreaSeries, {
    lineWidth: 2,
    priceFormat: { type: "price", precision: 4, minMove: 0.0001 },
    priceLineVisible: false,
  });
  const volume = chart.addSeries(
    HistogramSeries,
    { priceFormat: { type: "volume" }, priceLineVisible: false, lastValueVisible: false },
    1,
  );
  chart.panes()[1]?.setHeight(70);
  const drawn = { chart, price, volume };
  colours(drawn);
  return drawn;
}

export function PriceChart({ points }: { points: SeriesPoint[] }) {
  const container = useRef<HTMLDivElement>(null);
  const drawn = useRef<Drawn | null>(null);
  // The chart's time is the visitor's clock written as UTC, so the pointer and the keys name the values by it.
  const axis = useMemo(() => chartAxis(points.map((point) => point.timeMs)), [points]);
  const latest = useRef(axis);
  const [picked, setPicked] = useState<number | null>(null);

  useEffect(() => {
    const element = container.current;
    if (element === null) return;
    const current = draw(element, () => latest.current);
    drawn.current = current;
    current.chart.subscribeCrosshairMove(({ time }) => {
      if (time === undefined) return setPicked(null);
      const found = latest.current.indexOf(time);
      setPicked(found < 0 ? null : found);
    });
    const scheme = window.matchMedia("(prefers-color-scheme: light)");
    const recolour = (): void => colours(current);
    scheme.addEventListener("change", recolour);
    return () => {
      scheme.removeEventListener("change", recolour);
      drawn.current = null;
      current.chart.remove();
    };
  }, []);

  useEffect(() => {
    latest.current = axis;
    const current = drawn.current;
    if (current === null) return;
    current.price.setData(points.map((p, place) => ({ time: axis.times[place]!, value: p.price })));
    current.volume.setData(points.map((p, place) => ({ time: axis.times[place]!, value: p.volume })));
    current.chart.timeScale().fitContent();
  }, [points, axis]);

  /** Left and right arrows read the values one by one. */
  function onKeyDown(event: KeyboardEvent): void {
    const move = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    const current = drawn.current;
    if (move === undefined || current === null || points.length === 0) return;
    event.preventDefault();
    const next = Math.max(0, Math.min(points.length - 1, (picked ?? points.length - 1) + move));
    const point = points[next]!;
    current.chart.setCrosshairPosition(point.price, axis.times[next]!, current.price);
    setPicked(next);
  }

  function leave(): void {
    drawn.current?.chart.clearCrosshairPosition();
    setPicked(null);
  }

  const point = picked === null ? undefined : points[picked];
  const lastTime = points.at(-1)?.timeMs ?? 0;
  const describe = (p: SeriesPoint): string =>
    `${formatNumber(p.price, 4)} ${QUOTE_SYMBOL} at ${formatTime(p.timeMs, lastTime)}, ` +
    `volume ${formatNumber(p.volume, 0)}`;

  return (
    <>
      <div className="chart">
        <div ref={container} className="chart-canvas" tabIndex={0} role="group" onKeyDown={onKeyDown} onBlur={leave}
          aria-label="Price and volume chart. Use the left and right arrow keys to read values." />
        {point === undefined ? null : (
          <div className="tooltip" aria-hidden="true">
            <b>
              {formatNumber(point.price, 4)} {QUOTE_SYMBOL}
            </b>
            {formatTime(point.timeMs, lastTime)} · volume {formatNumber(point.volume, 0)}
          </div>
        )}
        <p className="hidden-label" role="status">
          {point === undefined ? "" : describe(point)}
        </p>
      </div>
      <p className="credit">
        Chart by{" "}
        <a href="https://www.tradingview.com/" target="_blank" rel="noreferrer">
          TradingView
        </a>
      </p>
      <details>
        <summary>Show the newest {TABLE_ROWS} chart values as a table</summary>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">Time</th>
                <th scope="col" className="num">Price</th>
                <th scope="col" className="num">Volume, {QUOTE_SYMBOL}</th>
              </tr>
            </thead>
            <tbody>
              {points
                .slice(-TABLE_ROWS)
                .reverse()
                .map((p) => (
                  <tr key={p.timeMs}>
                    <td>{formatTime(p.timeMs, lastTime)}</td>
                    <td className="num">{formatNumber(p.price, 4)}</td>
                    <td className="num">{formatNumber(p.volume, 0)}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </details>
    </>
  );
}
