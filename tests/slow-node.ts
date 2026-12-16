/**
 * Stands in front of a local chain and answers as a public node address does: slowly, for a limited number of
 * blocks in one request and, when told to, with events silently left out.
 */

import http from "node:http";
import type { AddressInfo } from "node:net";
import { sleep } from "../utils/time.ts";

export interface SlowNodeOptions {
  /** The node that really answers. */
  target: string;
  /** Added to every answer. */
  delayMs: number;
  /** The most blocks one request for events may cover. */
  maxRange: number;
}

export interface SlowNode {
  url: string;
  /** While true, every second answer to a request for a range of events comes without its events. */
  leavesEventsOut: boolean;
  counts: { requests: number; refused: number; leftOut: number };
  close(): Promise<void>;
}

interface Call {
  id?: unknown;
  method?: string;
  params?: unknown[];
}

/** The number of blocks a request for events covers; null when it names one block by its hash. */
function blocksAsked(call: Call): number | null {
  const filter = call.params?.[0] as { fromBlock?: string; toBlock?: string; blockHash?: string } | undefined;
  if (filter === undefined || filter.blockHash !== undefined) return null;
  return Number(BigInt(filter.toBlock ?? "0x0") - BigInt(filter.fromBlock ?? "0x0")) + 1;
}

export async function startSlowNode(options: SlowNodeOptions): Promise<SlowNode> {
  const counts = { requests: 0, refused: 0, leftOut: 0 };
  let rangeAnswers = 0;
  const node: SlowNode = { url: "", leavesEventsOut: false, counts, close: async () => {} };

  const answer = async (body: string): Promise<string> => {
    counts.requests += 1;
    await sleep(options.delayMs);
    const call = JSON.parse(body) as Call | Call[];
    const range = Array.isArray(call) || call.method !== "eth_getLogs" ? null : blocksAsked(call);
    if (!Array.isArray(call) && range !== null && range > options.maxRange) {
      counts.refused += 1;
      const error = { code: -32_602, message: `eth_getLogs is limited to a ${options.maxRange} range` };
      return JSON.stringify({ jsonrpc: "2.0", id: call.id, error });
    }
    const response = await fetch(options.target, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
    const text = await response.text();
    if (range === null || !node.leavesEventsOut) return text;
    rangeAnswers += 1;
    if (rangeAnswers % 2 === 0) return text;
    const whole = JSON.parse(text) as { result?: unknown[] };
    if (!Array.isArray(whole.result) || whole.result.length === 0) return text;
    counts.leftOut += 1;
    return JSON.stringify({ ...whole, result: [] });
  };

  const server = http.createServer((request, response) => {
    const parts: Buffer[] = [];
    request.on("data", (part: Buffer) => parts.push(part));
    request.on("end", () => {
      answer(Buffer.concat(parts).toString("utf-8")).then(
        (text) => response.writeHead(200, { "content-type": "application/json" }).end(text),
        () => response.writeHead(502).end(),
      );
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.on("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  node.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  node.close = () =>
    new Promise((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    });
  return node;
}
