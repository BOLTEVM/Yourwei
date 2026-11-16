import { encodeAbiParameters, encodeEventTopics, zeroAddress, type Address, type Hex } from 'viem';
import { usdCentsToWei, type PriceOracle } from './price_oracle';
import { ESCROW_CREATED_EVENT_ABI, type EscrowReceiptClient, type ReceiptLike, type ReceiptLog } from './escrow';

/** TEST HELPER: an EscrowCreated log as the contract would emit it. */
export function makeEscrowCreatedLog(args: {
  escrowAddress: Address;
  escrowId: Hex;
  orderId: string;
  merchant: Address;
  buyer: Address;
  amount: bigint;
  carrierOracleRequired: boolean;
  timeoutSeconds: bigint;
  token?: Address;
}): ReceiptLog {
  const topics = encodeEventTopics({
    abi: ESCROW_CREATED_EVENT_ABI,
    eventName: 'EscrowCreated',
    args: { escrowId: args.escrowId, merchant: args.merchant, buyer: args.buyer },
  }) as Hex[];
  const data = encodeAbiParameters(
    [{ type: 'string' }, { type: 'address' }, { type: 'uint256' }, { type: 'bool' }, { type: 'uint256' }],
    [args.orderId, args.token ?? zeroAddress, args.amount, args.carrierOracleRequired, args.timeoutSeconds]
  );
  return { address: args.escrowAddress, topics, data };
}

/** TEST DOUBLE: an in-memory chain answering the three calls confirmation makes. */
export class FakeChainClient implements EscrowReceiptClient {
  readonly receipts = new Map<string, ReceiptLike>();
  readonly blockTimes = new Map<bigint, bigint>();
  head = 0n;
  calls = 0;

  addReceipt(hash: Hex, receipt: ReceiptLike, blockTimestampSeconds: bigint): void {
    this.receipts.set(hash.toLowerCase(), receipt);
    this.blockTimes.set(receipt.blockNumber, blockTimestampSeconds);
    if (receipt.blockNumber > this.head) this.head = receipt.blockNumber;
  }

  async getTransactionReceipt(args: { hash: Hex }): Promise<ReceiptLike> {
    this.calls++;
    const r = this.receipts.get(args.hash.toLowerCase());
    if (!r) throw new Error('TransactionReceiptNotFoundError');
    return r;
  }

  async getBlock(args: { blockNumber: bigint }): Promise<{ timestamp: bigint }> {
    const t = this.blockTimes.get(args.blockNumber);
    if (t === undefined) throw new Error('BlockNotFoundError');
    return { timestamp: t };
  }

  async getBlockNumber(): Promise<bigint> {
    return this.head;
  }
}

/**
 * TEST DOUBLE. Not exported from the package index; tests import it from
 * '@yourwei/payment-rails/testing'. The caller must supply the rate: there is
 * no default.
 */
export class FixedRateOracle implements PriceOracle {
  constructor(
    private readonly rate: { answer: bigint; decimals: number; chainId: number },
    private readonly opts: { now?: () => number; ttlMs?: number } = {}
  ) {}

  async quoteWei(usdCents: number, chainId: number): Promise<{ wei: bigint; rateSource: string; expiresAt: number }> {
    if (chainId !== this.rate.chainId) throw new Error('no rate for chain');
    const now = (this.opts.now ?? Date.now)();
    return {
      wei: usdCentsToWei(usdCents, this.rate.answer, this.rate.decimals),
      rateSource: 'test-fixed',
      expiresAt: now + (this.opts.ttlMs ?? 15 * 60_000),
    };
  }
}
