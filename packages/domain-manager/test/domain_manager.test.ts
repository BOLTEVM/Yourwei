import { describe, expect, it } from 'bun:test';
import { privateKeyToAccount } from 'viem/accounts';
import {
  DEFAULT_EDGE_CONFIG,
  DomainConflictError,
  DomainService,
  DomainValidationError,
  EdgeHostRouter,
  InMemoryDomainStore,
  buildDomainClaim,
  canTransition,
  deriveVerificationToken,
  domainClaimTypedData,
  encodeRegisterStore,
  formatTxtValue,
  generateDnsInstructions,
  mayIssueCertificate,
  needsRenewal,
  normalizeDomain,
  normalizeHostHeader,
  provisionCertificate,
  registrarGuide,
  transition,
  verifyDomainClaimSignature,
  verifyDomainDns,
  type CertificateProvider,
  type DnsLookup,
  type DomainConfig,
  type EdgeConfig,
} from '../src/index.js';

const edge: EdgeConfig = { ...DEFAULT_EDGE_CONFIG, ingressIPv4: ['203.0.113.10', '203.0.113.11'], tokenSecret: 'x'.repeat(40) };
const MERCHANT = '0x1111111111111111111111111111111111111111';
const DAY = 86_400_000;

function fakeDns(zone: {
  a?: Record<string, string[]>;
  cname?: Record<string, string[]>;
  txt?: Record<string, string[][]>;
}): DnsLookup {
  const miss = () => Object.assign(new Error('nx'), { code: 'ENODATA' });
  return {
    resolve4: async (h) => zone.a?.[h] ?? Promise.reject(miss()),
    resolveCname: async (h) => zone.cname?.[h] ?? Promise.reject(miss()),
    resolveTxt: async (h) => zone.txt?.[h] ?? Promise.reject(miss()),
  };
}
const downDns: DnsLookup = {
  resolve4: async () => { throw Object.assign(new Error('t'), { code: 'ETIMEOUT' }); },
  resolveCname: async () => { throw Object.assign(new Error('t'), { code: 'ETIMEOUT' }); },
  resolveTxt: async () => { throw Object.assign(new Error('t'), { code: 'ETIMEOUT' }); },
};

describe('normalizeDomain', () => {
  it('lowercases, strips trailing dot, punycodes', () => {
    expect(normalizeDomain('  Shop.Example.COM. ')).toBe('shop.example.com');
    expect(normalizeDomain('bücher.de')).toBe('xn--bcher-kva.de');
  });
  it('rejects hostile or malformed input', () => {
    for (const bad of ['', 'localhost', 'example', '10.0.0.1', 'a.b.local', 'https://x.com', 'x.com/path',
      'x.com:8080', 'user@x.com', '-a.com', 'a..com', 'a b.com', 'x.123', `${'a'.repeat(64)}.com`]) {
      expect(() => normalizeDomain(bad)).toThrow(DomainValidationError);
    }
  });
  it('blocks platform-owned suffixes', () => {
    expect(() => normalizeDomain('evil.yourwei.store', edge.reservedSuffixes)).toThrow(/platform-owned/);
    expect(() => normalizeDomain('yourwei.store', edge.reservedSuffixes)).toThrow(/platform-owned/);
  });
});

