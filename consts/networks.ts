/** The only networks the project runs on. A new network is one entry here and one in `DeployConfig.sol`. */

export interface Network {
  chainId: number;
  name: string;
  /** The public address used when no other is set. */
  rpcUrl: string;
  explorerUrl: string | null;
  /** Where a visitor gets the free coin that pays network fees; null where none is needed. */
  gasFaucetsUrl: string | null;
  /** The longest this chain goes without a new block; null where blocks are made only when something happens. */
  longestQuietMs: number | null;
  /** How the chain reader treats this network unless a setting says otherwise. */
  reader: ReaderDefaults;
  /** The network's shared contract that answers many questions in one call; null where there is none. */
  multicall3: `0x${string}` | null;
}

export interface ReaderDefaults {
  /** The most blocks the public address answers for in one request. */
  maxBlockRange: number;
  /** The newest blocks left unread until more have followed them. */
  settleBlocks: number;
  /** This many blocks behind the newest one, the reader is called behind. */
  behindBlocks: number;
}

export const NETWORKS: readonly Network[] = [
  {
    chainId: 31_337,
    name: "Local test chain",
    rpcUrl: "http://127.0.0.1:8545",
    explorerUrl: null,
    gasFaucetsUrl: null,
    longestQuietMs: null,
    // A block is made only for a transaction, so the newest one is read at once.
    reader: { maxBlockRange: 500, settleBlocks: 0, behindBlocks: 10 },
    multicall3: null,
  },
  {
    chainId: 84_532,
    name: "Base Sepolia test network",
    rpcUrl: "https://sepolia.base.org",
    explorerUrl: "https://sepolia.basescan.org",
    gasFaucetsUrl: "https://docs.base.org/base-chain/network-information/network-faucets",
    longestQuietMs: 60_000,
    // A block comes every 0.2 seconds: 5 blocks are one second, 75 are fifteen. The public address refuses
    // more than 200 blocks in one request.
    reader: { maxBlockRange: 200, settleBlocks: 5, behindBlocks: 75 },
    multicall3: "0xca11bde05977b3631167028862be2a173976ca11",
  },
];

export function findNetwork(chainId: number): Network | null {
  return NETWORKS.find((network) => network.chainId === chainId) ?? null;
}
