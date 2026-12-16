/** Who is asking, and how much each visitor may ask. */

import type { IncomingMessage } from "node:http";
import { canonicalAddress, visitorKey } from "../../utils/address.ts";

/** The longest value taken from a header as an address: the longest address, with room for a zone. */
const LONGEST_ADDRESS = 64;
/** Above this many visitors remembered, those who have not asked for a while are forgotten. */
const MOST_REMEMBERED = 10_000;
const MINUTE_MS = 60_000;

/**
 * Why a header did not name the visitor: the connection is not from a trusted proxy, so that whatever the header
 * holds, the visitor may have written it; or it was not sent; or what it holds is not an address.
 */
export type HeaderProblem = "not-from-a-proxy" | "missing" | "not-an-address";

/**
 * The address in the right-most entry of a header. A proxy adds the address it saw at the end of a list, so
 * the entries before it are what the visitor wrote and are not believed.
 */
function addressIn(value: string | string[] | undefined): { address: string } | { problem: HeaderProblem } {
  const entries = [value ?? []].flat().flatMap((line) => line.split(",")).map((entry) => entry.trim());
  const last = entries.filter((entry) => entry !== "").at(-1);
  if (last === undefined) return { problem: "missing" };
  const address = last.length <= LONGEST_ADDRESS ? canonicalAddress(last) : null;
  return address === null ? { problem: "not-an-address" } : { address };
}

/** Where to look for the visitor's address, and the connections whose word for it is taken. */
export interface ProxyTrust {
  /** The header in which a host's proxy gives the visitor's address. */
  header: string;
  /** Whether a connection comes from a proxy that sets that header. */
  isProxy(address: string): boolean;
}

/**
 * The visitor's address. Behind a host's proxy every connection comes from that proxy, and the visitor's own
 * address is in a header the proxy sets: `trust` names it, and the proxies. The header is read only on a
 * connection from one of them; on any other the visitor may have written it, and the connection's address is
 * used, as it is without a header. So it is when the header holds nothing that is an address, so that a visitor
 * cannot make a new identity at every request. `unusable` is told why, and from which connection.
 */
function addressOfVisitor(
  request: IncomingMessage,
  trust: ProxyTrust | null,
  unusable?: (problem: HeaderProblem, connection: string) => void,
): string {
  const own = request.socket.remoteAddress ?? "";
  const connection = canonicalAddress(own) ?? own;
  if (trust === null) return connection;
  const value = request.headers[trust.header];
  if (!trust.isProxy(connection)) {
    if (value !== undefined) unusable?.("not-from-a-proxy", connection);
    return connection;
  }
  const found = addressIn(value);
  if ("address" in found) return found.address;
  unusable?.(found.problem, connection);
  return connection;
}

/** The visitor: by an IPv4 address, or by the /64 of an IPv6 one (see `visitorKey`). */
export function visitorOf(
  request: IncomingMessage,
  trust: ProxyTrust | null,
  unusable?: (problem: HeaderProblem, connection: string) => void,
): string {
  return visitorKey(addressOfVisitor(request, trust, unusable));
}

/**
 * What a request is told. When it is refused, `first` is true for the first refusal since this visitor last had the
 * whole allowance back, and `waitSec` is the whole seconds until the allowance gives one more request.
 */
export type Asked = { allowed: true; first: false } | { allowed: false; first: boolean; waitSec: number };

export interface RequestLimit {
  ask(visitor: string): Asked;
  readonly remembered: number;
}

interface Budget {
  left: number;
  atMs: number;
  refused: boolean;
}

/**
 * Each visitor may ask `perMinute` times at once, and gets that many again over each minute. 0 = no limit.
 */
export function createRequestLimit(perMinute: number, now: () => number): RequestLimit {
  const budgets = new Map<string, Budget>();
  /** A clock set back gives nothing back, and takes nothing: the allowance then returns by the clock as it stands. */
  const refill = (budget: Budget, nowMs: number): void => {
    budget.left = Math.min(perMinute, budget.left + (Math.max(0, nowMs - budget.atMs) * perMinute) / MINUTE_MS);
    budget.atMs = nowMs;
  };
  /** Keeps the memory bounded: first those with nothing held against them, then the oldest. */
  const forget = (nowMs: number): void => {
    for (const [visitor, budget] of budgets) {
      refill(budget, nowMs);
      if (budget.left >= perMinute) budgets.delete(visitor);
    }
    for (const visitor of budgets.keys()) {
      if (budgets.size <= MOST_REMEMBERED / 2) break;
      budgets.delete(visitor);
    }
  };
  return {
    ask(visitor) {
      if (perMinute === 0) return { allowed: true, first: false };
      const nowMs = now();
      let budget = budgets.get(visitor);
      if (budget === undefined) {
        if (budgets.size >= MOST_REMEMBERED) forget(nowMs);
        budget = { left: perMinute, atMs: nowMs, refused: false };
        budgets.set(visitor, budget);
      }
      refill(budget, nowMs);
      // A visitor who keeps asking is allowed a request now and then as the allowance returns: that does not
      // end the stretch, or each refusal after it would be told again.
      if (budget.left >= perMinute) budget.refused = false;
      if (budget.left < 1) {
        const first = !budget.refused;
        budget.refused = true;
        return { allowed: false, first, waitSec: Math.ceil(((1 - budget.left) * MINUTE_MS) / perMinute / 1_000) };
      }
      budget.left -= 1;
      return { allowed: true, first: false };
    },
    get remembered() {
      return budgets.size;
    },
  };
}