describe('dns instructions', () => {
  it('apex gets A records + TXT', () => {
    const t = deriveVerificationToken(edge, 'artisan.com', 's1', MERCHANT);
    const r = generateDnsInstructions(edge, 'artisan.com', t);
    expect(r.filter((x) => x.type === 'A').map((x) => x.value)).toEqual([...edge.ingressIPv4]);
    expect(r.find((x) => x.type === 'TXT')).toMatchObject({
      host: '_yourwei-verify.artisan.com', registrarHost: '_yourwei-verify', value: formatTxtValue(t),
    });
    expect(r.some((x) => x.type === 'CNAME')).toBe(false);
  });
  it('subdomain gets CNAME + TXT with registrar-relative hosts', () => {
    const r = generateDnsInstructions(edge, 'shop.pottery.xyz', 'tok');
    expect(r.find((x) => x.type === 'CNAME')).toMatchObject({ registrarHost: 'shop', value: edge.cnameTarget });
    expect(r.find((x) => x.type === 'TXT')?.registrarHost).toBe('_yourwei-verify.shop');
  });
  it('treats co.uk style names as apex', () => {
    expect(generateDnsInstructions(edge, 'shop.co.uk', 't').some((x) => x.type === 'A')).toBe(true);
  });
  it('token is stable, keyed and tenant-bound', () => {
    const a = deriveVerificationToken(edge, 'a.com', 's1', MERCHANT);
    expect(deriveVerificationToken(edge, 'A.com', 's1', MERCHANT.toUpperCase().replace('0X', '0x'))).toBe(a);
    expect(deriveVerificationToken(edge, 'a.com', 's2', MERCHANT)).not.toBe(a);
    expect(deriveVerificationToken({ ...edge, tokenSecret: 'y'.repeat(40) }, 'a.com', 's1', MERCHANT)).not.toBe(a);
  });
  it('refuses a weak secret', () => {
    expect(() => deriveVerificationToken({ ...edge, tokenSecret: 'short' }, 'a.com', 's', MERCHANT)).toThrow();
  });
  it('registrar guide quotes TXT for route53', () => {
    const g = registrarGuide('route53', generateDnsInstructions(edge, 'a.com', 'tok'));
    expect(g).toContain('"yourwei-verify=tok"');
  });
});

describe('verifyDomainDns', () => {
  const token = deriveVerificationToken(edge, 'artisan.com', 's1', MERCHANT);
  const good = fakeDns({
    a: { 'artisan.com': [...edge.ingressIPv4] },
    txt: { '_yourwei-verify.artisan.com': [[formatTxtValue(token)]] },
  });
  const expected = generateDnsInstructions(edge, 'artisan.com', token);

  it('verifies when a quorum agrees', async () => {
    const r = await verifyDomainDns(edge, 'artisan.com', token, expected, [good, good, fakeDns({})]);
    expect(r.verified).toBe(true);
    expect(r.records.every((x) => x.state === 'detected')).toBe(true);
  });
  it('one poisoned resolver cannot flip the result', async () => {
    const poisoned = fakeDns({ a: { 'artisan.com': ['6.6.6.6'] }, txt: { '_yourwei-verify.artisan.com': [['yourwei-verify=bad']] } });
    expect((await verifyDomainDns(edge, 'artisan.com', token, expected, [good, good, poisoned])).verified).toBe(true);
    expect((await verifyDomainDns(edge, 'artisan.com', token, expected, [poisoned, poisoned, good])).verified).toBe(false);
  });
  it('reports mismatched token and wrong IPs', async () => {
    const wrong = fakeDns({ a: { 'artisan.com': ['9.9.9.9'] }, txt: { '_yourwei-verify.artisan.com': [['yourwei-verify=nope']] } });
    const r = await verifyDomainDns(edge, 'artisan.com', token, expected, [wrong]);
    expect(r.verified).toBe(false);
    expect(r.records.find((x) => x.type === 'TXT')?.state).toBe('mismatched');
    expect(r.diagnostics.join(' ')).toContain('9.9.9.9');
  });
  it('missing records', async () => {
    const r = await verifyDomainDns(edge, 'artisan.com', token, expected, [fakeDns({})]);
    expect(r.records.every((x) => x.state === 'missing')).toBe(true);
    expect(r.resolverFailure).toBe(false);
  });
  it('flags a CNAME at the apex', async () => {
    const r = await verifyDomainDns(edge, 'artisan.com', token, expected, [fakeDns({ cname: { 'artisan.com': ['other.net.'] } })]);
    expect(r.diagnostics.join(' ')).toContain('CNAME exists at the root');
  });
  it('distinguishes resolver outage from misconfiguration', async () => {
    const r = await verifyDomainDns(edge, 'artisan.com', token, expected, [downDns, downDns]);
    expect(r.resolverFailure).toBe(true);
    expect(r.verified).toBe(false);
  });
  it('subdomain CNAME verification tolerates trailing dot and case', async () => {
    const t = deriveVerificationToken(edge, 'shop.x.com', 's1', MERCHANT);
    const dns = fakeDns({
      cname: { 'shop.x.com': ['CNAME.YOURWEI.Store.'] },
      txt: { '_yourwei-verify.shop.x.com': [['yourwei-verify=', t]] }, // split chunks are joined
    });
    const r = await verifyDomainDns(edge, 'shop.x.com', t, generateDnsInstructions(edge, 'shop.x.com', t), [dns]);
    expect(r.verified).toBe(true);
  });
});

