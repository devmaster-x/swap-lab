/** How much each visitor may ask, and who a visitor is. */

import assert from "node:assert/strict";
import type { IncomingMessage } from "node:http";
import { test } from "node:test";
import { createRequestLimit, visitorOf, type HeaderProblem, type ProxyTrust } from "../modules/api/visitors.ts";
import { addressMatcher, canonicalAddress } from "../utils/address.ts";

/** The proxy's address in these tests, unless a test says another. */
const PROXY = "10.0.0.1";
const trusting = (header: string, proxies: string[] = [PROXY]): ProxyTrust => ({ header, isProxy: addressMatcher(proxies) });

const request = (headers: Record<string, string | string[]>, remoteAddress?: string) =>
  ({ headers, socket: { remoteAddress } }) as unknown as IncomingMessage;

test("a visitor may ask so often at once, and again as time passes", () => {
  let now = 0;
  const limit = createRequestLimit(6, () => now);
  const asked = (times: number) => Array.from({ length: times }, () => limit.ask("a").allowed);
  assert.deepEqual(asked(7), [true, true, true, true, true, true, false]);
  // Six a minute is one every ten seconds.
  now += 9_000;
  assert.deepEqual(asked(1), [false]);
  now += 1_000;
  assert.deepEqual(asked(2), [true, false]);
  // A long quiet time gives back no more than the whole allowance.
  now += 3_600_000;
  assert.deepEqual(asked(7), [true, true, true, true, true, true, false]);
});

test("a clock set back does not use up the allowance, and the allowance returns from the time it is set to", () => {
  let now = 10 * 3_600_000;
  const limit = createRequestLimit(6, () => now);
  const asked = (times: number) => Array.from({ length: times }, () => limit.ask("a").allowed);
  assert.deepEqual(asked(3), [true, true, true]);
  // An hour back: what was left is left, no less and no more.
  now -= 3_600_000;
  assert.deepEqual(asked(4), [true, true, true, false]);
  // The allowance then returns by the clock as it now stands: six a minute is one every ten seconds.
  now += 10_000;
  assert.deepEqual(asked(2), [true, false]);
  // A visitor who was refused is not kept waiting for the hour that was set back.
  now -= 3_600_000;
  assert.deepEqual(asked(1), [false]);
  now += 10_000;
  assert.deepEqual(asked(2), [true, false]);
});

test("each visitor has an allowance of its own, and a refusal is marked as the first only once", () => {
  let now = 0;
  const limit = createRequestLimit(1, () => now);
  assert.deepEqual(limit.ask("a"), { allowed: true, first: false });
  assert.deepEqual(limit.ask("a"), { allowed: false, first: true, waitSec: 60 });
  assert.deepEqual(limit.ask("a"), { allowed: false, first: false, waitSec: 60 });
  assert.deepEqual(limit.ask("b"), { allowed: true, first: false });
  now += 60_000;
  assert.equal(limit.ask("a").allowed, true);
  assert.deepEqual(limit.ask("a"), { allowed: false, first: true, waitSec: 60 });
});

test("a refused visitor is told the seconds until one more request is allowed, from what is left of the allowance", () => {
  let now = 0;
  const limit = createRequestLimit(10, () => now);
  const refusedFor = (): number | null => {
    const asked = limit.ask("a");
    return asked.allowed ? null : asked.waitSec;
  };
  for (let i = 0; i < 10; i++) limit.ask("a");
  // Ten a minute is one every six seconds, and none is left.
  assert.equal(refusedFor(), 6);
  // Half of one is back: half of the six seconds are left, rounded up to a whole second.
  now += 3_000;
  assert.equal(refusedFor(), 3);
  now += 1_100;
  assert.equal(refusedFor(), 2);
  now += 1_800;
  assert.equal(refusedFor(), 1);
  // The whole of one is back: it is allowed.
  now += 100;
  assert.equal(limit.ask("a").allowed, true);
  // A visitor with a slow allowance waits longer, and one with a quick allowance waits the one second at least.
  const slow = createRequestLimit(2, () => now);
  slow.ask("b");
  slow.ask("b");
  assert.equal((slow.ask("b") as { waitSec: number }).waitSec, 30);
  now += 15_000;
  assert.equal((slow.ask("b") as { waitSec: number }).waitSec, 15);
  const quick = createRequestLimit(600, () => now);
  for (let i = 0; i < 600; i++) quick.ask("c");
  assert.equal((quick.ask("c") as { waitSec: number }).waitSec, 1);
});

