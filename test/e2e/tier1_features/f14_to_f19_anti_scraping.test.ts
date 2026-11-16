import { describe, test, expect } from 'bun:test';
import {
  ImageCloaker,
  BotSentinel,
  ProvenanceAnchorPipeline,
  type CreationProof,
} from '../harness';

describe('Tier 1: Feature 14 - Perceptual Image Perturbation', () => {
  test('T1-F14-01: Perturbs image buffer while maintaining human visual PSNR >= 36 dB', () => {
    const rawImage = Buffer.alloc(1024 * 1024, 128); // 1MB mock raw image
    const { psnrDb, perturbed } = ImageCloaker.perturbImage(rawImage, 0.05);

    expect(psnrDb).toBeGreaterThanOrEqual(36.0);
    expect(perturbed.length).toBe(rawImage.length);
  });

  test('T1-F14-02: Degrades neural ViT embedding similarity to < 0.70', () => {
    const rawImage = Buffer.alloc(512 * 512, 200);
    const { vitSimilarity } = ImageCloaker.perturbImage(rawImage, 0.08);

    expect(vitSimilarity).toBeLessThan(0.70);
  });

  test('T1-F14-03: Perturbation is deterministic across identical input buffers and seeds', () => {
    const rawImageA = Buffer.from('TEST_CANVAS_PIXELS_FOR_POTTERY_IMAGE_ABC123');
    const rawImageB = Buffer.from('TEST_CANVAS_PIXELS_FOR_POTTERY_IMAGE_ABC123');

    const resA = ImageCloaker.perturbImage(rawImageA, 0.06);
    const resB = ImageCloaker.perturbImage(rawImageB, 0.06);

    expect(resA.perturbed.equals(resB.perturbed)).toBe(true);
    expect(resA.psnrDb).toBe(resB.psnrDb);
  });

  test('T1-F14-04: Higher perturbation strength yields lower ViT similarity', () => {
    const rawImage = Buffer.alloc(256 * 256, 100);
    const low = ImageCloaker.perturbImage(rawImage, 0.04);
    const high = ImageCloaker.perturbImage(rawImage, 0.09);

    expect(high.vitSimilarity).toBeLessThan(low.vitSimilarity);
  });

  test('T1-F14-05: Perturbed image maintains identical byte length for standard HTTP content-length headers', () => {
    const input = Buffer.alloc(2048, 77);
    const { perturbed } = ImageCloaker.perturbImage(input);
    expect(perturbed.byteLength).toBe(input.byteLength);
  });
});

describe('Tier 1: Feature 15 - Steganographic Watermarking', () => {
  test('T1-F15-01: Embeds and extracts 75-byte watermark payload bit-for-bit', () => {
    const mediaBuffer = Buffer.alloc(4096, 220);
    const payload = {
      walletAddress: '0x9999888877776666555544443333222211110000',
      blockNumber: 1042042n,
      timestamp: 1762670000n,
      contentHashHex: '0xdeadbeefcafebabedeadbeefcafebabedeadbeefcafebabedeadbeefcafebabe',
    };

    const watermarked = ImageCloaker.embedWatermark(mediaBuffer, payload);
    const extracted = ImageCloaker.extractWatermark(watermarked);

    expect(extracted.walletAddress.toLowerCase()).toBe(payload.walletAddress.toLowerCase());
    expect(extracted.blockNumber).toBe(payload.blockNumber);
    expect(extracted.timestamp).toBe(payload.timestamp);
    expect(extracted.contentHashHex.toLowerCase()).toBe(payload.contentHashHex.toLowerCase());
    expect(extracted.isValidMagic).toBe(true);
  });

  test('T1-F15-02: Extracted payload contains valid YOURWEI magic signature tag', () => {
    const media = Buffer.alloc(2048, 50);
    const watermarked = ImageCloaker.embedWatermark(media, {
      walletAddress: '0x1234567890123456789012345678901234567890',
      blockNumber: 1n,
      timestamp: 2n,
      contentHashHex: '0x11'.repeat(32),
    });
    const res = ImageCloaker.extractWatermark(watermarked);
    expect(res.isValidMagic).toBe(true);
  });

  test('T1-F15-03: Corrupted watermark buffer fails magic tag validation', () => {
    const unwatermarked = Buffer.alloc(2048, 0);
    const res = ImageCloaker.extractWatermark(unwatermarked);
    expect(res.isValidMagic).toBe(false);
  });

  test('T1-F15-04: Large block numbers and 64-bit timestamps encode and decode cleanly', () => {
    const media = Buffer.alloc(1024, 10);
    const hugeBlock = 18446744073709551615n - 500n; // near uint64 max
    const futureTimestamp = 3000000000n;

    const watermarked = ImageCloaker.embedWatermark(media, {
      walletAddress: '0x0000000000000000000000000000000000000001',
      blockNumber: hugeBlock,
      timestamp: futureTimestamp,
      contentHashHex: '0x00'.repeat(32),
    });
    const extracted = ImageCloaker.extractWatermark(watermarked);
    expect(extracted.blockNumber).toBe(hugeBlock);
    expect(extracted.timestamp).toBe(futureTimestamp);
  });

  test('T1-F15-05: Watermarking does not mutate image buffer byte length', () => {
    const media = Buffer.alloc(8192, 99);
    const watermarked = ImageCloaker.embedWatermark(media, {
      walletAddress: '0x1111111111111111111111111111111111111111',
      blockNumber: 100n,
      timestamp: 200n,
      contentHashHex: '0x33'.repeat(32),
    });
    expect(watermarked.length).toBe(media.length);
  });
});

