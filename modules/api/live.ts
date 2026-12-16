/**
 * Tells listening pages that the data changed, so they ask again. Sends no data of its own.
 * Uses server-sent events: one plain request that stays open.
 */

import type { ServerResponse } from "node:http";

/** A listener that lets this much pile up is not reading. */
const MOST_UNSENT_BYTES = 64 * 1024;

export interface LiveOptions {
  /** A short text that differs whenever the data does. */
  version(): string;
  pollMs: number;
  /** How often a silent connection is kept open. */
  heartbeatMs: number;
  maxListeners: number;
  /** The most connections one visitor may keep open; 0 = no limit. */
  maxPerVisitor: number;
  onError(err: unknown): void;
}

export interface LiveFeed {
  /** False when no more listeners fit, or this visitor already has as many as one may. */
  add(response: ServerResponse, headers: Record<string, string>, visitor: string): boolean;
  /** Looks for a change now; runs by itself while anyone listens. */
  check(): void;
  readonly listeners: number;
  close(): void;
}

export function createLiveFeed(options: LiveOptions): LiveFeed {
  const clients = new Set<ServerResponse>();
  const open = new Map<string, number>();
  let current = "";
  let timers: NodeJS.Timeout[] = [];

  const message = (): string => `event: change\ndata: ${JSON.stringify({ version: current })}\n\n`;

  function send(response: ServerResponse, text: string): void {
    if (response.writableLength > MOST_UNSENT_BYTES) {
      drop(response);
      response.destroy();
      return;
    }
    response.write(text);
  }

  function readVersion(): string {
    try {
      return options.version();
    } catch (err) {
      options.onError(err);
      return current;
    }
  }

  function check(): void {
    const version = readVersion();
    if (version === current) return;
    current = version;
    for (const client of clients) send(client, message());
  }

  function start(): void {
    timers = [
      setInterval(check, options.pollMs),
      setInterval(() => {
        for (const client of clients) send(client, ": still here\n\n");
      }, options.heartbeatMs),
    ];
  }

  function stop(): void {
    for (const timer of timers) clearInterval(timer);
    timers = [];
  }

  function drop(response: ServerResponse): void {
    if (clients.delete(response) && clients.size === 0) stop();
  }

  return {
    add(response, headers, visitor) {
      if (clients.size >= options.maxListeners) return false;
      const own = open.get(visitor) ?? 0;
      if (options.maxPerVisitor > 0 && own >= options.maxPerVisitor) return false;
      open.set(visitor, own + 1);
      response.on("close", () => {
        const left = (open.get(visitor) ?? 1) - 1;
        if (left === 0) open.delete(visitor);
        else open.set(visitor, left);
      });
      check();
      response.writeHead(200, {
        ...headers,
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-store, no-transform",
        "X-Accel-Buffering": "no",
      });
      // A page that reconnects hears the state at once and so misses nothing.
      response.write(`retry: 3000\n\n${message()}`);
      clients.add(response);
      response.on("close", () => drop(response));
      if (clients.size === 1) start();
      return true;
    },
    check,
    get listeners() {
      return clients.size;
    },
    close() {
      stop();
      for (const client of clients) client.end();
      clients.clear();
    },
  };
}
