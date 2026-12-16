/** How an address is written, and which addresses a list names. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { addressMatcher, BadAddressEntry, canonicalAddress, RANGE_NAMES, visitorKey, wideRanges } from "../utils/address.ts";

test("an address has one written form, and what is no address has none", () => {
  assert.equal(canonicalAddress("203.0.113.9"), "203.0.113.9");
  assert.equal(canonicalAddress("::1%a"), "::1");
  assert.equal(canonicalAddress("2001:DB8:0:0:0:0:0:1"), "2001:db8::1");
  assert.equal(canonicalAddress("::ffff:203.0.113.9"), "203.0.113.9");
  for (const text of ["", "203.0.113", "203.0.113.9%a", "::1%", "::1%a b", " 203.0.113.9", "01.2.3.4", "attacker"]) {
    assert.equal(canonicalAddress(text), null, text);
  }
});

test("a visitor with an IPv6 address is the /64 it is in, and one with an IPv4 address is that address", () => {
  // A subscriber is given a /64 or more and picks addresses in it at will, so the /64 is the one visitor.
  const sixtyFour = ["2001:db8:1:2::", "2001:db8:1:2::1", "2001:db8:1:2:ffff:ffff:ffff:ffff", "2001:db8:1:2:0:0:0:5", "2001:db8:1:2:a:b:c:d"];
  assert.deepEqual(new Set(sixtyFour.map(visitorKey)), new Set(["2001:db8:1:2::/64"]));
  // The next /64, and one that differs only in the last bit of the 64, are other visitors.
  assert.equal(visitorKey("2001:db8:1:3::1"), "2001:db8:1:3::/64");
  assert.equal(visitorKey("2001:db8:1:2::1") === visitorKey("2001:db8:1:3::1"), false);
  assert.equal(visitorKey("2001:db8:0:ffff:1::1"), "2001:db8:0:ffff::/64");
  // However the zeros are left out, the key is the same, and it is written the one way.
  assert.equal(visitorKey("2001:db8::1"), "2001:db8::/64");
  assert.equal(visitorKey("2001:db8:0:0:9:9:9:9"), "2001:db8::/64");
  assert.equal(visitorKey("0:0:0:0:1:2:3:4"), "::/64");
  assert.equal(visitorKey("::1"), "::/64");
  assert.equal(visitorKey("1::"), "1::/64");
  assert.equal(visitorKey("1:2:3:4:5:6:7:8"), "1:2:3:4::/64");
  assert.equal(visitorKey("fe80::1%en0"), "fe80::/64");
  assert.equal(visitorKey("2001:DB8:1:2:0:0:0:5"), "2001:db8:1:2::/64");
  // An IPv4 address is a visitor of its own, however it arrives, and anything else is left as it was.
  assert.equal(visitorKey("203.0.113.9"), "203.0.113.9");
  assert.equal(visitorKey("::ffff:203.0.113.9"), "203.0.113.9");
  assert.notEqual(visitorKey("203.0.113.9"), visitorKey("203.0.113.10"));
  assert.equal(visitorKey(""), "");
  assert.equal(visitorKey("not an address"), "not an address");
});

test("a list names addresses, ranges and the networks of a host, and nothing else", () => {
  const listed = addressMatcher(["203.0.113.9", "198.51.100.0/24", "2001:db8::/32", "loopback", "Private"]);
  for (const address of ["203.0.113.9", "198.51.100.77", "2001:db8:5::1", "127.0.0.1", "127.9.9.9", "::1", "10.2.3.4", "172.16.0.1", "172.31.255.255", "192.168.1.1", "fd12:3456::1"]) {
    assert.equal(listed(address), true, address);
  }
  for (const address of ["203.0.113.10", "198.51.101.1", "2001:db9::1", "172.32.0.1", "172.15.255.255", "192.169.0.1", "8.8.8.8", "fe80::1", "", "not an address"]) {
    assert.equal(listed(address), false, address);
  }
  // However the connection writes the address, it is the same one.
  assert.deepEqual([listed("::ffff:203.0.113.9"), listed("::ffff:10.0.0.1"), listed("::1%a")], [true, true, true]);
  assert.deepEqual(RANGE_NAMES, ["loopback", "private", "hosting"]);
  assert.equal(addressMatcher([])("127.0.0.1"), false);
});

test("hosting is the private networks and the three that a host's own network uses besides, and private is not those three", () => {
  const hosting = addressMatcher(["Hosting"]);
  const inHosting = [
    "10.0.0.1", "172.16.0.1", "172.31.255.255", "192.168.1.1", "fd12:3456::1", "fc00::1",
    "100.64.0.1", "100.100.100.100", "100.127.255.255", "169.254.0.1", "169.254.169.254", "fe80::1", "febf::1", "fe80::1%eth0", "::ffff:100.64.0.1",
  ];
  for (const address of inHosting) assert.equal(hosting(address), true, address);
  // The edges of each range, and the neighbours of the ranges that are not private, are not in it; nor is loopback.
  const outOfHosting = ["100.63.255.255", "100.128.0.0", "169.253.255.255", "169.255.0.0", "fec0::1", "fe7f::1", "11.0.0.1", "172.32.0.1", "127.0.0.1", "::1", "8.8.8.8", "2001:db8::1"];
  for (const address of outOfHosting) assert.equal(hosting(address), false, address);
  // What "private" names is only the private networks of RFC 1918 and fc00::/7.
  const private_ = addressMatcher(["private"]);
  for (const address of inHosting.slice(0, 6)) assert.equal(private_(address), true, address);
  for (const address of ["100.64.0.1", "169.254.0.1", "fe80::1", "127.0.0.1"]) assert.equal(private_(address), false, address);
  // A name is no wide range, for all it covers, and it is no more than what a list spells out beside it.
  assert.deepEqual(wideRanges(["hosting", "private", "loopback"]), []);
  assert.equal(addressMatcher(["hosting", "203.0.113.9"])("203.0.113.9"), true);
});

test("a range of no bits is refused, for either kind of address, and one of a single bit is not", () => {
  for (const entry of ["0.0.0.0/0", "::/0", "203.0.113.9/0", "2001:db8::/0", "10.0.0.0/00", "::ffff:10.0.0.0/0"]) {
    assert.throws(
      () => addressMatcher(["10.0.0.1", entry]),
      (err: unknown) => err instanceof BadAddressEntry && err.entry === entry && /every address/.test(err.message),
      entry,
    );
  }
  assert.equal(addressMatcher(["0.0.0.0/1"])("100.0.0.1"), true);
  assert.equal(addressMatcher(["::/1"])("7fff::1"), true);
});

test("a range wider than a /8 of IPv4 or a /32 of IPv6 is told, and a name, an address or a narrower range is not", () => {
  const wide = wideRanges(["10.0.0.0/8", "10.0.0.0/7", "0.0.0.0/1", "2001:db8::/32", "2001::/31", "::/1", "fd00::/8", "198.51.100.0/24", "203.0.113.9", "2001:db8::1", "private", "loopback", "Loopback"]);
  assert.deepEqual(wide, ["10.0.0.0/7", "0.0.0.0/1", "2001::/31", "::/1", "fd00::/8"]);
  assert.deepEqual(wideRanges([]), []);
  assert.throws(() => wideRanges(["0.0.0.0/0"]), BadAddressEntry);
});

test("a list with an entry that is none of these is refused, naming the entry", () => {
  for (const entry of ["proxy", "10.0.0.256", "10.0.0.0/33", "::1/129", "10.0.0.0/", "10.0.0.0/x", "10.0.0.0/8/9", "/8", "constructor", "10.0.0.0/-1", "10.0.0.1 10.0.0.2"]) {
    assert.throws(() => addressMatcher(["10.0.0.1", entry]), (err: unknown) => err instanceof BadAddressEntry && err.entry === entry, entry);
  }
});
