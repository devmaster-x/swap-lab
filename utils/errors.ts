/**
 * A short description of an error that is safe to log. A node address can hold an access key, and errors quote
 * the address or parts of it, in the library's words or in the node's own. Every part of a secret that could
 * be the key is removed.
 */
export function safeError(err: unknown, secrets: readonly string[] = []): string {
  let text = err instanceof Error ? ((err as { shortMessage?: string }).shortMessage ?? err.message) : String(err);
  if (err instanceof Error) {
    const detail = (err as { details?: string }).details;
    if (detail !== undefined && detail !== "") text += ` (${detail})`;
  }
  // The longest first, so a whole address is removed before the parts inside it.
  for (const part of secrets.flatMap(secretParts).sort((a, b) => b.length - a.length)) {
    text = text.split(part).join("<hidden>");
  }
  return text;
}

/** The secret itself and, for an address, each part of it that can carry a key. */
function secretParts(secret: string): string[] {
  if (secret === "") return [];
  if (!URL.canParse(secret)) return [secret];
  const url = new URL(secret);
  const bare = (value: string): string => value.replace(/\/+$/, "");
  const tail = `${url.pathname}${url.search}`;
  // Shorter pieces such as "v2" are ordinary words; keys are long.
  const long = (least: number) => (value: string) => value.length >= least;
  const parts = [
    secret,
    bare(secret),
    ...(tail.length > 1 ? [tail, bare(tail)] : []),
    ...url.pathname.split("/").filter(long(8)),
    ...[...url.searchParams.values()].filter(long(4)),
    ...[url.username, url.password].filter(long(4)),
    ...url.hostname.split(".").filter(long(16)),
  ];
  return parts.flatMap((part) => [part, decoded(part)]).filter((part) => part !== "" && part !== "/");
}

function decoded(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}
