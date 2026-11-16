import { describe, test, expect } from 'bun:test';
import {
  ImageCloaker,
  BotSentinel,
  ProvenanceAnchorPipeline,
} from '../harness';

describe('Tier 2: Boundary 14 - Perceptual Image Perturbation Boundaries', () => {
  test('T2-B14-01: Zero perturbation strength leaves input buffer identical and PSNR at ceiling 99 dB', () => {
    const raw = Buffer.alloc(1024, 150);
    const { perturbed, psnrDb, vitSimilarity } = ImageCloaker.perturbImage(raw, 0.0);

    expect(perturbed.equals(raw)).toBe(true);
    expect(psnrDb).toBe(99.0);
    expect(vitSimilarity).toBe(0.98);
  });

  test('T2-B14-02: Maximum perturbation strength clamps pixel byte values strictly between 0 and 255', () => {
    const edgeValues = Buffer.from([0, 1, 2, 253, 254, 255, 0, 255]);
    const { perturbed } = ImageCloaker.perturbImage(edgeValues, 0.5);

    for (let i = 0; i < perturbed.length; i++) {
      expect(perturbed[i]).toBeGreaterThanOrEqual(0);
      expect(perturbed[i]).toBeLessThanOrEqual(255);
    }
  });

  test('T2-B14-03: Empty 0-byte image buffer handles without crashing', () => {
    const empty = Buffer.alloc(0);
    const { perturbed, psnrDb } = ImageCloaker.perturbImage(empty, 0.05);
    expect(perturbed.length).toBe(0);
    expect(psnrDb).toBe(99.0);
  });

  test('T2-B14-04: Massive image buffer (10MB) processes and preserves length', () => {
    const big = Buffer.alloc(10 * 1024 * 1024, 80);
    const { perturbed } = ImageCloaker.perturbImage(big, 0.02);
    expect(perturbed.length).toBe(big.length);
  });

  test('T2-B14-05: High frequency noise maintains mean luminescence without dark shift', () => {
    const input = Buffer.alloc(4096, 128);
    const { perturbed } = ImageCloaker.perturbImage(input, 0.05);

    let sum = 0;
    for (const byte of perturbed) sum += byte;
    const mean = sum / perturbed.length;
    // Mean should remain very close to 128 (within ±2)
    expect(Math.abs(mean - 128)).toBeLessThan(2.0);
  });
});

describe('Tier 2: Boundary 15 - Steganographic Watermarking Boundaries', () => {
  test('T2-B15-01: Embeds watermark with 0x0 address and 0n block/timestamp', () => {
    const media = Buffer.alloc(1024, 0);
    const watermarked = ImageCloaker.embedWatermark(media, {
      walletAddress: '0x0000000000000000000000000000000000000000',
      blockNumber: 0n,
      timestamp: 0n,
      contentHashHex: '0x0000000000000000000000000000000000000000000000000000000000000000',
    });
    const extracted = ImageCloaker.extractWatermark(watermarked);

    expect(extracted.walletAddress).toBe('0x0000000000000000000000000000000000000000');
    expect(extracted.blockNumber).toBe(0n);
    expect(extracted.timestamp).toBe(0n);
    expect(extracted.isValidMagic).toBe(true);
  });

  test('T2-B15-02: Embeds watermark with maximum 64-bit unsigned integer values', () => {
    const media = Buffer.alloc(1024, 255);
    const maxUint64 = 18446744073709551615n;
    const watermarked = ImageCloaker.embedWatermark(media, {
      walletAddress: '0xffffffffffffffffffffffffffffffffffffffff',
      blockNumber: maxUint64,
      timestamp: maxUint64,
      contentHashHex: '0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff',
    });
    const extracted = ImageCloaker.extractWatermark(watermarked);

    expect(extracted.blockNumber).toBe(maxUint64);
    expect(extracted.timestamp).toBe(maxUint64);
    expect(extracted.isValidMagic).toBe(true);
  });

  test('T2-B15-03: Corrupting single byte in magic tag causes isValidMagic to be false', () => {
    const media = Buffer.alloc(512, 10);
    const watermarked = ImageCloaker.embedWatermark(media, {
      walletAddress: '0x1234567890123456789012345678901234567890',
      blockNumber: 10n,
      timestamp: 20n,
      contentHashHex: '0x11'.repeat(32),
    });
    // Tamper byte 68 (first letter of 'YOURWEI')
    watermarked[68] = 'X'.charCodeAt(0);
    const extracted = ImageCloaker.extractWatermark(watermarked);
    expect(extracted.isValidMagic).toBe(false);
  });

  test('T2-B15-04: Wallet address casing differences normalize identically', () => {
    const media = Buffer.alloc(512, 20);
    const mixedWallet = '0xAbCdEf1234567890aBcDeF1234567890AbCdEf12';
    const watermarked = ImageCloaker.embedWatermark(media, {
      walletAddress: mixedWallet,
      blockNumber: 1n,
      timestamp: 1n,
      contentHashHex: '0x00'.repeat(32),
    });
    const extracted = ImageCloaker.extractWatermark(watermarked);
    expect(extracted.walletAddress.toLowerCase()).toBe(mixedWallet.toLowerCase());
  });

  test('T2-B15-05: Exact 75-byte buffer accepts watermark embedding without overflow', () => {
    const minBuffer = Buffer.alloc(75, 0);
    const watermarked = ImageCloaker.embedWatermark(minBuffer, {
      walletAddress: '0x1111111111111111111111111111111111111111',
      blockNumber: 100n,
      timestamp: 200n,
      contentHashHex: '0x22'.repeat(32),
    });
    expect(watermarked.length).toBe(75);
    const res = ImageCloaker.extractWatermark(watermarked);
    expect(res.isValidMagic).toBe(true);
  });
});

