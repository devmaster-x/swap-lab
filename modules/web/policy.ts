/**
 * What a page may load and where it may connect, sent with every page as its content security policy.
 * Scripts run only when they carry the one-time word made for that page view, or were loaded by such a script.
 */

import { WALLETCONNECT_CONNECT, WALLETCONNECT_FRAMES } from "../../consts/walletconnect.ts";

export interface PolicySources {
  /** The node address the browser reads from. */
  rpcUrl: string;
  /** The data service; empty when it is at the pages' own address. */
  apiUrl: string;
  /** Wallets on a phone are switched on: the page may reach the services they use, named in `consts/walletconnect.ts`. */
  phoneWallets: boolean;
}

/** The header the policy is sent in, in the answer to a page view and in the request the framework is given. */
export const POLICY_HEADER = "Content-Security-Policy";

/** The request as the framework gets it: with this page view's policy, from which it takes the word for its scripts. */
export function requestHeadersWith(incoming: Headers, policy: string): Headers {
  const headers = new Headers(incoming);
  headers.set(POLICY_HEADER, policy);
  return headers;
}

const origin = (address: string): string[] => (URL.canParse(address) ? [new URL(address).origin] : []);

export function contentPolicy(nonce: string, sources: PolicySources | null, development: boolean): string {
  const connect = ["'self'"];
  if (sources !== null) {
    connect.push(...origin(sources.rpcUrl), ...origin(sources.apiUrl));
    if (sources.phoneWallets) connect.push(...WALLETCONNECT_CONNECT);
  }
  const rules: Array<[string, string[]]> = [
    ["default-src", ["'self'"]],
    // The framework needs to evaluate text as code only while developing.
    ["script-src", ["'self'", `'nonce-${nonce}'`, "'strict-dynamic'", ...(development ? ["'unsafe-eval'"] : [])]],
    // The wallet screens write their styles into the page.
    ["style-src", ["'self'", "'unsafe-inline'"]],
    // Wallets hand over their icons as data.
    ["img-src", ["'self'", "data:", "blob:"]],
    ["font-src", ["'self'", "data:"]],
    ["connect-src", [...new Set(connect)]],
    ["frame-src", sources?.phoneWallets === true ? [...WALLETCONNECT_FRAMES] : ["'none'"]],
    ["worker-src", ["'self'", "blob:"]],
    ["object-src", ["'none'"]],
    ["base-uri", ["'self'"]],
    ["form-action", ["'self'"]],
    ["frame-ancestors", ["'none'"]],
  ];
  return rules.map(([name, values]) => `${name} ${values.join(" ")}`).join("; ");
}

/**
 * What one page view is given: the request as the framework gets it, and the policy to send with the answer. The
 * one-time word is made here, for this view alone, and travels in the policy only.
 */
export function pageView(incoming: Headers, sources: PolicySources | null, development: boolean): { requestHeaders: Headers; policy: string } {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const policy = contentPolicy(nonce, sources, development);
  return { requestHeaders: requestHeadersWith(incoming, policy), policy };
}
