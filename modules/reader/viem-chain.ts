/** The reader's chain, reached through a node. */

import {
  BlockNotFoundError,
  createPublicClient,
  decodeEventLog,
  encodeFunctionData,
  hexToBigInt,
  http,
  HttpRequestError,
  RpcError,
  RpcRequestError,
  type Hex,
} from "viem";
import { faucetAbi, poolAbi } from "../../consts/abi.ts";
import type { Deployment } from "../../consts/deployment.ts";
import { NODE_REQUESTS } from "../../consts/programs.ts";
import { safeError } from "../../utils/errors.ts";
import { ReaderError, type ChainEvent, type ChainSource, type ContractName } from "./chain.ts";
import type { NodeFacts } from "./service.ts";

/**
 * What a node says in its own words when a request asks for more blocks, or gives more events, than it allows.
 * Each way of saying it is one line; "out of range" says a block number is wrong, not that a range is long.
 */
const RANGE_LIMIT_WORDS = new RegExp(
  [
    String.raw`(?<!out of )\branges?\b`,
    String.raw`\bresponse size\b`,
    String.raw`\bmore than [\d,]+ (?:results|logs|events)\b`,
    String.raw`\btoo many (?:results|logs|events)\b`,
    String.raw`\bmax(?:imum)? (?:results|logs|events)\b`,
    String.raw`\bblock count\b`,
    String.raw`\bblocks? requested\b`,
    String.raw`\bexceed(?:s|ed|ing)? (?:the )?(?:max(?:imum)?|allowed|[\d,]+)\b`,
  ].join("|"),
  "i",
);
/** The status that says a request is too large to answer. */
const TOO_LARGE_STATUS = 413;
/** Statuses that say who is asking or how often, not how much: a smaller request would not help. */
const NOT_ABOUT_SIZE_STATUSES = new Set([401, 403, 408, 429]);
/** JSON-RPC codes of a node that is limited or in trouble, not one that refuses this request: limit exceeded (a rate limit says it too) and internal error. */
const NOT_A_REFUSAL_RPC_CODES = new Set([-32005, -32603]);
/** A node's refusal, of a request for more than one block, in words not known here, is a refused range from this many in a row. */
const UNKNOWN_REFUSALS_BEFORE_SHRINKING = 3;
/** What a node says when it does not have the block asked about. */
const NO_SUCH_BLOCK_WORDS = /\b(?:header|block)\b[^.]*\bnot found\b|\bunknown block\b/i;
/** What a node says when it has the block, but on a chain that is not the one it follows now. */
const NOT_CANONICAL_WORDS = /\bnot currently canonical\b/i;

export interface RawLog {
  address: string;
  data: Hex;
  topics: [Hex, ...Hex[]] | [];
  blockNumber: bigint | null;
  blockHash: string | null;
  transactionHash: string | null;
  logIndex: number | null;
}

/** An event the program does not know is an error: nothing the contracts report may be dropped. */
export function decodeLog(log: RawLog, deployment: Pick<Deployment, "pool" | "faucet">): ChainEvent {
  const address = log.address.toLowerCase();
  let contract: ContractName;
  if (address === deployment.pool.toLowerCase()) contract = "pool";
  else if (address === deployment.faucet.toLowerCase()) contract = "faucet";
  else throw new ReaderError("READER_UNKNOWN_CONTRACT", `an event came from ${log.address}`);
  if (log.blockNumber === null || log.blockHash === null || log.transactionHash === null || log.logIndex === null) {
    throw new ReaderError("READER_PENDING_EVENT", "the node answered with an event that is not in a block yet");
  }
  let decoded: { eventName: string; args: Record<string, unknown> };
  try {
    decoded = decodeEventLog({
      abi: contract === "pool" ? poolAbi : faucetAbi,
      data: log.data,
      topics: log.topics,
      strict: true,
    }) as unknown as typeof decoded;
  } catch {
    throw new ReaderError(
      "READER_UNKNOWN_EVENT",
      `an event of the ${contract} in transaction ${log.transactionHash} cannot be read`,
    );
  }
  return {
    blockNumber: Number(log.blockNumber),
    blockHash: log.blockHash,
    txHash: log.transactionHash,
    logIndex: log.logIndex,
    contract,
    name: decoded.eventName,
    args: Object.fromEntries(Object.entries(decoded.args).map(([key, value]) => [key, String(value)])),
  };
}

/**
 * What the node said in answer to a request, or null when it did not answer: a request that timed out or never
 * reached the node says nothing about what was asked.
 */
function replyOf(err: unknown): string | null {
  if (err instanceof RpcError || err instanceof RpcRequestError) return `${err.shortMessage} ${err.details}`;
  if (err instanceof HttpRequestError && err.status !== undefined) return `${err.shortMessage} ${err.details}`;
  return null;
}

/**
 * Whether the node refused this request, in whatever words: an HTTP 4xx that is not about who asks or how often, or a
 * JSON-RPC error that is not limit exceeded or internal error. An HTTP 5xx, a time-out and a hang-up are a node in
 * trouble: a smaller request would not help, and counting them would shrink the range during every outage.
 */
