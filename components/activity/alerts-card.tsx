import { alertRows } from "../../modules/health/alert-rows.ts";
import type { ActivityView } from "../../modules/api/types.ts";

interface Props {
  data?: Pick<ActivityView, "alerts" | "watched">;
  /**
   * The newest question to the data service got no answer. With nothing held the card says so; with an older answer
   * held, the list stays as it was (the banner above says it may be old), so what follows the list reads no change.
   */
  failed: boolean;
  nowMs: number;
}

/** What went wrong with the data, newest first, and whether anything is watching. */
export function AlertsCard({ data, failed, nowMs }: Props) {
  const rows = alertRows(data?.alerts ?? [], nowMs);
  return (
    <section className="card" aria-labelledby="alerts-title">
      <h2 id="alerts-title">Alerts</h2>
      {/* Announced as it changes, a new alert or a recovery at a time, not the whole list again. */}
      <div role="status" aria-atomic="false">
        {data === undefined ? (
          <p className="empty">{failed ? "Alerts cannot be shown now." : "Loading alerts…"}</p>
        ) : (
          <>
            {data.watched ? null : <p className="banner">Nothing is watching now: a new problem would not be listed.</p>}
            {rows.length === 0 ? (
              <p className="empty">No alerts recorded.</p>
            ) : (
              <ul className="checks">
                {rows.map((row) => (
                  <li key={row.key} className={row.open ? "open" : undefined}>
                    <span>
                      {row.time} · {row.message}
                    </span>
                    <span className={row.open ? "tag open" : "tag recovered"}>{row.state}</span>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </section>
  );
}
