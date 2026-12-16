/**
 * What a browser that moves to a page is shown when it is refused for asking too often. The pages cannot explain
 * it, so this is a whole page of its own: it has no script and loads nothing.
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import type { IncomingHttpHeaders } from "node:http";
import { fileURLToPath } from "node:url";

/** Where the pages' two themes are written: the page here takes its colours from them, so that they are defined once. */
const THEME_FILE = new URL("../../app/globals.css", import.meta.url);

interface Theme {
  page: string;
  ink: string;
}

/** The colours of the page and its text in the pages' dark theme (the one they start in) and in their light one. */
export function pagesThemes(css: string): { dark: Theme; light: Theme } {
  const colour = (block: string | undefined, name: string): string => {
    const found = new RegExp(`--${name}:\\s*(#[0-9a-f]{6})\\s*;`, "i").exec(block ?? "")?.[1];
    if (found === undefined) throw new Error(`the colour --${name} is not in the pages' style file ${fileURLToPath(THEME_FILE)}`);
    return found;
  };
  const darkBlock = /^:root \{([^}]*)\}/m.exec(css)?.[1];
  const lightBlock = /@media \(prefers-color-scheme: light\) \{\s*:root \{([^}]*)\}/.exec(css)?.[1];
  return {
    dark: { page: colour(darkBlock, "page"), ink: colour(darkBlock, "ink") },
    light: { page: colour(lightBlock, "page"), ink: colour(lightBlock, "ink") },
  };
}

const THEMES = pagesThemes(fs.readFileSync(THEME_FILE, "utf8"));

/** Dark as the pages are, and light where the browser asks for light. The colours are set on the page itself, so that its whole window has them. */
const STYLE =
  `html{color-scheme:dark;background:${THEMES.dark.page};color:${THEMES.dark.ink}}` +
  `@media (prefers-color-scheme:light){html{color-scheme:light;background:${THEMES.light.page};color:${THEMES.light.ink}}}` +
  "body{font:1rem/1.5 system-ui,sans-serif;margin:4rem 1rem;text-align:center}";

/** The policy lets this one style in and nothing else, so that the page is the same whatever the pages' policy is. */
const POLICY = `default-src 'none'; style-src 'sha256-${createHash("sha256").update(STYLE).digest("base64")}'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`;

/** Whether the browser is moving to a page, as against a page asking for data or a file. */
export function isNavigation(headers: IncomingHttpHeaders): boolean {
  const accept = headers.accept ?? "";
  return headers["sec-fetch-dest"] === "document" || accept.toLowerCase().includes("text/html");
}

/** The page, and the headers that differ from those of a data answer. */
export function busyPage(waitSec: number): { html: string; headers: Record<string, string> } {
  const seconds = `${waitSec} second${waitSec === 1 ? "" : "s"}`;
  const html =
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<title>Too many requests</title><style>${STYLE}</style></head>` +
    `<body><main><p>Too many requests. Wait ${seconds}, then reload.</p></main></body></html>`;
  return {
    html,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": POLICY,
      // The same address gives data or this page, depending on how the browser asks.
      Vary: "Origin, Accept, Sec-Fetch-Dest",
    },
  };
}
