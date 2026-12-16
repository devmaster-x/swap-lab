/**
 * A wait that a service asked for. Questions made while it lasts are held back, not refused: each waits the wait
 * out and is then sent once, so what the page asked for still arrives, and nothing is sent to a service that
 * said to wait.
 */

export interface PauseOptions {
  /** How long nothing is sent after a refusal; may depend on what the refusal said. */
  waitMs: number | ((refusal: unknown) => number);
  /** Whether an error is the service asking for the wait. */
  isRefusal: (err: unknown) => boolean;
  /** A clock that only runs forward, so a clock set back cannot hold a wait; milliseconds. */
  now?: () => number;
  /** Waits; rejects with the signal's reason when the signal aborts. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

/** What a page can tell its visitor about the wait: how many questions it is holding back, and for how long. */
export interface PauseState {
  /** Questions held back now. */
  readonly held: number;
  /** The wait, in milliseconds, at the moment a question was last held or the wait was lengthened; 0 when none is held. */
  readonly waitMs: number;
}

const IDLE: PauseState = { held: 0, waitMs: 0 };

export interface Pause {
  /**
   * Sends the question once the wait is over, at once when none is running. When the signal aborts meanwhile,
   * nothing is sent and the signal's reason is thrown. A refusal starts a new wait and is thrown.
   */
  run<T>(ask: () => Promise<T>, signal?: AbortSignal): Promise<T>;
  /** Milliseconds left of the wait; 0 when none is running. */
  leftMs(): number;
  /** What is held now. The same object is given until something changes, so it can be read by a page's store. */
  state(): PauseState;
  /** Calls the listener each time the state changes; returns a function that stops it. */
  subscribe(listener: () => void): () => void;
  /**
   * Calls the listener when a wait that a refusal started is over, so a page can ask again at once and not at its next
   * timed refresh. A wait lengthened meanwhile is over once, at its new end. Nothing is timed while no listener is
   * given; the returned function stops the listener.
   */
  onWaitEnd(listener: () => void): () => void;
}

function sleepUnlessAborted(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const stop = (): void => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", stop);
      resolve();
    }, ms);
    signal?.addEventListener("abort", stop, { once: true });
  });
}

export function pauseOnRefusal({
  waitMs,
  isRefusal,
  now = () => performance.now(),
  sleep = sleepUnlessAborted,
}: PauseOptions): Pause {
  let until = -Infinity;
  const leftMs = (): number => Math.max(0, until - now());
  let current = IDLE;
  const listeners = new Set<() => void>();
  const change = (next: PauseState): void => {
    if (next.held === current.held && next.waitMs === current.waitMs) return;
    current = next;
    for (const listener of [...listeners]) listener();
  };
  async function waitOut(signal?: AbortSignal): Promise<void> {
    // Another refusal met while waiting lengthens the wait, so it is looked at again after each sleep.
    for (let left = leftMs(); left > 0; left = leftMs()) await sleep(left, signal);
  }
  const endListeners = new Set<() => void>();
  let watching: AbortController | null = null;
  /** Tells the end of the wait running now, if anything listens for it and it is not already being watched. */
  function watchEnd(): void {
    if (watching !== null || endListeners.size === 0 || leftMs() === 0) return;
    const own = new AbortController();
    watching = own;
    void waitOut(own.signal).then(
      () => {
        watching = null;
        for (const listener of [...endListeners]) listener();
      },
      () => {
        if (watching === own) watching = null;
      },
    );
  }
  return {
    async run<T>(ask: () => Promise<T>, signal?: AbortSignal): Promise<T> {
      if (leftMs() > 0) {
        change({ held: current.held + 1, waitMs: leftMs() });
        try {
          await waitOut(signal);
        } finally {
          change(current.held > 1 ? { held: current.held - 1, waitMs: current.waitMs } : IDLE);
        }
      }
      if (signal?.aborted) throw signal.reason;
      try {
        return await ask();
      } catch (err) {
        if (isRefusal(err)) {
          until = now() + (typeof waitMs === "function" ? waitMs(err) : waitMs);
          if (current.held > 0) change({ held: current.held, waitMs: leftMs() });
          watchEnd();
        }
        throw err;
      }
    },
    leftMs,
    state: () => current,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    onWaitEnd(listener) {
      endListeners.add(listener);
      watchEnd();
      return () => {
        endListeners.delete(listener);
        if (endListeners.size > 0) return;
        watching?.abort();
        watching = null;
      };
    },
  };
}
