/** Network addresses: how one is written, and which ones a setting names. */

import net from "node:net";

/** An IPv6 address that holds an IPv4 one, as the URL writer gives it: ::ffff: and two groups of hex digits. */
const MAPPED_IPV4 = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/;

/**
 * An address in its one written form, or null when the text is not an address: without an IPv6 zone (::1%a and
 * ::1%b are one address), in lower case, with the zeros of IPv6 left out the usual way, and an IPv4 address
 * that arrives inside an IPv6 one written as IPv4. The same address then always makes the same key.
 */
export function canonicalAddress(text: string): string | null {
  const family = net.isIP(text);
  if (family === 0) return null;
  const bare = text.split("%", 1)[0] ?? "";
  if (family === 4) return bare;
  const written = new URL(`http://[${bare}]`).hostname.slice(1, -1);
  const mapped = MAPPED_IPV4.exec(written);
  if (mapped === null) return written;
  const [high, low] = [Number.parseInt(mapped[1] ?? "", 16), Number.parseInt(mapped[2] ?? "", 16)];
  return [high >> 8, high & 255, low >> 8, low & 255].join(".");
}

/** The groups of an IPv6 address that name the network a subscriber is given: a /64 is four of the eight. */
const NETWORK_GROUPS = 4;

/**
 * What names a visitor: an IPv4 address as it is, and for an IPv6 one the /64 it is in, written `2001:db8:1:2::/64`.
 * A subscriber is given a /64 or more and may take any address in it, so counting each address as a visitor would
 * give one subscriber millions of allowances. Text that is no address is returned unchanged.
 */
export function visitorKey(address: string): string {
  const canonical = canonicalAddress(address);
  if (canonical === null) return address;
  if (net.isIP(canonical) === 4) return canonical;
  const [front = "", back] = canonical.split("::");
  const before = front === "" ? [] : front.split(":");
  const after = back === undefined || back === "" ? [] : back.split(":");
  const groups = back === undefined ? before : [...before, ...Array<string>(8 - before.length - after.length).fill("0"), ...after];
  return `${canonicalAddress(`${groups.slice(0, NETWORK_GROUPS).join(":")}::`)}/${NETWORK_GROUPS * 16}`;
}

type NamedRange = readonly [string, number];
/** The private networks of RFC 1918 (10/8, 172.16/12, 192.168/16) and the unique local addresses of IPv6 (fc00::/7). */
const PRIVATE_RANGES: readonly NamedRange[] = [["10.0.0.0", 8], ["172.16.0.0", 12], ["192.168.0.0", 16], ["fc00::", 7]];
/**
 * Names for the ranges that a host's own network uses, so that a list need not spell them out:
 * `loopback` is 127.0.0.0/8 and ::1; `private` is PRIVATE_RANGES; `hosting` is `private` and also the shared address
 * space that carrier-grade NAT and hosts' internal networks use (100.64.0.0/10) and the link-local addresses
 * (169.254.0.0/16 and fe80::/10). Each is listed in the settings file and in the deploy notes.
 */
const NAMED_RANGES: Readonly<Record<string, readonly NamedRange[]>> = {
  loopback: [["127.0.0.0", 8], ["::1", 128]],
  private: PRIVATE_RANGES,
  hosting: [...PRIVATE_RANGES, ["100.64.0.0", 10], ["169.254.0.0", 16], ["fe80::", 10]],
};
export const RANGE_NAMES: readonly string[] = Object.keys(NAMED_RANGES);

/** An entry of a list of addresses that cannot be used: none of the three things an entry may be, or a range of every address. */
export class BadAddressEntry extends Error {
  readonly entry: string;
  /** True for a range that fixes no bits (a /0): it is well formed, and names every address. */
  readonly everyAddress: boolean;
  constructor(entry: string, everyAddress = false) {
    super(everyAddress ? `a range of no bits names every address: ${entry}` : `not an address, a range or a name: ${entry}`);
    this.name = "BadAddressEntry";
    this.entry = entry;
    this.everyAddress = everyAddress;
  }
}

/** A range that fixes fewer bits than this is wide: it names more than a host's own network. */
const WIDE_BELOW_BITS = { ipv4: 8, ipv6: 32 } as const;

interface ListedRange {
  entry: string;
  address: string;
  family: "ipv4" | "ipv6";
  /** null = the one address. */
  prefix: number | null;
  /** True when the entry is a name from RANGE_NAMES, not written out. */
  named: boolean;
}

/** What each entry of a list names. Throws `BadAddressEntry` for any entry that cannot be used, so that a wrong list is found at once. */
function listedRanges(entries: readonly string[]): ListedRange[] {
  const found: ListedRange[] = [];
  const add = (address: string, prefix: number | null, entry: string, named: boolean): void => {
    const canonical = canonicalAddress(address);
    if (canonical === null) throw new BadAddressEntry(entry);
    const family = net.isIP(canonical) === 4 ? "ipv4" : "ipv6";
    if (prefix !== null && prefix > (family === "ipv4" ? 32 : 128)) throw new BadAddressEntry(entry);
    if (prefix === 0) throw new BadAddressEntry(entry, true);
    found.push({ entry, address: canonical, family, prefix, named });
  };
  for (const entry of entries) {
    const name = entry.toLowerCase();
    if (Object.hasOwn(NAMED_RANGES, name)) {
      for (const [address, prefix] of NAMED_RANGES[name] ?? []) add(address, prefix, entry, true);
      continue;
    }
    const [address = "", length, ...rest] = entry.split("/");
    if (rest.length > 0 || (length !== undefined && !/^\d{1,3}$/.test(length))) throw new BadAddressEntry(entry);
    add(address, length === undefined ? null : Number(length), entry, false);
  }
  return found;
}

/**
 * Tells whether an address is one that a list names. An entry is an address, a range such as 10.0.0.0/8, or a
 * name from RANGE_NAMES. Throws `BadAddressEntry` for any other entry, and for a range of every address (a /0),
 * so that a wrong list is found at once.
 */
export function addressMatcher(entries: readonly string[]): (address: string) => boolean {
  const list = new net.BlockList();
  for (const { address, family, prefix } of listedRanges(entries)) {
    if (prefix === null) list.addAddress(address, family);
    else list.addSubnet(address, prefix, family);
  }
  return (address) => {
    const canonical = canonicalAddress(address);
    return canonical !== null && list.check(canonical, net.isIP(canonical) === 4 ? "ipv4" : "ipv6");
  };
}

/**
 * The entries of a list that are ranges wider than a /8 of IPv4 or a /32 of IPv6, as written. A name is not one:
 * what it covers is set here and listed in the settings file. Throws `BadAddressEntry` as `addressMatcher` does.
 */
export function wideRanges(entries: readonly string[]): string[] {
  return listedRanges(entries)
    .filter(({ named, prefix, family }) => !named && prefix !== null && prefix < WIDE_BELOW_BITS[family])
    .map(({ entry }) => entry);
}
