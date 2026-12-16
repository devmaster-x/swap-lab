import "@rainbow-me/rainbowkit/styles.css";
import "./globals.css";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Header } from "../components/header.tsx";
import { Providers } from "../components/providers.tsx";
import { loadWebSettings, type WebSettings } from "../consts/web.ts";
import { ConfigError } from "../utils/env.ts";
import { createLogger } from "../utils/logger.ts";

// The settings are read when a page is served, so one build serves every network.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Swap Lab",
  description: "A trading demo on a blockchain test network. Test tokens with no value. Not audited.",
};

function settingsOrNull(): WebSettings | null {
  try {
    // The framework runs in the project's folder.
    return loadWebSettings(process.env, process.cwd());
  } catch (err) {
    // The visitor learns only that the app is not set up; the reason goes to the server's log.
    const code = err instanceof ConfigError ? err.code : "CONFIG_FAILED";
    createLogger("web").error("not set up", { code, error: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

export default function RootLayout({ children }: { children: ReactNode }) {
  const settings = settingsOrNull();
  return (
    <html lang="en">
      <body>
        <a className="skip" href="#content">
          Skip to the content
        </a>
        <p className="notice">
          <strong>Test network · no real value · not audited.</strong>
          {settings?.sampleData === true && (
            <span>
              {" "}
              <strong>Sample data:</strong> the earlier trades were made by a script, not by people.
            </span>
          )}
        </p>
        {settings === null ? (
          <main id="content">
            <h1>Swap Lab is not set up</h1>
            <p>The contracts of this app are not configured yet. Please try again later.</p>
          </main>
        ) : (
          <Providers settings={settings}>
            <Header />
            <main id="content">{children}</main>
          </Providers>
        )}
      </body>
    </html>
  );
}