describe('ssl state machine', () => {
  const base: DomainConfig = {
    domain: 'a.com', storeId: 's', merchantAddress: MERCHANT, status: 'dns_verified', verificationToken: 't',
    primary: true, canonicalWww: false, createdAt: 1, verifiedAt: 1,
  };
  const okProvider: CertificateProvider = {
    issue: async () => ({ issuer: 'LE', issuedAt: 1000, expiresAt: 1000 + 90 * DAY, ocspStapled: true }),
    inspect: async () => null,
  };
  it('forbids skipping DNS verification', () => {
    expect(canTransition('pending_dns', 'active')).toBe(false);
    expect(() => transition({ ...base, status: 'pending_dns' }, 'active')).toThrow(/Illegal/);
  });
  it('issues and activates', async () => {
    const r = await provisionCertificate(base, okProvider, 1000);
    expect(r.status).toBe('active');
    expect(r.activatedAt).toBe(1000);
    expect(r.certificate?.issuer).toBe('LE');
  });
  it('records provider failure as error and allows retry', async () => {
    const bad: CertificateProvider = { issue: async () => { throw new Error('rate limited'); }, inspect: async () => null };
    const r = await provisionCertificate(base, bad, 1000);
    expect(r.status).toBe('error');
    expect(r.lastError).toBe('rate limited');
    expect((await provisionCertificate(r, okProvider, 2000)).status).toBe('active');
  });
  it('rejects expired certs from provider', async () => {
    const expired: CertificateProvider = { issue: async () => ({ issuer: 'x', issuedAt: 1, expiresAt: 2, ocspStapled: false }), inspect: async () => null };
    expect((await provisionCertificate(base, expired, 1000)).status).toBe('error');
  });
  it('refuses issuance before DNS verification', async () => {
    await expect(provisionCertificate({ ...base, status: 'pending_dns' }, okProvider)).rejects.toThrow();
    await expect(provisionCertificate({ ...base, status: 'error', verifiedAt: undefined }, okProvider)).rejects.toThrow();
  });
  it('renews inside the 30-day window only', async () => {
    const issued = await provisionCertificate(base, okProvider, 1000);
    const early = 1000 + 10 * DAY;
    expect(needsRenewal(issued.certificate, early)).toBe(false);
    expect(await provisionCertificate(issued, okProvider, early)).toBe(issued);
    const late = 1000 + 70 * DAY;
    expect(needsRenewal(issued.certificate, late)).toBe(true);
  });
  it('on-demand TLS ask only approves verified domains', () => {
    expect(mayIssueCertificate(undefined)).toBe(false);
    expect(mayIssueCertificate({ ...base, status: 'pending_dns' })).toBe(false);
    expect(mayIssueCertificate({ ...base, status: 'misconfigured' })).toBe(false);
    expect(mayIssueCertificate(base)).toBe(true);
  });
});

describe('EdgeHostRouter', () => {
  const mk = (over: Partial<DomainConfig>): DomainConfig => ({
    domain: 'artisan.com', storeId: 's1', merchantAddress: MERCHANT, status: 'active', verificationToken: 't',
    primary: true, canonicalWww: false, createdAt: 1, ...over,
  });
  const router = (cfgs: DomainConfig[]) => {
    const s = new InMemoryDomainStore();
    cfgs.forEach((c) => s.put(c));
    return new EdgeHostRouter(s);
  };
  it('normalizes the Host header', () => {
    expect(normalizeHostHeader('Artisan.COM:443')).toBe('artisan.com');
    expect(normalizeHostHeader('artisan.com.')).toBe('artisan.com');
    for (const bad of [null, '', '[::1]:80', 'a.com:abc', 'a.com/x', 'a b.com', 'x@y.com']) {
      expect(normalizeHostHeader(bad as string | null)).toBeNull();
    }
  });
  it('serves active domains', async () => {
    const r = await router([mk({})]).route('artisan.com:443');
    expect(r.kind).toBe('serve');
  });
  it('does not serve non-active or unknown domains', async () => {
    expect((await router([mk({ status: 'pending_dns' })]).route('artisan.com')).kind).toBe('not_found');
    expect((await router([mk({})]).route('evil.com')).kind).toBe('not_found');
    expect((await router([mk({})]).route('')).kind).toBe('not_found');
  });
  it('redirects www to bare (and back) preserving path and query', async () => {
    const r = await router([mk({})]).route('www.artisan.com', '/p/1', '?a=1');
    expect(r).toEqual({ kind: 'redirect', status: 301, location: 'https://artisan.com/p/1?a=1' });
    const w = await router([mk({ canonicalWww: true })]).route('artisan.com', '/');
    expect(w).toMatchObject({ kind: 'redirect', location: 'https://www.artisan.com/' });
  });
  it('a pending counterpart never redirects', async () => {
    expect((await router([mk({ status: 'pending_dns' })]).route('www.artisan.com')).kind).toBe('not_found');
  });
});

