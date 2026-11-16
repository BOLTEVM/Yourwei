import { describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_EDGE_CONFIG, deriveVerificationToken, formatTxtValue, type DnsLookup } from '@yourwei/domain-manager';
import { runCli } from '../src/index';
import { runDomainCommand } from '../src/domain_commands';

const SECRET = 's'.repeat(40);
const M = '0x1111111111111111111111111111111111111111';
const IPS = ['203.0.113.10', '203.0.113.11'];
const env = () => ({ YOURWEI_DOMAIN_TOKEN_SECRET: SECRET, YOURWEI_INGRESS_IPV4: IPS.join(','), YOURWEI_STATE_DIR: mkdtempSync(join(tmpdir(), 'yw-')) });
const nx = () => Object.assign(new Error('nx'), { code: 'ENODATA' });

describe('yourwei domain', () => {
  it('requires a strong secret', async () => {
    const r = await runDomainCommand(['add', 'a.com'], { YOURWEI_DOMAIN_TOKEN_SECRET: 'short' });
    expect(r.code).toBe(1);
    expect(r.message).toContain('YOURWEI_DOMAIN_TOKEN_SECRET');
  });
  it('rejects bad usage and bad domains', async () => {
    const e = env();
    expect((await runDomainCommand(['nope'], e)).code).toBe(1);
    const bad = await runDomainCommand(['add', 'http://x.com', '--store', 's', '--merchant', M], e);
    expect(bad.code).toBe(1);
  });
  it('add prints records and persists state with private permissions; verify reads it back', async () => {
    const e = env();
    const add = await runDomainCommand(['add', 'artisan.com', '--store', 's1', '--merchant', M], e);
    expect(add.code).toBe(0);
    expect(add.message).toContain(IPS[0]!);
    expect(add.message).toContain(IPS[1]!);
    expect(add.message).toContain('_yourwei-verify');
    const file = join(e.YOURWEI_STATE_DIR, 'domains.json');
    expect(JSON.parse(readFileSync(file, 'utf8'))[0].domain).toBe('artisan.com');
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o077).toBe(0);

    const token = deriveVerificationToken({ ...DEFAULT_EDGE_CONFIG, ingressIPv4: IPS, tokenSecret: SECRET }, 'artisan.com', 's1', M);
    const dns: DnsLookup = {
      resolve4: async () => [...IPS],
      resolveCname: async () => Promise.reject(nx()),
      resolveTxt: async () => [[formatTxtValue(token)]],
    };
    const ok = await runDomainCommand(['verify', 'artisan.com'], e, [dns]);
    expect(ok.code).toBe(0);
    expect(ok.message).toContain('dns_verified');

    const down: DnsLookup = { resolve4: async () => Promise.reject(nx()), resolveCname: async () => Promise.reject(nx()), resolveTxt: async () => Promise.reject(nx()) };
    const e2 = { ...e };
    const bad = await runDomainCommand(['verify', 'artisan.com'], e2, [down]);
    expect(bad.code).toBe(2);
    expect(bad.message).toContain('MISSING');
  });
  it('verify of an unregistered domain explains what to do; add is idempotent across runs', async () => {
    const e = env();
    expect((await runDomainCommand(['verify', 'x.com'], e)).message).toContain('domain add');
    await runDomainCommand(['add', 'x.com', '--store', 's1', '--merchant', M], e);
    expect((await runDomainCommand(['add', 'x.com', '--store', 's1', '--merchant', M], e)).code).toBe(0);
    expect((await runDomainCommand(['add', 'x.com', '--store', 's2', '--merchant', M], e)).code).toBe(1);
  });
  it('registrar guide flag and routing through runCli', async () => {
    const e = env();
    const r = await runDomainCommand(['add', 'shop.x.com', '--store', 's1', '--merchant', M, '--registrar', 'cloudflare'], e);
    expect(r.message).toContain('Cloudflare setup');
    expect((await runDomainCommand(['add', 'y.com', '--store', 's1', '--merchant', M, '--registrar', 'bogus'], e)).code).toBe(1);
    expect((await runCli(['bun', 'yourwei', 'init', 'demo'])).code).toBe(0);
  });
});