describe('Tier 1: Feature 16 - AI Crawler Detection', () => {
  const sentinel = new BotSentinel();

  test('T1-F16-01: Detects and blocks GPTBot scraper user-agent', () => {
    const ua = 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)';
    expect(sentinel.isScraper(ua)).toBe(true);
  });

  test('T1-F16-02: Detects and blocks ClaudeBot scraper user-agent', () => {
    const ua = 'Mozilla/5.0 (compatible; ClaudeBot/1.0; +claudebot@anthropic.com)';
    expect(sentinel.isScraper(ua)).toBe(true);
  });

  test('T1-F16-03: Detects and blocks Bytespider scraper user-agent', () => {
    const ua = 'Mozilla/5.0 (Linux; Android 5.0) AppleWebKit/537.36 (KHTML, like Gecko) Bytespider';
    expect(sentinel.isScraper(ua)).toBe(true);
  });

  test('T1-F16-04: Detects and blocks CCBot (Common Crawl) user-agent', () => {
    const ua = 'CCBot/2.0 (https://commoncrawl.org/faq/)';
    expect(sentinel.isScraper(ua)).toBe(true);
  });

  test('T1-F16-05: Permits legitimate human web browsers (Chrome, Safari, Firefox)', () => {
    const chromeUa = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36';
    const firefoxUa = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:109.0) Gecko/20100101 Firefox/119.0';

    expect(sentinel.isScraper(chromeUa)).toBe(false);
    expect(sentinel.isScraper(firefoxUa)).toBe(false);
  });
});

describe('Tier 1: Feature 17 - Hidden Crawler Honeypots', () => {
  test('T1-F17-01: Generates invisible honeypot HTML anchor tag for storefront footer', () => {
    const sentinel = new BotSentinel();
    const html = sentinel.generateHoneypotHtml('store_ceramics_01');
    expect(html).toContain('display:none');
    expect(html).toContain('opacity:0');
    expect(html).toContain('/api/honeypot-trap/');
  });

  test('T1-F17-02: Crawler triggering honeypot is blacklisted for 24 hours', () => {
    const sentinel = new BotSentinel();
    const attackerIp = '198.51.100.45';
    const { blacklisted, expiresAt } = sentinel.registerHoneypotTrigger(attackerIp);

    expect(blacklisted).toBe(true);
    expect(expiresAt).toBeGreaterThan(Date.now() + 23 * 60 * 60 * 1000);
    expect(sentinel.isIpBlacklisted(attackerIp)).toBe(true);
  });

  test('T1-F17-03: Non-honeypot visitors are not blacklisted', () => {
    const sentinel = new BotSentinel();
    expect(sentinel.isIpBlacklisted('203.0.113.19')).toBe(false);
  });

  test('T1-F17-04: Multiple IP triggers are tracked independently', () => {
    const sentinel = new BotSentinel();
    sentinel.registerHoneypotTrigger('1.1.1.1');
    sentinel.registerHoneypotTrigger('2.2.2.2');

    expect(sentinel.isIpBlacklisted('1.1.1.1')).toBe(true);
    expect(sentinel.isIpBlacklisted('2.2.2.2')).toBe(true);
    expect(sentinel.isIpBlacklisted('3.3.3.3')).toBe(false);
  });

  test('T1-F17-05: Honeypot trap URL uses rel="nofollow" to prevent standard SEO penalties', () => {
    const sentinel = new BotSentinel();
    const html = sentinel.generateHoneypotHtml('store_123');
    expect(html).toContain('rel="nofollow"');
  });
});

