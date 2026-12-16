import { sleep } from "./time.ts";

/** Resolves once the address answers with success; throws when it has not done so in time. */
export async function waitUntilOk(url: string, limitMs: number, pauseMs = 200): Promise<void> {
  const end = Date.now() + limitMs;
  do {
    // One request that hangs must not outlast the limit.
    const signal = AbortSignal.timeout(Math.max(1, end - Date.now()));
    const ok = await fetch(url, { signal }).then(
      async (response) => {
        await response.body?.cancel();
        return response.ok;
      },
      () => false,
    );
    if (ok) return;
    await sleep(pauseMs);
  } while (Date.now() < end);
  throw new Error(`${url} did not answer within ${Math.round(limitMs / 1000)} s`);
}