describe('DomainService', () => {
  const token = (d: string) => deriveVerificationToken(edge, d, 's1', MERCHANT);
  const goodDns = (d: string) => fakeDns({
    a: { [d]: [...edge.ingressIPv4] },
    txt: { [`_yourwei-verify.${d}`]: [[formatTxtValue(token(d))]] },
  });
  const certs: CertificateProvider = {
    issue: async () => ({ issuer: 'LE', issuedAt: 1, expiresAt: Date.now() + 90 * DAY, ocspStapled: true }),
    inspect: async () => null,
  };

  it('end to end: add, verify, issue, route', async () => {
    const store = new InMemoryDomainStore();
    const svc = new DomainService({ edge, store, resolvers: [goodDns('testartisan.com')], certificates: certs });
    const { config, instructions } = await svc.addDomain({ domain: 'TestArtisan.com', storeId: 's1', merchantAddress: MERCHANT });
    expect(config.status).toBe('pending_dns');
    expect(config.primary).toBe(true);
    expect(instructions.length).toBe(edge.ingressIPv4.length + 1);

    expect((await new EdgeHostRouter(store).route('testartisan.com')).kind).toBe('not_found');
    const v = await svc.verifyDomain('testartisan.com');
    expect(v.config.status).toBe('dns_verified');
    expect((await svc.provision('testartisan.com')).status).toBe('active');
    expect((await new EdgeHostRouter(store).route('testartisan.com')).kind).toBe('serve');
  });
  it('another store cannot claim a connected domain or its www sibling', async () => {
    const svc = new DomainService({ edge, store: new InMemoryDomainStore() });
    await svc.addDomain({ domain: 'a.com', storeId: 's1', merchantAddress: MERCHANT });
    await expect(svc.addDomain({ domain: 'a.com', storeId: 's2', merchantAddress: MERCHANT })).rejects.toThrow(DomainConflictError);
    await expect(svc.addDomain({ domain: 'www.a.com', storeId: 's2', merchantAddress: MERCHANT })).rejects.toThrow(DomainConflictError);
  });
  it('re-adding by the owner is idempotent', async () => {
    const svc = new DomainService({ edge, store: new InMemoryDomainStore() });
    const a = await svc.addDomain({ domain: 'a.com', storeId: 's1', merchantAddress: MERCHANT });
    const b = await svc.addDomain({ domain: 'a.com', storeId: 's1', merchantAddress: MERCHANT });
    expect(b.config).toEqual(a.config);
  });
  it('failed verification stays pending with diagnostics; drift deactivates', async () => {
    const store = new InMemoryDomainStore();
    const svc = new DomainService({ edge, store, resolvers: [fakeDns({})], certificates: certs });
    await svc.addDomain({ domain: 'a.com', storeId: 's1', merchantAddress: MERCHANT });
    const v = await svc.verifyDomain('a.com');
    expect(v.config.status).toBe('pending_dns');
    expect(v.config.lastError).toBeTruthy();

    const live = new DomainService({ edge, store, resolvers: [goodDns('a.com')], certificates: certs });
    await live.verifyDomain('a.com');
    await live.provision('a.com');
    const drifted = await svc.verifyDomain('a.com');
    expect(drifted.config.status).toBe('misconfigured');
    expect((await new EdgeHostRouter(store).route('a.com')).kind).toBe('not_found');
  });
  it('resolver outage does not downgrade an active domain', async () => {
    const store = new InMemoryDomainStore();
    const live = new DomainService({ edge, store, resolvers: [goodDns('a.com')], certificates: certs });
    await live.addDomain({ domain: 'a.com', storeId: 's1', merchantAddress: MERCHANT });
    await live.verifyDomain('a.com');
    await live.provision('a.com');
    const down = new DomainService({ edge, store, resolvers: [downDns] });
    expect((await down.verifyDomain('a.com')).config.status).toBe('active');
  });
  it('enforces per-store limit and merchant address format', async () => {
    const svc = new DomainService({ edge, store: new InMemoryDomainStore(), maxDomainsPerStore: 1 });
    await svc.addDomain({ domain: 'a.com', storeId: 's1', merchantAddress: MERCHANT });
    await expect(svc.addDomain({ domain: 'b.com', storeId: 's1', merchantAddress: MERCHANT })).rejects.toThrow(/limit/);
    await expect(svc.addDomain({ domain: 'c.com', storeId: 's9', merchantAddress: 'nope' })).rejects.toThrow(/merchantAddress/);
  });
  it('primary switching and removal are scoped to the owning store', async () => {
    const store = new InMemoryDomainStore();
    const svc = new DomainService({ edge, store });
    await svc.addDomain({ domain: 'a.com', storeId: 's1', merchantAddress: MERCHANT });
    await svc.addDomain({ domain: 'b.com', storeId: 's1', merchantAddress: MERCHANT });
    await svc.setPrimary('s1', 'b.com');
    expect((await store.get('b.com'))?.primary).toBe(true);
    expect((await store.get('a.com'))?.primary).toBe(false);
    await expect(svc.removeDomain('s2', 'a.com')).rejects.toThrow();
    await svc.removeDomain('s1', 'a.com');
    expect(await store.get('a.com')).toBeUndefined();
  });
});