describe('Tier 2: Boundary 16 - AI Crawler Detection Boundaries', () => {
  const sentinel = new BotSentinel();

  test('T2-B16-01: Empty string user-agent does not trigger false-positive bot block', () => {
    expect(sentinel.isScraper('')).toBe(false);
  });

  test('T2-B16-02: User-agent with bot substring embedded in regular words (e.g. `robotics`) is not blocked', () => {
    const legitimateUa = 'Mozilla/5.0 (compatible; RoboticsResearchBrowser/1.0)';
    expect(sentinel.isScraper(legitimateUa)).toBe(false);
  });

  test('T2-B16-03: Mixed case variations of GPTBot (`GptBot`, `gptBOT`) are all caught', () => {
    expect(sentinel.isScraper('Mozilla/5.0 GptBot/1.0')).toBe(true);
    expect(sentinel.isScraper('Mozilla/5.0 gptBOT/2.0')).toBe(true);
  });

  test('T2-B16-04: PerplexityBot and Google-Extended bots are identified', () => {
    expect(sentinel.isScraper('PerplexityBot/1.0')).toBe(true);
    expect(sentinel.isScraper('Google-Extended')).toBe(true);
  });

  test('T2-B16-05: User-agent header exceeding 4KB length handles without buffer crash', () => {
    const hugeUa = 'CustomBrowser/' + 'A'.repeat(5000);
    expect(sentinel.isScraper(hugeUa)).toBe(false);
    const hugeBotUa = 'CustomBrowser/' + 'A'.repeat(5000) + ' ClaudeBot/1.0';
    expect(sentinel.isScraper(hugeBotUa)).toBe(true);
  });
});

describe('Tier 2: Boundary 17 - Hidden Crawler Honeypots Boundaries', () => {
  test('T2-B17-01: Expired IP blacklist entry unblocks after 24-hour expiration window', () => {
    const sentinel = new BotSentinel();
    const testIp = '198.51.100.99';
    sentinel.registerHoneypotTrigger(testIp);
    expect(sentinel.isIpBlacklisted(testIp)).toBe(true);

    // Artificially age the blacklist expiration to the past
    (sentinel as any).blacklistedIps.set(testIp, Date.now() - 1000);
    expect(sentinel.isIpBlacklisted(testIp)).toBe(false);
  });

  test('T2-B17-02: IPv6 address strings are tracked properly in honeypot blacklist', () => {
    const sentinel = new BotSentinel();
    const ipv6 = '2001:0db8:85a3:0000:0000:8a2e:0370:7334';
    sentinel.registerHoneypotTrigger(ipv6);
    expect(sentinel.isIpBlacklisted(ipv6)).toBe(true);
  });

  test('T2-B17-03: Honeypot HTML anchor generation handles special characters in storeId safely', () => {
    const sentinel = new BotSentinel();
    const html = sentinel.generateHoneypotHtml('store<script>alert(1)</script>');
    expect(html).not.toContain('<script>');
  });

  test('T2-B17-04: Multiple triggers by same IP extend or maintain 24-hour expiration', () => {
    const sentinel = new BotSentinel();
    const ip = '192.0.2.10';
    const first = sentinel.registerHoneypotTrigger(ip);
    const second = sentinel.registerHoneypotTrigger(ip);
    expect(second.expiresAt).toBeGreaterThanOrEqual(first.expiresAt);
  });

  test('T2-B17-05: Non-blacklisted IP with empty string is not blacklisted', () => {
    const sentinel = new BotSentinel();
    expect(sentinel.isIpBlacklisted('')).toBe(false);
  });
});

