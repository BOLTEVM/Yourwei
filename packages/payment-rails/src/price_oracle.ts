import { createPublicClient, http, type Address } from 'viem';

/**
 * Converts a USD amount (integer cents) into native-coin wei for a chain.
 * Implementations must read a live source; there are no built-in rates.
 */
export interface PriceOracle {
  quoteWei(usdCents: number, chainId: number): Promise<{ wei: bigint; rateSource: string; expiresAt: number }>;
}

export class PriceUnavailableError extends Error {
  constructor(readonly reason: string) {
    super(`price unavailable: ${reason}`);
  }
}

/** wei = ceil(cents * 10^dec * 1e18 / (answer * 100)). Rounds up so the merchant is never short. */
export function usdCentsToWei(usdCents: number, answer: bigint, decimals: number): bigint {
  if (!Number.isSafeInteger(usdCents) || usdCents < 0) throw new Error('usdCents must be a non-negative integer');
  if (answer <= 0n) throw new PriceUnavailableError('non_positive_answer');
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36) throw new PriceUnavailableError('bad_decimals');
  const num = BigInt(usdCents) * 10n ** BigInt(decimals) * 10n ** 18n;
  const den = answer * 100n;
  return (num + den - 1n) / den;
}

export const CHAINLINK_AGGREGATOR_V3_ABI = [
  { type: 'function', name: 'decimals', inputs: [], outputs: [{ name: '', type: 'uint8' }], stateMutability: 'view' },
  {
    type: 'function',
    name: 'latestRoundData',
    inputs: [],
    outputs: [
      { name: 'roundId', type: 'uint80' },
      { name: 'answer', type: 'int256' },
      { name: 'startedAt', type: 'uint256' },
      { name: 'updatedAt', type: 'uint256' },
      { name: 'answeredInRound', type: 'uint80' },
    ],
    stateMutability: 'view',
  },
] as const;

/** The slice of a viem PublicClient the oracle uses (eth_call via readContract). */
export interface FeedReadClient {
  readContract(args: {
    address: Address;
    abi: typeof CHAINLINK_AGGREGATOR_V3_ABI;
    functionName: 'decimals' | 'latestRoundData';
  }): Promise<unknown>;
}

export interface ChainlinkFeedConfig {
  /** NATIVE/USD aggregator address on that chain. */
  feed: Address;
  client: FeedReadClient;
}

export interface ChainlinkFeedOracleOptions {
  feeds: Record<number, ChainlinkFeedConfig>;
  /** Reject rounds older than this. Default 3600 s (typical ETH/USD heartbeat). */
  maxAgeSeconds?: number;
  /** How long a quote stays valid. Default 15 min. */
  quoteTtlMs?: number;
  now?: () => number;
}

/** Reads a Chainlink AggregatorV3 feed with staleness and sanity checks. */
export class ChainlinkFeedOracle implements PriceOracle {
  private readonly decimalsCache = new Map<number, number>();
  private readonly now: () => number;

  constructor(private readonly opts: ChainlinkFeedOracleOptions) {
    this.now = opts.now ?? Date.now;
  }

  /** Convenience: one feed reached over JSON-RPC. */
  static fromRpc(chainId: number, rpcUrl: string, feed: Address, opts: Omit<ChainlinkFeedOracleOptions, 'feeds'> = {}): ChainlinkFeedOracle {
    const client = createPublicClient({ transport: http(rpcUrl) }) as unknown as FeedReadClient;
    return new ChainlinkFeedOracle({ ...opts, feeds: { [chainId]: { feed, client } } });
  }

  async quoteWei(usdCents: number, chainId: number): Promise<{ wei: bigint; rateSource: string; expiresAt: number }> {
    const cfg = this.opts.feeds[chainId];
    if (!cfg) throw new PriceUnavailableError('no_feed_for_chain');

    let decimals = this.decimalsCache.get(chainId);
    if (decimals === undefined) {
      const d = await cfg.client.readContract({ address: cfg.feed, abi: CHAINLINK_AGGREGATOR_V3_ABI, functionName: 'decimals' });
      decimals = Number(d);
      if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36) throw new PriceUnavailableError('bad_decimals');
      this.decimalsCache.set(chainId, decimals);
    }

    const round = await cfg.client.readContract({ address: cfg.feed, abi: CHAINLINK_AGGREGATOR_V3_ABI, functionName: 'latestRoundData' });
    if (!Array.isArray(round) || round.length < 5) throw new PriceUnavailableError('malformed_round');
    const [roundId, answer, , updatedAt, answeredInRound] = round as [bigint, bigint, bigint, bigint, bigint];
    if (typeof answer !== 'bigint' || answer <= 0n) throw new PriceUnavailableError('non_positive_answer');
    if (typeof updatedAt !== 'bigint' || updatedAt === 0n) throw new PriceUnavailableError('round_incomplete');
    if (answeredInRound < roundId) throw new PriceUnavailableError('stale_round');
    const nowSec = BigInt(Math.floor(this.now() / 1000));
    const maxAge = BigInt(this.opts.maxAgeSeconds ?? 3600);
    if (updatedAt > nowSec + 60n) throw new PriceUnavailableError('round_in_future');
    if (nowSec - updatedAt > maxAge) throw new PriceUnavailableError('stale_price');

    return {
      wei: usdCentsToWei(usdCents, answer, decimals),
      rateSource: `chainlink:${chainId}:${cfg.feed}:round:${roundId.toString()}`,
      expiresAt: this.now() + (this.opts.quoteTtlMs ?? 15 * 60 * 1000),
    };
  }
}