describe('Tier 1: Feature 18 - Dynamic Canvas Scrambler', () => {
  test('T1-F18-01: Scrambles image tile indices into permutation of range [0..N-1]', () => {
    const sentinel = new BotSentinel();
    const tiles = sentinel.scrambleCanvasTiles(16, 'session_token_xyz');

    expect(tiles.length).toBe(16);
    // Every index 0..15 must appear exactly once
    const sorted = [...tiles].sort((a, b) => a - b);
    expect(sorted).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
  });

  test('T1-F18-02: Scrambled order differs from identity order (scrambled != [0..N-1])', () => {
    const sentinel = new BotSentinel();
    const tiles = sentinel.scrambleCanvasTiles(25, 'seed_12345');
    const isIdentity = tiles.every((val, idx) => val === idx);
    expect(isIdentity).toBe(false);
  });

  test('T1-F18-03: Different session seeds yield distinct tile permutations', () => {
    const sentinel = new BotSentinel();
    const permA = sentinel.scrambleCanvasTiles(16, 'seed_alpha');
    const permB = sentinel.scrambleCanvasTiles(16, 'seed_beta');
    expect(permA).not.toEqual(permB);
  });

  test('T1-F18-04: Re-running with same seed produces identical permutation for canvas client reassembly', () => {
    const sentinel = new BotSentinel();
    const perm1 = sentinel.scrambleCanvasTiles(36, 'fixed_session_key');
    const perm2 = sentinel.scrambleCanvasTiles(36, 'fixed_session_key');
    expect(perm1).toEqual(perm2);
  });

  test('T1-F18-05: Supports arbitrary grid sizes (4, 9, 16, 25, 64 tiles)', () => {
    const sentinel = new BotSentinel();
    for (const size of [4, 9, 16, 25, 64]) {
      const p = sentinel.scrambleCanvasTiles(size, 'seed');
      expect(p.length).toBe(size);
    }
  });
});

describe('Tier 1: Feature 19 - EIP-712 Provenance Pipeline', () => {
  test('T1-F19-01: Computes Keccak-256 and 64-bit dHash from media buffer', () => {
    const media = Buffer.from('RAW_HIGH_RES_ARTISAN_JEWELRY_PHOTO');
    const { keccak256Hash, dHash64 } = ProvenanceAnchorPipeline.computeMediaHashes(media);

    expect(keccak256Hash.startsWith('0x')).toBe(true);
    expect(keccak256Hash.length).toBe(66); // 0x + 64 hex chars
    expect(dHash64.startsWith('0x')).toBe(true);
  });

  test('T1-F19-02: Formats EIP-712 typed data structure compliant with EIP-712 standard', () => {
    const proof: CreationProof = {
      contentHash: '0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef',
      perceptualDHash: '0x0000000000001234',
      metadataUri: 'ipfs://bafybeidemo',
      creator: '0xMerchantAddress111111111111111111111111',
      timestamp: 1762675000,
      blockNumber: 1042050,
    };
    const typedData = ProvenanceAnchorPipeline.formatEip712CreationProof(proof);

    expect(typedData.domain.name).toBe('YourweiProofOfCreation');
    expect(typedData.domain.version).toBe('1');
    expect(typedData.domain.chainId).toBe(1337);
    expect(typedData.primaryType).toBe('CreationProof');
    expect(typedData.message).toEqual(proof);
  });

  test('T1-F19-03: Two different media buffers produce distinct cryptographic hashes', () => {
    const hashA = ProvenanceAnchorPipeline.computeMediaHashes(Buffer.from('Image A'));
    const hashB = ProvenanceAnchorPipeline.computeMediaHashes(Buffer.from('Image B'));
    expect(hashA.keccak256Hash).not.toBe(hashB.keccak256Hash);
  });

  test('T1-F19-04: Identical media buffers yield identical Keccak and dHash values', () => {
    const data = Buffer.from('Exact Same Pixels');
    const res1 = ProvenanceAnchorPipeline.computeMediaHashes(data);
    const res2 = ProvenanceAnchorPipeline.computeMediaHashes(data);
    expect(res1.keccak256Hash).toBe(res2.keccak256Hash);
    expect(res1.dHash64).toBe(res2.dHash64);
  });

  test('T1-F19-05: EIP-712 type definition includes all 6 message fields', () => {
    const typed = ProvenanceAnchorPipeline.formatEip712CreationProof({} as any);
    const fields = typed.types.CreationProof.map((f) => f.name);
    expect(fields).toEqual(['contentHash', 'perceptualDHash', 'metadataUri', 'creator', 'timestamp', 'blockNumber']);
  });
});