test("no limit is set by nought, and remembers nobody", () => {
  const limit = createRequestLimit(0, () => 0);
  for (let i = 0; i < 1_000; i++) assert.equal(limit.ask("a").allowed, true);
  assert.equal(limit.remembered, 0);
});

test("the visitors remembered stay bounded, and one being refused is not forgotten first", () => {
  let now = 0;
  const limit = createRequestLimit(2, () => now);
  for (let i = 0; i < 9_000; i++) limit.ask(`early ${i}`);
  now += 120_000;
  limit.ask("busy");
  limit.ask("busy");
  assert.equal(limit.ask("busy").allowed, false);
  for (let i = 0; i < 2_000; i++) limit.ask(`late ${i}`);
  assert.ok(limit.remembered <= 10_000, `${limit.remembered} remembered`);
  // Those with their whole allowance back went first; this one is still held to its limit.
  assert.equal(limit.ask("busy").allowed, false);
});

test("a visitor is the connection's address unless a header is named, and then that header's", () => {
  const behindProxy = request({ "x-real-ip": " 203.0.113.9 ", "x-forwarded-for": "198.51.100.1" }, "10.0.0.1");
  assert.equal(visitorOf(behindProxy, null), "10.0.0.1");
  assert.equal(visitorOf(behindProxy, trusting("x-real-ip")), "203.0.113.9");
  assert.equal(visitorOf(request({ "x-real-ip": ["203.0.113.9", "203.0.113.10"] }, "10.0.0.1"), trusting("x-real-ip")), "203.0.113.10");
  // A missing or empty header leaves the connection's address.
  assert.equal(visitorOf(request({}, "10.0.0.1"), trusting("x-real-ip")), "10.0.0.1");
  assert.equal(visitorOf(request({ "x-real-ip": "  " }, "10.0.0.1"), trusting("x-real-ip")), "10.0.0.1");
  assert.equal(visitorOf(request({}), null), "");
});

test("a header names a visitor only if it holds an address, and otherwise the connection's address stands", () => {
  const problems: HeaderProblem[] = [];
  const note = (problem: HeaderProblem): void => void problems.push(problem);
  const named = (value: string | string[] | undefined) =>
    visitorOf(request(value === undefined ? {} : { "x-real-ip": value }, "10.0.0.1"), trusting("x-real-ip"), note);
  assert.equal(named("2001:db8::1"), "2001:db8::/64");
  assert.equal(named("203.0.113.9"), "203.0.113.9");
  assert.deepEqual(problems, []);
  for (const forged of ["attacker-1", "1", "999.1.1.1", "203.0.113.9:443", "<script>", "9".repeat(500), "203.0.113.9 and more"]) {
    assert.equal(named(forged), "10.0.0.1", forged);
  }
  assert.equal(named(undefined), "10.0.0.1");
  assert.equal(named("  "), "10.0.0.1");
  assert.deepEqual(problems, [...Array<HeaderProblem>(7).fill("not-an-address"), "missing", "missing"]);
});

test("a list in the header gives the entry the proxy added, the right-most, and not one the visitor wrote", () => {
  const behind = (value: string | string[]) => visitorOf(request({ "x-forwarded-for": value }, "10.0.0.1"), trusting("x-forwarded-for"));
  // The visitor wrote the first entry, and the proxy added the address it saw.
  assert.equal(behind("1.1.1.1, 203.0.113.9"), "203.0.113.9");
  assert.equal(behind("1.1.1.1,2.2.2.2 ,  203.0.113.9"), "203.0.113.9");
  assert.equal(behind(["1.1.1.1", "2.2.2.2, 203.0.113.9"]), "203.0.113.9");
  // The proxy's own entry is what counts: when it is no address, nothing the visitor wrote is believed.
  assert.equal(behind("1.1.1.1, not-an-address"), "10.0.0.1");
});

test("a visitor who changes the header at every request, to an address each time, still has one allowance", () => {
  const now = 0;
  const limit = createRequestLimit(5, () => now);
  // The connection is the visitor's own, not a proxy's: whatever the header holds, the visitor wrote it.
  const allowed = Array.from({ length: 50 }, (_, i) =>
    limit.ask(visitorOf(request({ "x-real-ip": `203.0.113.${i}` }, "198.51.100.7"), trusting("x-real-ip"))).allowed,
  );
  assert.equal(allowed.filter(Boolean).length, 5);
  assert.equal(limit.remembered, 1);
});