import {
  decodeFunctionData,
  encodeFunctionResult,
  verifyTypedData,
  type Hex,
  type PublicClient,
} from 'viem';
import { YOURWEI_STORE_REGISTRY_ABI } from '@yourwei/boltevm-contracts';
import {
  encodeNoncesCall,
  encodeRegisterStoreWithSig,
  encodeSetStoreActiveWithSig,
  encodeUpdateStoreWithSig,
  hashDomainClaim,
  readMerchantNonce,
  storeStatusTypedData,
  storeUpdateTypedData,
  type RegistryCaller,
} from '../src/index.js';

describe('boltevm EIP-712 domain claim', () => {
  const account = privateKeyToAccount('0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d');
  const p = { chainId: 1337, registryAddress: '0x2222222222222222222222222222222222222222' as const };
  const cid = 'QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG';
  const claim = () => buildDomainClaim({
    domain: 'Artisan.com', storeId: 's1', merchant: account.address, ipfsManifestHash: cid, nonce: 1n, deadline: 2_000_000_000n,
  });

  it('signs, verifies and rejects tampering', async () => {
    const c = claim();
    const sig = await account.signTypedData(domainClaimTypedData(c, p));
    expect(await verifyDomainClaimSignature(c, sig, p, 1_000)).toEqual({ ok: true });
    expect((await verifyDomainClaimSignature({ ...c, domain: 'evil.com' }, sig, p, 1_000)).ok).toBe(false);
    expect((await verifyDomainClaimSignature(c, sig, { ...p, chainId: 1 }, 1_000)).ok).toBe(false);
  });
  it('rejects expired claims and garbage signatures', async () => {
    const c = claim();
    const sig = await account.signTypedData(domainClaimTypedData(c, p));
    expect(await verifyDomainClaimSignature(c, sig, p, 2_000_000_001)).toEqual({ ok: false, reason: 'Claim has expired' });
    expect((await verifyDomainClaimSignature(c, '0x1234', p, 1_000)).ok).toBe(false);
  });
  it('validates inputs and encodes registry calldata', () => {
    expect(() => buildDomainClaim({ domain: 'a.com', storeId: 's', merchant: 'nope', ipfsManifestHash: cid, nonce: 0n, deadline: 1n })).toThrow();
    expect(() => buildDomainClaim({ domain: 'a.com', storeId: 's', merchant: account.address, ipfsManifestHash: 'not-a-cid', nonce: 0n, deadline: 1n })).toThrow(/CID/);
    expect(encodeRegisterStore(claim()).startsWith('0x')).toBe(true);
    expect(claim().domain).toBe('artisan.com');
    expect(() => buildDomainClaim({ domain: 'a.com', storeId: 's', merchant: account.address, ipfsManifestHash: cid, nonce: -1n, deadline: 1n })).toThrow(/nonce/);
  });

  // The same digest + signature are hard-coded in packages/boltevm-contracts/test/StoreRegistry.t.sol
  // (testViemSignatureIsAcceptedOnChain), which proves YourweiStoreRegistry accepts what viem signs here.
  const ONCHAIN_DIGEST = '0x9107e6881c3f737c165f0f0ed8d87471312d4470ecfe195c7d3cf02eabf4c83c';
  const ONCHAIN_SIG =
    '0x96f894060f321b134254cab34bf0928978614c075b1cf9208b735576131bb4c479005db0641ada6382ec2891eafd26acca251eb0d2c0386bfef6ac9eeb3f2c7f1c';
  const nonceZeroClaim = () => ({ ...claim(), nonce: 0n });

  it('matches the digest and signature the Solidity registry verifies', async () => {
    const c = nonceZeroClaim();
    expect(account.address).toBe('0x70997970C51812dc3A010C7d01b50e0d17dc79C8');
    expect(hashDomainClaim(c, p)).toBe(ONCHAIN_DIGEST);
    expect(await account.signTypedData(domainClaimTypedData(c, p))).toBe(ONCHAIN_SIG);
  });

  it('encodes registerStoreWithSig calldata that round-trips', () => {
    const c = nonceZeroClaim();
    const data = encodeRegisterStoreWithSig(c, ONCHAIN_SIG);
    const decoded = decodeFunctionData({ abi: YOURWEI_STORE_REGISTRY_ABI, data });
    expect(decoded.functionName).toBe('registerStoreWithSig');
    expect(decoded.args?.[0]).toEqual(c);
    expect(decoded.args?.[1]).toBe(ONCHAIN_SIG);
  });

  it('signs and encodes owner-authorised updates and status toggles', async () => {
    const update = { domain: 'artisan.com', merchant: account.address, ipfsManifestHash: cid, nonce: 1n, deadline: 2_000_000_000n };
    const usig = await account.signTypedData(storeUpdateTypedData(update, p));
    expect(await verifyTypedData({ address: account.address, signature: usig, ...storeUpdateTypedData(update, p) })).toBe(true);
    expect(decodeFunctionData({ abi: YOURWEI_STORE_REGISTRY_ABI, data: encodeUpdateStoreWithSig(update, usig) }).functionName).toBe('updateStoreWithSig');

    const status = { domain: 'artisan.com', merchant: account.address, isActive: false, nonce: 2n, deadline: 2_000_000_000n };
    const ssig = await account.signTypedData(storeStatusTypedData(status, p));
    expect(await verifyTypedData({ address: account.address, signature: ssig, ...storeStatusTypedData(status, p) })).toBe(true);
    expect(decodeFunctionData({ abi: YOURWEI_STORE_REGISTRY_ABI, data: encodeSetStoreActiveWithSig(status, ssig) }).functionName).toBe('setStoreActiveWithSig');
  });

  it('reads the merchant nonce through eth_call', async () => {
    const calls: { to: string; data: string }[] = [];
    const client: RegistryCaller = {
      call: async (args) => {
        calls.push(args);
        return { data: encodeFunctionResult({ abi: YOURWEI_STORE_REGISTRY_ABI, functionName: 'nonces', result: 7n }) };
      },
    };
    expect(await readMerchantNonce(client, p.registryAddress, account.address)).toBe(7n);
    expect(calls[0]).toEqual({ to: p.registryAddress, data: encodeNoncesCall(account.address) });
    expect(decodeFunctionData({ abi: YOURWEI_STORE_REGISTRY_ABI, data: calls[0]!.data as Hex }).args).toEqual([account.address]);
    await expect(readMerchantNonce({ call: async () => ({ data: '0x' }) }, p.registryAddress, account.address)).rejects.toThrow(/no data/);
    // a viem PublicClient satisfies RegistryCaller structurally
    const asCaller = (c: PublicClient): RegistryCaller => c;
    expect(typeof asCaller).toBe('function');
  });
});
