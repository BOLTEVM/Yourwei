/**
 * Ecosystem bridges for BoltOS 10, BoltBrowser, WeTube Creator Store, and TheGuards Quality Gates.
 */

export class BoltOSBridge {
  static readonly TOOL_ID = 20;
  static readonly DEFAULT_PORTS = [3020, 3021];

  static getRegistrationConfig() {
    return {
      id: this.TOOL_ID,
      name: 'Yourwei Storefront Factory',
      icon: '🏪',
      ports: this.DEFAULT_PORTS,
      desktopShortcut: true,
      liveTile: true,
      category: 'E-Commerce & Sovereign Trade',
    };
  }
}

export class BoltBrowserBridge {
  static resolveProtocol(uri: string): { handled: boolean; targetUrl?: string } {
    if (uri.startsWith('bolt://yourwei')) {
      return { handled: true, targetUrl: 'http://localhost:3020/portal' };
    }
    if (uri.startsWith('yourwei://store/')) {
      const rawDomain = uri.replace('yourwei://store/', '');
      const sanitized = encodeURIComponent(rawDomain);
      return { handled: true, targetUrl: `http://localhost:3021/${sanitized}` };
    }
    return { handled: false };
  }
}

export class WeTubeBridge {
  static calculateCollectorPassDiscount(userPasses: string[], discountBps = 1500): number {
    const hasCreatorPass = userPasses.includes('0xWeTubeCreatorPassContract');
    return hasCreatorPass ? discountBps / 100 : 0;
  }
}

export class TheGuardsQualityGates {
  static evaluateGates(metrics: {
    platformFeeBps: number;
    provenanceAnchored: boolean;
    botBlockRatio: number;
    reentrancyProtected: boolean;
    dataExportComplete: boolean;
  }): Record<string, { pass: boolean; score: number }> {
    return {
      'YW-01': { pass: metrics.platformFeeBps === 0, score: metrics.platformFeeBps === 0 ? 100 : 0 },
      'YW-02': { pass: metrics.provenanceAnchored, score: metrics.provenanceAnchored ? 100 : 0 },
      'YW-03': { pass: metrics.botBlockRatio >= 0.99, score: Math.round(metrics.botBlockRatio * 100) },
      'YW-04': { pass: metrics.reentrancyProtected, score: metrics.reentrancyProtected ? 100 : 0 },
      'YW-05': { pass: metrics.dataExportComplete, score: metrics.dataExportComplete ? 100 : 0 },
    };
  }
}