test("the header is read only on a connection from a proxy that is listed, and said so when it comes from any other", () => {
  const problems: Array<[HeaderProblem, string]> = [];
  const note = (problem: HeaderProblem, connection: string): void => void problems.push([problem, connection]);
  const visitor = (proxies: string[], connection: string, header?: string) =>
    visitorOf(request(header === undefined ? {} : { "x-real-ip": header }, connection), trusting("x-real-ip", proxies), note);
  assert.equal(visitor(["10.0.0.1"], "10.0.0.1", "203.0.113.9"), "203.0.113.9");
  assert.deepEqual(problems, []);
  // Any other connection is a visitor's own, and what it sends in the header is its own word.
  assert.equal(visitor(["10.0.0.1"], "198.51.100.7", "203.0.113.9"), "198.51.100.7");
  assert.equal(visitor([], "10.0.0.1", "203.0.113.9"), "10.0.0.1");
  assert.deepEqual(problems, [["not-from-a-proxy", "198.51.100.7"], ["not-from-a-proxy", "10.0.0.1"]]);
  // The connection is told as it is written one way, however the connection writes it.
  problems.length = 0;
  assert.equal(visitor(["10.0.0.1"], "::ffff:198.51.100.7", "203.0.113.9"), "198.51.100.7");
  assert.equal(visitor(["10.0.0.1"], "fe80::7%eth0", "203.0.113.9"), "fe80::/64");
  assert.deepEqual(problems, [["not-from-a-proxy", "198.51.100.7"], ["not-from-a-proxy", "fe80::7"]]);
  // Without the header there is nothing to say about it.
  problems.length = 0;
  assert.equal(visitor(["10.0.0.1"], "198.51.100.7"), "198.51.100.7");
  assert.deepEqual(problems, []);
  // A proxy is known by its address however the connection writes it, and by ranges and names.
  assert.equal(visitor(["10.0.0.1"], "::ffff:10.0.0.1", "203.0.113.9"), "203.0.113.9");
  assert.equal(visitor(["10.1.0.0/16"], "10.1.200.3", "203.0.113.9"), "203.0.113.9");
  assert.equal(visitor(["private"], "192.168.4.4", "203.0.113.9"), "203.0.113.9");
  assert.equal(visitor(["loopback"], "::1", "203.0.113.9"), "203.0.113.9");
  assert.equal(visitor(["loopback"], "192.168.4.4", "203.0.113.9"), "192.168.4.4");
});

test("a visitor who keeps asking is marked as the first refused once for a whole stretch, not at every allowed request", () => {
  let now = 0;
  const limit = createRequestLimit(300, () => now);
  const keepAsking = (seconds: number): { allowed: number; first: number } => {
    const counts = { allowed: 0, first: 0 };
    // Ten requests a second against five given back each second: the allowance runs out and stays out.
    for (let i = 0; i < seconds * 10; i++) {
      now += 100;
      const asked = limit.ask("a");
      if (asked.allowed) counts.allowed += 1;
      if (asked.first) counts.first += 1;
    }
    return counts;
  };
  const stretch = keepAsking(120);
  assert.equal(stretch.first, 1);
  // Requests still go through as the allowance returns: it is not a block.
  assert.ok(stretch.allowed > 300 + 5 * 60);
  // Only a whole allowance back ends the stretch; the next refusal after it is told again.
  now += 60_000;
  assert.equal(keepAsking(120).first, 1);
});

test("one address is one key however it is written: without its zone, in lower case, short and as IPv4 where it is one", () => {
  const named = (value: string) => visitorOf(request({ "x-real-ip": value }, "10.0.0.1"), trusting("x-real-ip"));
  assert.deepEqual([named("::1%a"), named("::1%b"), named("::1%eth0")], ["::/64", "::/64", "::/64"]);
  assert.equal(named("fe80::1%en0"), "fe80::/64");
  assert.deepEqual([named("2001:DB8:0:0:0:0:0:1"), named("2001:0db8::0001"), named("2001:db8::1")], Array(3).fill("2001:db8::/64"));
  assert.deepEqual([named("::ffff:203.0.113.9"), named("::FFFF:CB00:7109"), named("203.0.113.9")], Array(3).fill("203.0.113.9"));
  assert.deepEqual([canonicalAddress("::1%a"), canonicalAddress("fe80::1%en0")], ["::1", "fe80::1"]);
  assert.deepEqual([canonicalAddress("2001:DB8:0:0:0:0:0:1"), canonicalAddress("2001:0db8::0001")], Array(2).fill("2001:db8::1"));
  // The connection's own address is written the same way, so that it too is one key.
  assert.equal(visitorOf(request({}, "::ffff:10.0.0.7"), null), "10.0.0.7");
  assert.equal(visitorOf(request({}, "fe80::1%en0"), null), "fe80::/64");
  // What is not an address stays what it was told to be, and a zone on an IPv4 address is no address.
  assert.equal(canonicalAddress("203.0.113.9%a"), null);
  assert.equal(canonicalAddress("::1%"), null);
  assert.equal(canonicalAddress(""), null);
});

