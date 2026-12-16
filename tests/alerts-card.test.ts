/** The alerts card as the visitor's page shows it: what it says in each state, and what a screen reader follows. */

import assert from "node:assert/strict";
import { register } from "node:module";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { alertRows } from "../modules/health/alert-rows.ts";

register("./tsx-hooks.ts", import.meta.url);
const { AlertsCard } = await import("../components/activity/alerts-card.tsx");

type Props = Parameters<typeof AlertsCard>[0];
const render = (props: Partial<Props>): string =>
  renderToStaticMarkup(createElement(AlertsCard, { failed: false, nowMs: 130_000, ...props }));

const OPEN = { openedMs: 90_000, closedMs: null, message: "the chain reader has stopped" };
const ENDED = { openedMs: 1_000, closedMs: 181_000, message: "the data was old" };

test("an open alert says so in its own tag, apart from one that ended, in a region a screen reader follows", () => {
  const markup = render({ data: { alerts: [OPEN, ENDED], watched: true } });
  assert.match(markup, /<div role="status" aria-atomic="false">/);
  assert.match(markup, /<li class="open"><span>[^<]*the chain reader has stopped<\/span><span class="tag open">Open<\/span><\/li>/);
  assert.match(markup, /<li><span>[^<]*the data was old<\/span><span class="tag recovered">Recovered after 3 min<\/span><\/li>/);
  assert.equal(markup.match(/tag open/g)?.length, 1);
});

test("the card says plainly when it is loading, when it cannot be shown, and when there is nothing to list", () => {
  assert.match(render({}), /<div role="status" aria-atomic="false"><p class="empty">Loading alerts…<\/p><\/div>/);
  const failed = render({ failed: true });
  assert.match(failed, /<div role="status" aria-atomic="false"><p class="empty">Alerts cannot be shown now\.<\/p><\/div>/);
  assert.doesNotMatch(failed, /Loading|yet/);
  assert.match(render({ data: { alerts: [], watched: true } }), /No alerts recorded\./);
});

test("a visitor is told when nothing is watching, in the same region", () => {
  const markup = render({ data: { alerts: [], watched: false } });
  assert.match(markup, /role="status"[^>]*><p class="banner">Nothing is watching now: a new problem would not be listed\.<\/p>/);
});

test("a failed question leaves the list it holds as it was, so what follows the list reads no change", () => {
  const data = { alerts: [OPEN, ENDED], watched: true };
  assert.equal(render({ data, failed: true }), render({ data, failed: false }));
  assert.doesNotMatch(render({ data, failed: true }), /cannot be shown/);
});

test("an alert that ends is a new entry of the list, so its own text is read with its new state", () => {
  const [before] = alertRows([OPEN], 130_000);
  const [after] = alertRows([{ ...OPEN, closedMs: 120_000 }], 130_000);
  assert.notEqual(before!.key, after!.key);
  assert.equal(before!.key, alertRows([OPEN], 999_999)[0]!.key);
});
