"use client";

/** Says so when the data shown cannot be trusted as current. */

import { dataProblem, type DataState } from "../modules/health/data-problem.ts";
import { useSettings } from "./settings.tsx";
import { useHeldWait } from "./use-held-wait.ts";

export function DataBanner(props: Omit<DataState, "heldMs">) {
  const text = dataProblem({ ...props, heldMs: useHeldWait() }, useSettings().pool);
  // The announced area is always there, so a warning put into it is read out.
  return <div role="status">{text === null ? null : <p className="banner">{text}</p>}</div>;
}
