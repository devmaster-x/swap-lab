"use client";

import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { DEADLINE_SECONDS } from "../../consts/trade.ts";
import type { ActivityView } from "../../modules/api/types.ts";
import type { ReaderHealth } from "../../modules/health/reader-health.ts";
import { headline } from "../../modules/health/headline.ts";
import { describeEvent } from "../../modules/market/describe.ts";
import { formatAge, formatBps, formatNumber, formatTime } from "../../utils/format.ts";
import { REFRESH_MS } from "../api.ts";
import { askService, retryOnce } from "../ask-service.ts";
import { DataBanner } from "../data-banner.tsx";
import { useSettings } from "../settings.tsx";
import { Tile } from "../tile.tsx";
import { TxLink } from "../tx-link.tsx";
import { AlertsCard } from "./alerts-card.tsx";
import { BotTag } from "../bot-tag.tsx";

const ROWS = 25;

const blocksBehind = (health: ReaderHealth): string => {
  if (health.headBlock === null || health.readBlock === null) return "nothing read yet";
  const behind = Math.max(0, health.headBlock - health.readBlock);
  return `${behind} block${behind === 1 ? "" : "s"} behind`;
};

export function ActivityPage() {
  const { apiUrl } = useSettings();
  const activity = useInfiniteQuery({
    queryKey: ["api", apiUrl, "activity"],
    queryFn: ({ pageParam, signal }) =>
      askService<ActivityView>(
        `${apiUrl}/api/activity?limit=${ROWS}${pageParam === "" ? "" : `&before=${pageParam}`}`,
        signal,
      ),
    initialPageParam: "",
    getNextPageParam: (page) => page.next ?? undefined,
    refetchInterval: REFRESH_MS,
    placeholderData: keepPreviousData,
    retry: retryOnce,
  });
  const data = activity.data?.pages[0];
  const events = activity.data?.pages.flatMap((page) => page.events) ?? [];
  const health = data?.health;
  const { reader, trading } = headline(data, activity.isError);
  const limit = data?.trading.maxTradeBps ?? null;

  return (
    <>
      <h1>Activity and health</h1>
      <DataBanner health={health} pool={data?.pool} error={activity.error} />
      <div className="tiles">
        <Tile label="Chain reader"
          note={health?.ageMs == null ? "no read yet" : `read ${formatAge(health.ageMs)}`}>
          <span className={reader.look}>{reader.text}</span>
        </Tile>
        <Tile label="Last block read" note={health === undefined ? "" : blocksBehind(health)}>
          {health?.readBlock == null ? "–" : formatNumber(health.readBlock, 0)}
        </Tile>
        <Tile label="Trading" note={trading.note}>
          {trading.text}
        </Tile>
        <Tile label="Trades"
          note={data !== undefined && data.botTradesLastDay > 0
            ? `in the last 24 hours, ${formatNumber(data.botTradesLastDay, 0)} by the demo bot`
            : "in the last 24 hours"}>
          {data === undefined ? "–" : formatNumber(data.tradesLastDay, 0)}
        </Tile>
      </div>

      <div className="two">
        <section className="card" aria-labelledby="limits-title">
          <h2 id="limits-title">Safety limits in the contract</h2>
          <ul className="checks">
            <li>
              <span>Largest trade</span>
              <b>{limit === null ? "–" : `${formatBps(limit)} of the pool`}</b>
            </li>
            <li>
              <span>Minimum output on every trade</span>
              <b>Required</b>
            </li>
            <li>
              <span>Time limit on every trade</span>
              <b>Required; these pages set {String(DEADLINE_SECONDS / 60n)} minutes</b>
            </li>
            <li>
              <span>Test token claim</span>
              <b>Once a day for each wallet</b>
            </li>
          </ul>
        </section>
        <AlertsCard data={data} failed={activity.isError} nowMs={activity.dataUpdatedAt} />
      </div>

      <section className="card" aria-labelledby="events-title">
        <h2 id="events-title">Every contract event</h2>
        {data === undefined || events.length === 0 ? (
          <p className="empty">
            {data !== undefined ? "No events yet." : activity.isError ? "Events cannot be shown now." : "Loading events…"}
          </p>
        ) : (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th scope="col">Time</th>
                  <th scope="col" className="narrow-hide">Event</th>
                  <th scope="col">Detail</th>
                  <th scope="col">Transaction</th>
                </tr>
              </thead>
              <tbody>
                {events.map((event) => {
                  const text = describeEvent(event.name, event.args, data.quoteToken);
                  return (
                    <tr key={`${event.blockNumber}:${event.logIndex}`}>
                      <td>{formatTime(event.timestampMs, activity.dataUpdatedAt)}</td>
                      <td className="narrow-hide">{text.title}</td>
                      <td className="wrap">
                        <b className="only-narrow">{text.title}</b>
                        {text.detail}
                        {event.bot ? <> <BotTag /></> : null}
                      </td>
                      <td>
                        <TxLink hash={event.txHash} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {activity.hasNextPage ? (
          <button type="button" className="more" disabled={activity.isFetchingNextPage}
            onClick={() => void activity.fetchNextPage()}>
            Show older events
          </button>
        ) : null}
      </section>
    </>
  );
}
