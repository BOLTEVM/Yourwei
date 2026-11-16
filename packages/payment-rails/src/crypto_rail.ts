import type { PriceOracle } from './price_oracle';

/**
 * Crypto rail helpers. Rates always come from an injected PriceOracle; this
 * module has no prices of its own.
 */
export class CryptoRail {
  /** Quotes a USD amount (integer cents) in wei through the given oracle. */
  static async quote(oracle: PriceOracle, usdCents: number, chainId: number): Promise<{ wei: bigint; rateSource: string; expiresAt: number }> {
    if (!Number.isSafeInteger(usdCents) || usdCents <= 0) throw new Error('usdCents must be a positive integer');
    const q = await oracle.quoteWei(usdCents, chainId);
    if (typeof q.wei !== 'bigint' || q.wei <= 0n) throw new Error('oracle returned a non-positive quote');
    return q;
  }

  /**
   * True when `detectedWei` is at least `expectedWei` minus `slippageToleranceBps`.
   * Overpayment is always accepted. Integer arithmetic only.
   */
  static validatePaymentWithSlippage(expectedWei: bigint, detectedWei: bigint, slippageToleranceBps = 0): { valid: boolean; shortfallWei: bigint } {
    if (!Number.isInteger(slippageToleranceBps) || slippageToleranceBps < 0 || slippageToleranceBps > 10_000) {
      throw new Error('slippage bps out of range');
    }
    const floor = (expectedWei * BigInt(10_000 - slippageToleranceBps)) / 10_000n;
    const shortfallWei = detectedWei >= expectedWei ? 0n : expectedWei - detectedWei;
    return { valid: detectedWei >= floor, shortfallWei };
  }
}
