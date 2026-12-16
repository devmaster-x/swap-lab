/** The colours a visitor must read are readable in the light and the dark theme, and the alert styles use them. */

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";

const css = fs.readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");

function colours(block: string): Record<string, string> {
  return Object.fromEntries([...block.matchAll(/--([a-z-]+):\s*(#[0-9a-f]{6})\s*;/gi)].map((m) => [m[1]!, m[2]!]));
}

const darkBlock = /^:root \{([^}]*)\}/m.exec(css)?.[1];
const lightBlock = /@media \(prefers-color-scheme: light\) \{\s*:root \{([^}]*)\}/.exec(css)?.[1];
assert.ok(darkBlock !== undefined && lightBlock !== undefined, "both themes are defined in globals.css");
const THEMES = { dark: colours(darkBlock), light: { ...colours(darkBlock), ...colours(lightBlock) } };

/** The WCAG relative luminance of a colour written #rrggbb. */
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const value = parseInt(hex.slice(at, at + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light! + 0.05) / (dark! + 0.05);
}

/** The declarations of the one rule that has exactly this selector. */
function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\>]/g, "\\$&");
  const found = new RegExp(`(?:^|\\n)${escaped} \\{([^}]*)\\}`).exec(css);
  assert.ok(found !== null, `globals.css has a rule for ${selector}`);
  return found[1]!;
}

test("the text of an open alert, and the plain tag of a recovered one, read at 4.5 to 1 in both themes", () => {
  for (const [theme, tokens] of Object.entries(THEMES)) {
    assert.ok(contrast(tokens["warn-ink"]!, tokens.surface!) >= 4.5, `warning text on a card in the ${theme} theme`);
    assert.ok(contrast(tokens.muted!, tokens.surface!) >= 4.5, `muted text on a card in the ${theme} theme`);
    assert.ok(contrast(tokens.ink!, tokens.surface!) >= 4.5, `text on a card in the ${theme} theme`);
  }
});

test("the outline of an open alert stands out from the card at 3 to 1 in both themes", () => {
  for (const [theme, tokens] of Object.entries(THEMES)) {
    assert.ok(contrast(tokens.warn!, tokens.surface!) >= 3, `the warning outline on a card in the ${theme} theme`);
  }
});

test("an open alert has its own style, drawn with those colours, and a recovered one a sign of its own", () => {
  const open = rule(".tag.open");
  assert.match(open, /color:\s*var\(--warn-ink\)/);
  assert.match(open, /border-color:\s*var\(--warn\)/);
  assert.match(rule(".tag.open::before"), /content:\s*"⚠ "/);
  assert.match(rule(".tag.recovered::before"), /content:\s*"✓ "/);
  assert.match(rule("ul.checks li.open > span:first-child"), /font-weight:\s*650/);
});

test("the red of the down text and the cross marks reads at 4.5 to 1 on a card, the page and a raised area in both themes", () => {
  for (const [theme, tokens] of Object.entries(THEMES)) {
    for (const ground of ["surface", "page", "raised"]) {
      assert.ok(contrast(tokens.bad!, tokens[ground]!) >= 4.5, `red on the ${ground} in the ${theme} theme`);
    }
  }
  assert.match(rule(".down"), /color:\s*var\(--bad\)/);
  assert.match(rule(".message.bad::before"), /color:\s*var\(--bad\)/);
  assert.equal(THEMES.dark.bad, "#eb6263");
});

test("a selector is looked up as written, not as a pattern", () => {
  assert.ok(rule(".tag.open").includes("--warn-ink"));
  assert.throws(() => rule(".t.g.open"), /has a rule for/);
  assert.throws(() => rule(".tag.op.n"), /has a rule for/);
});
