import { describe, test, expect } from 'bun:test';
import {
  ImageCloaker,
  BotSentinel,
  ProvenanceAnchorPipeline,
} from '../src';

describe('packages/anti-scraping Unit Tests', () => {
  test('Image cloaking preserves length and yields expected PSNR range', () => {
    const raw = Buffer.alloc(1024, 128);
    const result = ImageCloaker.perturbImage(raw, 0.05);
    expect(result.perturbed.length).toBe(raw.length);
    expect(result.psnrDb).toBeGreaterThanOrEqual(36.0);
    expect(result.vitSimilarity).toBeLessThan(0.75);
  });

  test('Steganography watermarking embeds and recovers 75-byte payload with YOURWEI tag', () => {
    const media = Buffer.alloc(2048, 200);
    const payload = {
      walletAddress: '0x1234567890123456789012345678901234567890',
      blockNumber: 1042000n,
      timestamp: 1762680000n,
      contentHashHex: '0x' + 'aa'.repeat(32),
    };
    const watermarked = ImageCloaker.embedWatermark(media, payload);
    const extracted = ImageCloaker.extractWatermark(watermarked);

    expect(extracted.isValidMagic).toBe(true);
    expect(extracted.blockNumber).toBe(1042000n);
    expect(extracted.walletAddress.toLowerCase()).toBe(payload.walletAddress.toLowerCase());
  });

  test('BotSentinel correctly discriminates AI bots from human browsers', () => {
    const sentinel = new BotSentinel();
    expect(sentinel.isScraper('Mozilla/5.0 GPTBot/1.2')).toBe(true);
    expect(sentinel.isScraper('Mozilla/5.0 ClaudeBot/1.0')).toBe(true);
    expect(sentinel.isScraper('Mozilla/5.0 Chrome/128.0.0.0 Safari/537.36')).toBe(false);
  });

  test('Canvas scrambler shuffles tiles deterministically', () => {
    const sentinel = new BotSentinel();
    const order1 = sentinel.scrambleCanvasTiles(16, 'seed_abc');
    const order2 = sentinel.scrambleCanvasTiles(16, 'seed_abc');
    expect(order1).toEqual(order2);
    expect(order1.length).toBe(16);
  });

  test('Provenance anchor pipeline generates valid EIP-712 structured data', () => {
    const proof = {
      contentHash: '0x' + '11'.repeat(32),
      perceptualDHash: '0x' + '22'.repeat(8),
      metadataUri: 'ipfs://bafybeiexample',
      creator: '0xCreatorAddress111111111111111111111111',
      timestamp: 1762680000,
      blockNumber: 1042000,
    };
    const eip712 = ProvenanceAnchorPipeline.formatEip712CreationProof(proof);
    expect(eip712.primaryType).toBe('CreationProof');
    expect(eip712.domain.name).toBe('YourweiProofOfCreation');
  });
});