test("addresses in one IPv6 /64 share one allowance, and two /64s do not", () => {
  const now = 0;
  const limit = createRequestLimit(3, () => now);
  const asked = (address: string, connection = "198.51.100.7") =>
    limit.ask(visitorOf(request({ "x-real-ip": address }, connection), trusting("x-real-ip", [connection]))).allowed;
  // A subscriber who takes a new address in the /64 at every request has the allowance of one visitor.
  const inFirst = Array.from({ length: 40 }, (_, i) => asked(`2001:db8:1:2:${i.toString(16)}::${(i * 7).toString(16)}`));
  assert.equal(inFirst.filter(Boolean).length, 3);
  assert.equal(limit.remembered, 1);
  // The next /64 is another visitor with an allowance of its own, and so is an IPv4 address beside the first.
  assert.deepEqual([asked("2001:db8:1:3::1"), asked("2001:db8:1:3::2"), asked("2001:db8:1:3::3"), asked("2001:db8:1:3::4")], [true, true, true, false]);
  assert.deepEqual([asked("203.0.113.1"), asked("203.0.113.2")], [true, true]);
  assert.equal(limit.remembered, 4);
  // The connection's own address is a visitor by its /64 too, with no header or with one that is no address.
  const direct = (address: string) => limit.ask(visitorOf(request({}, address), null)).allowed;
  assert.deepEqual([direct("2001:db8:9:9::1"), direct("2001:db8:9:9::2"), direct("2001:db8:9:9::3"), direct("2001:db8:9:9::4")], [true, true, true, false]);
  assert.equal(visitorOf(request({ "x-real-ip": "x" }, "2001:db8:9:9::1"), trusting("x-real-ip", ["2001:db8:9:9::1"])), "2001:db8:9:9::/64");
});

test("the proxy is known by the connection's own address, not by the /64 that names a visitor", () => {
  const problems: Array<[HeaderProblem, string]> = [];
  const note = (problem: HeaderProblem, connection: string): void => void problems.push([problem, connection]);
  // A proxy listed as one address is still a proxy, and another address in its /64 is not.
  assert.equal(visitorOf(request({ "x-real-ip": "203.0.113.9" }, "2001:db8::5"), trusting("x-real-ip", ["2001:db8::5"]), note), "203.0.113.9");
  assert.equal(visitorOf(request({ "x-real-ip": "203.0.113.9" }, "2001:db8::6"), trusting("x-real-ip", ["2001:db8::5"]), note), "2001:db8::/64");
  // What is told about a header it could not use names the connection, not the visitor's /64.
  assert.deepEqual(problems, [["not-from-a-proxy", "2001:db8::6"]]);
});

test("a visitor who changes the zone of an address at every request still has one allowance", () => {
  const now = 0;
  const limit = createRequestLimit(3, () => now);
  const allowed = Array.from({ length: 40 }, (_, i) => limit.ask(visitorOf(request({ "x-real-ip": `::1%zone${i}` }, "198.51.100.7"), trusting("x-real-ip", ["198.51.100.7"]))).allowed);
  assert.equal(allowed.filter(Boolean).length, 3);
  assert.equal(limit.remembered, 1);
});

test("a header value longer than any address, a long zone included, is cut off and gives no key", () => {
  const problems: HeaderProblem[] = [];
  const named = (value: string) => visitorOf(request({ "x-real-ip": value }, "10.0.0.1"), trusting("x-real-ip"), (problem) => void problems.push(problem));
  // The longest value taken is 64 characters, whatever they are.
  assert.equal(named(`::1%${"a".repeat(60)}`), "::/64");
  assert.equal(named(`::1%${"a".repeat(61)}`), "10.0.0.1");
  assert.equal(named(`::1%${"a".repeat(500)}`), "10.0.0.1");
  assert.deepEqual(problems, ["not-an-address", "not-an-address"]);
  const keys = new Set([named(`::1%${"a".repeat(500)}`), named(`::1%${"b".repeat(500)}`)]);
  assert.deepEqual([...keys], ["10.0.0.1"]);
});
