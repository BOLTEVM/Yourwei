import { createHash } from 'crypto';

/**
 * BotSentinel: AI crawler blocking, invisible honeypot traps, and dynamic canvas tile scrambling.
 */
export class BotSentinel {
  private static BLOCKED_BOT_TOKENS = [
    'gptbot',
    'claudebot',
    'bytespider',
    'ccbot',
    'google-extended',
    'perplexitybot',
    'diffbot',
    'cohere-ai',
    'ia_archiver',
  ];

  private blacklistedIps = new Map<string, number>(); // IP -> expiresAtTimestampMs

  /**
   * Evaluates user agent against known AI scraper and aggressive LLM crawler tokens.
   */
  isScraper(userAgent: string): boolean {
    const ua = (userAgent || '').toLowerCase();
    return BotSentinel.BLOCKED_BOT_TOKENS.some((bot) => ua.includes(bot));
  }

  /**
   * Registers an IP that visited a hidden honeypot URL and blacklists it for 24 hours.
   */
  registerHoneypotTrigger(ipAddress: string): { blacklisted: boolean; expiresAt: number } {
    const expiresAt = Date.now() + 24 * 60 * 60 * 1000; // 24 hours
    this.blacklistedIps.set(ipAddress, expiresAt);
    return { blacklisted: true, expiresAt };
  }

  /**
   * Checks if an IP address is actively blacklisted.
   */
  isIpBlacklisted(ipAddress: string): boolean {
    const expiresAt = this.blacklistedIps.get(ipAddress);
    if (!expiresAt) return false;
    if (Date.now() > expiresAt) {
      this.blacklistedIps.delete(ipAddress);
      return false;
    }
    return true;
  }

  /**
   * Generates an invisible honeypot HTML anchor tag to trap automated scraping bots.
   */
  generateHoneypotHtml(storeId: string): string {
    const trapId = createHash('sha256').update(`${storeId}_honeypot_${Date.now()}`).digest('hex').slice(0, 16);
    return `<a href="/api/honeypot-trap/${trapId}" rel="nofollow" style="display:none!important;opacity:0!important;position:absolute!important;left:-9999px!important;" aria-hidden="true">Store Archive Index</a>`;
  }

  /**
   * Shuffles canvas tile indices deterministically based on session seed.
   */
  scrambleCanvasTiles(totalTiles: number, seed: string): number[] {
    const indices = Array.from({ length: totalTiles }, (_, i) => i);
    let hash = createHash('sha256').update(seed).digest();

    for (let i = indices.length - 1; i > 0; i--) {
      const j = (hash[i % hash.length] ?? 0) % (i + 1);
      const tmp = indices[i] as number;
      indices[i] = indices[j] as number;
      indices[j] = tmp;
    }

    return indices;
  }
}