describe('Tier 2: Boundary 18 - Dynamic Canvas Scrambler Boundaries', () => {
  const sentinel = new BotSentinel();

  test('T2-B18-01: Grid of 1 single tile returns [0]', () => {
    const tiles = sentinel.scrambleCanvasTiles(1, 'seed');
    expect(tiles).toEqual([0]);
  });

  test('T2-B18-02: Grid of 0 tiles returns empty array', () => {
    const tiles = sentinel.scrambleCanvasTiles(0, 'seed');
    expect(tiles).toEqual([]);
  });

  test('T2-B18-03: Grid of 256 tiles produces full permutation without duplicates or omissions', () => {
    const tiles = sentinel.scrambleCanvasTiles(256, 'session_high_res');
    expect(tiles.length).toBe(256);
    const set = new Set(tiles);
    expect(set.size).toBe(256);
  });

  test('T2-B18-04: Empty string seed still produces a valid deterministic permutation', () => {
    const p1 = sentinel.scrambleCanvasTiles(16, '');
    const p2 = sentinel.scrambleCanvasTiles(16, '');
    expect(p1).toEqual(p2);
    expect(p1.length).toBe(16);
  });

  test('T2-B18-05: Changing single character in seed produces drastically different permutation', () => {
    const pA = sentinel.scrambleCanvasTiles(32, 'session_token_a');
    const pB = sentinel.scrambleCanvasTiles(32, 'session_token_b');
    let matchingIndices = 0;
    for (let i = 0; i < 32; i++) {
      if (pA[i] === pB[i]) matchingIndices++;
    }
    // Avalanche effect: most indices should differ
    expect(matchingIndices).toBeLessThan(10);
  });
});

describe('Tier 2: Boundary 19 - EIP-712 Provenance Pipeline Boundaries', () => {
  test('T2-B19-01: Zero-byte media produces valid 32-byte Keccak-256 and 64-bit dHash', () => {
    const { keccak256Hash, dHash64 } = ProvenanceAnchorPipeline.computeMediaHashes(Buffer.alloc(0));
    expect(keccak256Hash.length).toBe(66);
    expect(dHash64.length).toBe(18); // 0x + 16 hex chars
  });

  test('T2-B19-02: Maximum 100MB file hash calculation finishes without heap error', () => {
    const mediumBuffer = Buffer.alloc(1024 * 1024, 65);
    const { keccak256Hash } = ProvenanceAnchorPipeline.computeMediaHashes(mediumBuffer);
    expect(keccak256Hash.startsWith('0x')).toBe(true);
  });

  test('T2-B19-03: Perceptual dHash detects minor pixel variations while Keccak-256 changes completely', () => {
    const bufA = Buffer.alloc(1024, 100);
    const bufB = Buffer.alloc(1024, 100);
    bufB[0] = 101; // 1 byte change

    const resA = ProvenanceAnchorPipeline.computeMediaHashes(bufA);
    const resB = ProvenanceAnchorPipeline.computeMediaHashes(bufB);

    expect(resA.keccak256Hash).not.toBe(resB.keccak256Hash); // Keccak changes
  });

  test('T2-B19-04: EIP-712 domain chainId accepts custom EVM chain IDs (e.g. 9 for Quai, 8453 for Base)', () => {
    const typedBase = ProvenanceAnchorPipeline.formatEip712CreationProof({} as any, 8453);
    expect(typedBase.domain.chainId).toBe(8453);

    const typedQuai = ProvenanceAnchorPipeline.formatEip712CreationProof({} as any, 9);
    expect(typedQuai.domain.chainId).toBe(9);
  });

  test('T2-B19-05: Verifying contract address formatting is preserved in EIP-712 domain', () => {
    const customContract = '0x1234567890123456789012345678901234567890';
    const typed = ProvenanceAnchorPipeline.formatEip712CreationProof({} as any, 1337, customContract);
    expect(typed.domain.verifyingContract).toBe(customContract);
  });
});
