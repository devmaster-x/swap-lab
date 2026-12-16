/** What the reader needs from a chain. Tests give it a chain of their own. */

export type ContractName = "pool" | "faucet";

export interface BlockInfo {
  number: number;
  hash: string;
  parentHash: string;
  timestampMs: number;
}

export interface ChainEvent {
  blockNumber: number;
  blockHash: string;
  txHash: string;
  logIndex: number;
  contract: ContractName;
  name: string;
  /** Values as text; whole numbers keep every digit. */
  args: Record<string, string>;
}

/** What the pool holds of its two tokens. */
export interface PoolReserves {
  base: bigint;
  quote: bigint;
}

export interface ChainSource {
  head(): Promise<number>;
  /** Null when the chain has no such block. */
  block(number: number): Promise<BlockInfo | null>;
  /**
   * The contracts' events in the blocks `from` to `to`, both included. Fails with `READER_RANGE_FAILED` when the
   * node refuses that many blocks or events, and with another code or none when something else goes wrong.
   */
  events(from: number, to: number): Promise<ChainEvent[]>;
  /**
   * What the pool holds at the end of the block with this hash. Fails with `READER_NODE_LAGGING` when the node
   * does not have that block yet.
   */
  reservesAt(blockHash: string): Promise<PoolReserves>;
}

/** A failure the reader can name; `code` is for logs and alerts. */
export class ReaderError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "ReaderError";
    this.code = code;
  }
}
