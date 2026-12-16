import type { NextConfig } from "next";

/**
 * Sent with every page and file: no other site may frame a page that asks a wallet to sign. The content
 * security policy is made for each page view, in `proxy.ts`.
 */
const SECURITY_HEADERS = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "no-referrer" },
];

/**
 * One wallet library offers payment features that need further libraries. This app uses none of them, so they
 * are replaced by an empty file instead of being installed.
 */
const UNUSED = [
  "@x402/core/client",
  "@x402/evm",
  "@x402/evm/exact/client",
  "@x402/evm/upto/client",
  "@x402/svm/exact/client",
];

const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  turbopack: { resolveAlias: Object.fromEntries(UNUSED.map((name) => [name, "./utils/unused.cjs"])) },
  headers: async () => [{ source: "/:path*", headers: SECURITY_HEADERS }],
};

export default config;
