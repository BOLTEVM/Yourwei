import { describe, expect, it } from 'bun:test';
import {
  DEFAULT_EDGE_CONFIG,
  PLATFORM_DOMAIN,
  assertEdgeConfig,
  edgeConfigFromEnv,
  isNonPublicIPv4,
  normalizeDomain,
} from '../src/index.js';

const SECRET = 'z'.repeat(40);

describe('platform domain', () => {
  it('is yourwei.store and owns the CNAME target', () => {
    expect(PLATFORM_DOMAIN).toBe('yourwei.store');
    expect(DEFAULT_EDGE_CONFIG.cnameTarget).toBe('cname.yourwei.store');
  });
  it('reserves the official domain and the earlier lookalikes', () => {
    for (const d of ['yourwei.store', 'shop.yourwei.store', 'cdn.yourwei.store', 'yourwei.shop', 'x.yourwei.network']) {
      expect(() => normalizeDomain(d, DEFAULT_EDGE_CONFIG.reservedSuffixes)).toThrow(/platform-owned/);
    }
    // A merchant domain that merely contains the name is fine.
    expect(normalizeDomain('notyourwei.store', DEFAULT_EDGE_CONFIG.reservedSuffixes)).toBe('notyourwei.store');
  });
});

describe('edge ingress configuration', () => {
  it('ships no default apex IPs (the old ones were GitHub Pages)', () => {
    expect(DEFAULT_EDGE_CONFIG.ingressIPv4).toEqual([]);
    expect(() => assertEdgeConfig({ ...DEFAULT_EDGE_CONFIG, tokenSecret: SECRET })).toThrow(/ingressIPv4/);
  });
  it('reads one consistent config from env', () => {
    const cfg = edgeConfigFromEnv({ YOURWEI_DOMAIN_TOKEN_SECRET: SECRET, YOURWEI_INGRESS_IPV4: ' 203.0.113.10, 203.0.113.11 ' });
    expect(cfg.ingressIPv4).toEqual(['203.0.113.10', '203.0.113.11']);
    expect(cfg.cnameTarget).toBe('cname.yourwei.store');
    const custom = edgeConfigFromEnv({ YOURWEI_DOMAIN_TOKEN_SECRET: SECRET, YOURWEI_INGRESS_IPV4: '203.0.113.10', YOURWEI_CNAME_TARGET: 'edge.yourwei.store' });
    expect(custom.cnameTarget).toBe('edge.yourwei.store');
  });
  it('names the missing variable', () => {
    expect(() => edgeConfigFromEnv({ YOURWEI_INGRESS_IPV4: '203.0.113.10' })).toThrow(/YOURWEI_DOMAIN_TOKEN_SECRET/);
    expect(() => edgeConfigFromEnv({ YOURWEI_DOMAIN_TOKEN_SECRET: SECRET })).toThrow(/YOURWEI_INGRESS_IPV4/);
  });
  it('rejects malformed and non-public addresses', () => {
    for (const bad of ['10.0.0.5', '192.168.1.1', '172.16.0.1', '127.0.0.1', '169.254.1.1', '100.64.0.1', '0.0.0.0', '224.0.0.1', '256.1.1.1', '1.2.3', 'abc']) {
      expect(() => edgeConfigFromEnv({ YOURWEI_DOMAIN_TOKEN_SECRET: SECRET, YOURWEI_INGRESS_IPV4: bad })).toThrow(/ingressIPv4/);
    }
    expect(isNonPublicIPv4('8.8.8.8')).toBe(false);
    expect(isNonPublicIPv4('172.32.0.1')).toBe(false);
  });
  it('rejects an invalid CNAME target', () => {
    expect(() => edgeConfigFromEnv({ YOURWEI_DOMAIN_TOKEN_SECRET: SECRET, YOURWEI_INGRESS_IPV4: '203.0.113.10', YOURWEI_CNAME_TARGET: 'https://x' })).toThrow();
  });
});
