import {
  createPublicClient,
  http,
  decodeEventLog,
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  isAddress,
  keccak256,
  parseAbi,
  toHex,
  zeroAddress,
  type Address,
  type Hex,
} from 'viem';
import { YOURWEI_ESCROW_ABI } from '@yourwei/boltevm-contracts';

export type { Address, Hex };

/** Event emitted by YourweiEscrow.createEscrow (not in the shared ABI file). */
export const ESCROW_CREATED_EVENT_ABI = parseAbi([
  'event EscrowCreated(bytes32 indexed escrowId, string orderId, address indexed merchant, address indexed buyer, address token, uint256 amount, bool carrierOracleRequired, uint256 timeoutSeconds)',
]);

export function normalizeAddress(value: string): Address | null {
  return isAddress(value, { strict: false }) ? getAddress(value) : null;
}

export function randomNonce(): Hex {
  return toHex(crypto.getRandomValues(new Uint8Array(32)));
}

/** escrowId = keccak256(abi.encode(storeId, orderId, nonce)). */
export function deriveEscrowId(storeId: string, orderId: string, nonce: Hex): Hex {
  return keccak256(encodeAbiParameters([{ type: 'string' }, { type: 'string' }, { type: 'bytes32' }], [storeId, orderId, nonce]));
}

export interface EscrowTxInput {
  chainId: number;
  escrowAddress: Address;
  escrowId: Hex;
  orderId: string;
  merchant: Address;
  buyer: Address;
  amountWei: bigint;
  carrierOracleRequired: boolean;
  timeoutSeconds: number;
}

/** JSON-safe EIP-1193 transaction request: value is a hex quantity. */
export interface EscrowTxRequest {
  chainId: number;
  to: Address;
  data: Hex;
  value: Hex;
}

/** Native-coin createEscrow call the buyer's wallet sends (token = address(0), value = amount). */
export function buildCreateEscrowTx(input: EscrowTxInput): EscrowTxRequest {
  if (input.amountWei <= 0n) throw new Error('escrow amount must be positive');
  const data = encodeFunctionData({
    abi: YOURWEI_ESCROW_ABI,
    functionName: 'createEscrow',
    args: [
      input.escrowId,
      input.orderId,
      input.merchant,
      input.buyer,
      zeroAddress,
      input.amountWei,
      input.carrierOracleRequired,
      BigInt(input.timeoutSeconds),
    ],
  });
  return { chainId: input.chainId, to: input.escrowAddress, data, value: toHex(input.amountWei) };
}

// ---------------------------------------------------------------------------
// On-chain verification
// ---------------------------------------------------------------------------

export interface ReceiptLog {
  address: Address;
  topics: readonly Hex[];
  data: Hex;
}

export interface ReceiptLike {
  status: 'success' | 'reverted';
  to: Address | null;
  blockNumber: bigint;
  logs: readonly ReceiptLog[];
}

/** The slice of a viem PublicClient used for confirmation. */
export interface EscrowReceiptClient {
  getTransactionReceipt(args: { hash: Hex }): Promise<ReceiptLike>;
  getBlock(args: { blockNumber: bigint }): Promise<{ timestamp: bigint }>;
  getBlockNumber(): Promise<bigint>;
}

export interface ExpectedEscrowPayment {
  txHash: Hex;
  escrowAddress: Address;
  escrowId: Hex;
  orderId: string;
  merchant: Address;
  buyer: Address;
  minAmountWei: bigint;
  carrierOracleRequired: boolean;
  /**
   * Lowest buyer refund timeout the store accepts. The buyer sets `timeoutSeconds` in createEscrow and
   * `claimTimeoutRefund` pays them back once it passes, so a short timeout (e.g. 0) lets a buyer refund
   * right after the order is marked paid. Required on purpose: callers must state the floor.
   */
  minTimeoutSeconds: number;
  /** Reject if the block was mined after this time (quote expiry, unix seconds). */
  notAfterSeconds?: number;
  minConfirmations?: number;
}

export type EscrowVerifyFailure =
  | 'receipt_not_found'
  | 'reverted'
  | 'wrong_contract'
  | 'event_not_found'
  | 'mismatch'
  | 'underpaid'
  | 'timeout_too_short'
  | 'quote_expired'
  | 'insufficient_confirmations';

export type EscrowVerifyResult =
  | { ok: true; amountWei: bigint; blockNumber: bigint; blockTimestamp: number }
  | { ok: false; reason: EscrowVerifyFailure };

const eqAddr = (a: string | null | undefined, b: string): boolean => !!a && a.toLowerCase() === b.toLowerCase();

export async function verifyEscrowPayment(client: EscrowReceiptClient, exp: ExpectedEscrowPayment): Promise<EscrowVerifyResult> {
  let receipt: ReceiptLike;
  try {
    receipt = await client.getTransactionReceipt({ hash: exp.txHash });
  } catch {
    return { ok: false, reason: 'receipt_not_found' };
  }
  if (!receipt) return { ok: false, reason: 'receipt_not_found' };
  if (receipt.status !== 'success') return { ok: false, reason: 'reverted' };
  if (!eqAddr(receipt.to, exp.escrowAddress)) return { ok: false, reason: 'wrong_contract' };

  let found: { amount: bigint; timeoutSeconds: bigint } | null = null;
  let sawEscrowEvent = false;
  for (const log of receipt.logs) {
    if (!eqAddr(log.address, exp.escrowAddress)) continue;
    let decoded;
    try {
      decoded = decodeEventLog({ abi: ESCROW_CREATED_EVENT_ABI, data: log.data, topics: log.topics as [Hex, ...Hex[]] });
    } catch {
      continue;
    }
    const a = decoded.args;
    if (a.escrowId.toLowerCase() !== exp.escrowId.toLowerCase()) continue;
    sawEscrowEvent = true;
    if (
      a.orderId !== exp.orderId ||
      !eqAddr(a.merchant, exp.merchant) ||
      !eqAddr(a.buyer, exp.buyer) ||
      !eqAddr(a.token, zeroAddress) ||
      a.carrierOracleRequired !== exp.carrierOracleRequired
    ) {
      return { ok: false, reason: 'mismatch' };
    }
    found = { amount: a.amount, timeoutSeconds: a.timeoutSeconds };
    break;
  }
  if (!found) return { ok: false, reason: sawEscrowEvent ? 'mismatch' : 'event_not_found' };
  if (found.amount < exp.minAmountWei) return { ok: false, reason: 'underpaid' };
  if (!(exp.minTimeoutSeconds > 0) || found.timeoutSeconds < BigInt(Math.floor(exp.minTimeoutSeconds))) {
    return { ok: false, reason: 'timeout_too_short' };
  }

  const block = await client.getBlock({ blockNumber: receipt.blockNumber });
  const ts = Number(block.timestamp);
  if (exp.notAfterSeconds !== undefined && ts > exp.notAfterSeconds) return { ok: false, reason: 'quote_expired' };

  const minConf = exp.minConfirmations ?? 1;
  if (minConf > 1) {
    const head = await client.getBlockNumber();
    if (head - receipt.blockNumber + 1n < BigInt(minConf)) return { ok: false, reason: 'insufficient_confirmations' };
  }
  return { ok: true, amountWei: found.amount, blockNumber: receipt.blockNumber, blockTimestamp: ts };
}

/** Default JSON-RPC client for confirmation (a viem PublicClient). */
export function createEscrowReceiptClient(rpcUrl: string): EscrowReceiptClient {
  return createPublicClient({ transport: http(rpcUrl) }) as unknown as EscrowReceiptClient;
}