function refusedRequest(err: unknown): boolean {
  if (err instanceof HttpRequestError) {
    return err.status !== undefined && err.status >= 400 && err.status < 500 && !NOT_ABOUT_SIZE_STATUSES.has(err.status);
  }
  return (err instanceof RpcError || err instanceof RpcRequestError) && !NOT_A_REFUSAL_RPC_CODES.has(err.code);
}

/** True only when the node itself answered that the request asks for too many blocks or too many events. */
export function namesRangeLimit(err: unknown): boolean {
  if (err instanceof HttpRequestError && err.status === TOO_LARGE_STATUS) return true;
  // A refusal of who asks or how often says nothing about size, whatever words its body has.
  if (err instanceof HttpRequestError && err.status !== undefined && NOT_ABOUT_SIZE_STATUSES.has(err.status)) return false;
  return RANGE_LIMIT_WORDS.test(replyOf(err) ?? "");
}

/** The failure of a question about a block's pool, named when the node has no such block or holds another chain. */
function refusedBlock(err: unknown, blockHash: string): unknown {
  const reply = replyOf(err) ?? "";
  if (NO_SUCH_BLOCK_WORDS.test(reply)) return new ReaderError("READER_NODE_LAGGING", `the node does not have block ${blockHash} yet`);
  if (NOT_CANONICAL_WORDS.test(reply)) return new ReaderError("READER_CHAIN_CHANGED", `block ${blockHash} is no longer part of the node's chain`);
  return err;
}

/** An amount as a contract answers it. Where the pool does not exist yet the answer is empty: it holds nothing. */
export function amountFrom(answer: Hex): bigint {
  if (answer === "0x") return 0n;
  if (answer.length !== 66) throw new ReaderError("READER_BAD_ANSWER", "the node's answer is not one amount");
  return hexToBigInt(answer);
}

export function createViemChain(rpcUrl: string, deployment: Deployment): ChainSource & NodeFacts {
  const client = createPublicClient({ transport: http(rpcUrl, NODE_REQUESTS) });
  const address = [deployment.pool, deployment.faucet];
  const decode = (logs: RawLog[]): ChainEvent[] => logs.map((log) => decodeLog(log, deployment));
  /** How many requests for events in a row the node refused in words that are not known here. */
  let unknownRefusals = 0;
  /**
   * What a failed request for events is told as. A node that says the request asks for too much gives a refused
   * range. One that refuses a request for more than one block again and again, in words not known here, is taken
   * to mean the same, so that a provider with other words still gets smaller requests. Any other failure keeps
   * its own name.
   */
  const refusedEvents = (err: unknown, from: number, to: number): unknown => {
    const said = namesRangeLimit(err);
    unknownRefusals = !said && to > from && refusedRequest(err) ? unknownRefusals + 1 : 0;
    const guessed = unknownRefusals >= UNKNOWN_REFUSALS_BEFORE_SHRINKING;
    if (!said && !guessed) return err;
    unknownRefusals = 0;
    const how = said ? "" : ` (refused ${UNKNOWN_REFUSALS_BEFORE_SHRINKING} times in a row, in words not known here)`;
    return new ReaderError("READER_RANGE_FAILED", `the node did not give the events of blocks ${from} to ${to}${how}: ${safeError(err)}`);
  };
  return {
    chainId: () => client.getChainId(),
    hasContract: async (address) => (await client.getCode({ address: address as Hex })) !== undefined,
    poolTokens: async () => {
      const read = (functionName: "baseToken" | "quoteToken") =>
        client.readContract({ address: deployment.pool, abi: poolAbi, functionName });
      return { baseToken: await read("baseToken"), quoteToken: await read("quoteToken") };
    },
    // The library would otherwise repeat an old answer for a few seconds.
    head: async () => Number(await client.getBlockNumber({ cacheTime: 0 })),
    block: async (number) => {
      try {
        const block = await client.getBlock({ blockNumber: BigInt(number) });
        return {
          number,
          hash: block.hash,
          parentHash: block.parentHash,
          timestampMs: Number(block.timestamp) * 1000,
        };
      } catch (err) {
        if (err instanceof BlockNotFoundError) return null;
        throw err;
      }
    },
    events: async (from, to) => {
      // Only the request itself can be a refused range; an event that cannot be read keeps its own name.
      let logs: RawLog[];
      try {
        logs = await client.getLogs({ address, fromBlock: BigInt(from), toBlock: BigInt(to) });
      } catch (err) {
        throw refusedEvents(err, from, to);
      }
      unknownRefusals = 0;
      return decode(logs);
    },
    reservesAt: async (blockHash) => {
      // Asked by hash, and only of the chain that still holds the block: a server without it must refuse.
      const block = { blockHash: blockHash as Hex, requireCanonical: true };
      const held = async (functionName: "baseReserve" | "quoteReserve"): Promise<bigint> => {
        const data = encodeFunctionData({ abi: poolAbi, functionName });
        return amountFrom(await client.request({ method: "eth_call", params: [{ to: deployment.pool, data }, block] }));
      };
      try {
        const [base, quote] = await Promise.all([held("baseReserve"), held("quoteReserve")]);
        return { base, quote };
      } catch (err) {
        throw refusedBlock(err, blockHash);
      }
    },
  };
}
