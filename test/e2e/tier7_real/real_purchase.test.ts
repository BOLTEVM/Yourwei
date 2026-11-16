/**
 * Tier 7: real end-to-end purchases against the REAL packages. No harness copies.
 *
 *   forge-compiled YourweiEscrow + YourweiStoreRegistry (+ a test-only mock
 *   Chainlink aggregator) deployed on anvil
 *   -> lint-gated publishSite into SqlitePublishedSiteStore
 *   -> DomainService on SqliteDomainStore (fake DNS resolvers, fake certificate provider)
 *   -> createEdgeHandler with createCommerceRouter on SqliteOrderStore,
 *      the crypto rail on anvil via ChainlinkFeedOracle, Stripe on a local fake server
 *   -> real Requests with Host: <custom domain>, real transactions signed with viem.
 *
 * The tier skips cleanly (with the reason in the describe name) when Foundry is
 * not installed, so CI without anvil/forge stays green.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_EDGE_CONFIG,
  DomainService,
  buildDomainClaim,
  deriveVerificationToken,
  domainClaimTypedData,
  encodeRegisterStore,
  encodeRegisterStoreWithSig,
  formatTxtValue,
  hashDomainClaim,
  readMerchantNonce,
  verifyDomainClaimSignature,
  type CertificateProvider,
  type DnsLookup,
  type EdgeConfig,
} from '@yourwei/domain-manager';
import { SqliteDomainStore } from '@yourwei/domain-manager/sqlite_domain_store';
import { StorePoliciesSchema } from '@yourwei/core';
import { ChainlinkFeedOracle } from '@yourwei/payment-rails';
import { YOURWEI_ESCROW_ABI, YOURWEI_STORE_REGISTRY_ABI } from '@yourwei/boltevm-contracts';
import {
  PageLayoutTreeSchema,
  TEMPLATE_MEDIA_PREFIX,
  createSiteFromTemplate,
  lintSiteForPublish,
  removeBlock,
  updateBlockProps,
  type PageLayoutTree,
  type SiteManifest,
} from '@yourwei/site-builder';
import { SqlitePublishedSiteStore, createEdgeHandler, publishSite } from '@yourwei/storefront-runtime';
import { SqliteOrderStore, createCommerceRouter } from '../../../apps/storefront-runtime/src/commerce';
import { CHAIN_ID, chainCtx, compileContracts, detectToolchain, revertName, startAnvil, type Anvil, type ChainCtx, type CompiledContracts, type Who } from './chain';
import { startFakeStripe, type FakeStripe } from './fake_stripe';
import { decodeFunctionData, encodeFunctionData, type Address, type Hex } from './viem';

const toolchain = detectToolchain();
/** Per-test timeout: each test sends several real transactions. */
const T = 30_000;
const TIER = toolchain.ok ? 'tier7 (real anvil + real packages)' : `tier7 SKIPPED: ${toolchain.reason}`;

// ---------------------------------------------------------------------------
// Store fixture
// ---------------------------------------------------------------------------

const DOMAIN = 'kilnworks.com';
const STORE = 'store_kilnworks';
const CID = 'QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG';
const FEED_DECIMALS = 8;
const ETH_USD = 3_000n * 10n ** 8n; // $3,000.00000000 per ETH, set on the mock feed by the test
const MOON_JAR = { productId: 'prod_moonjar', slug: 'moon-jar', title: 'Ash-glaze Moon Jar', description: 'Ash glaze over iron-rich stoneware.', priceCents: 18_500, currency: 'USD' as const, imageUrl: `https://cdn.yourwei.store/m/${STORE}/moonjar.jpg`, imageAlt: 'Moon jar', inventory: 40, kind: 'physical' as const };
const GUIDE = { productId: 'prod_glazeguide', slug: 'glaze-guide', title: 'Glaze Recipe Guide', description: 'Forty tested cone-6 glaze recipes.', priceCents: 1_200, currency: 'USD' as const, inventory: null, kind: 'digital' as const };
const LESSON = { serviceId: 'svc_wheel_lesson', title: 'Private wheel-throwing lesson', durationMinutes: 90, depositCents: 2_500, timezone: 'America/New_York' };

/** The independent_creator template with the merchant's edits, cleaned up until lint passes. */
function buildHome(): PageLayoutTree {
  let tree = createSiteFromTemplate('independent_creator', { storeId: STORE, storeName: 'Kilnworks', now: 1_700_000_000_000 });
  const byType = (t: string) => tree.blocks.find((b) => b.type === t)!;
  tree = updateBlockProps(tree, byType('HERO').id, { heading: 'Stoneware from the Kilnworks studio' });
  tree = updateBlockProps(tree, byType('PRODUCT_GRID').id, {
    products: [{
      productId: MOON_JAR.productId, title: MOON_JAR.title, slug: MOON_JAR.slug, basePriceCents: MOON_JAR.priceCents, currency: 'USD',
      mediaUrl: MOON_JAR.imageUrl, altText: 'Moon jar', badges: [], inventoryQuantity: MOON_JAR.inventory, requiresShipping: true, variantsCount: 1,
    }],
  });
  tree = updateBlockProps(tree, byType('SERVICE_BOOKING').id, { title: LESSON.title, serviceId: LESSON.serviceId });
  // Template sample sections (testimonials, FAQ, story) would publish invented content: removed.
  for (const id of tree.blocks.filter((b) => ['STORY', 'TESTIMONIAL', 'FAQ'].includes(b.type)).map((b) => b.id)) tree = removeBlock(tree, id);
  tree = PageLayoutTreeSchema.parse(JSON.parse(JSON.stringify(tree).split(TEMPLATE_MEDIA_PREFIX).join(`https://cdn.yourwei.store/m/${STORE}/`)));
  const anchors = new Set(tree.blocks.map((b) => (b.props && 'anchorId' in b.props ? `#${String(b.props.anchorId)}` : '')));
  const keep = (url: string) => !url.startsWith('#') || anchors.has(url);
  tree.header.props.navLinks = tree.header.props.navLinks.filter((l) => keep(l.url));
  tree.footer.props.columns = tree.footer.props.columns.map((c) => ({ ...c, links: c.links.filter((l) => keep(l.url)) }));
  tree.seo = { ...tree.seo, description: 'Hand-thrown stoneware and wheel-throwing lessons from the Kilnworks studio.' };
  return PageLayoutTreeSchema.parse(tree);
}

function buildManifest(merchant: Address, escrow: Address): SiteManifest {
  return {
    storeId: STORE,
    storeName: 'Kilnworks',
    pages: [buildHome()],
    products: [MOON_JAR, GUIDE],
    services: [LESSON],
    legal: { privacy: true, terms: true, returns: true },
    policies: StorePoliciesSchema.parse({
      storeId: STORE,
      returnPolicy: { returnWindowDays: 30 },
      shippingPolicy: {},
      privacyPolicy: { zeroTrackingPromise: true, noThirdPartyAnalytics: true },
      disputeResolution: {},
      updatedAt: new Date('2026-11-01T00:00:00Z'),
    }),
    contactEmail: 'studio@kilnworks.com',
    payments: { fiat: true, crypto: true, merchantAddress: merchant, chainId: CHAIN_ID, escrowAddress: escrow },
  };
}

/** Independent arithmetic (not the product's helper): ceil(cents * 10^dec * 1e18 / (answer * 100)). */
function expectedWei(cents: number): bigint {
  const num = BigInt(cents) * 10n ** BigInt(FEED_DECIMALS) * 10n ** 18n;
  const den = ETH_USD * 100n;
  return (num + den - 1n) / den;
}

// ---------------------------------------------------------------------------
// Shared state
// ---------------------------------------------------------------------------

let tmp = '';
let anvil: Anvil | undefined;
let chain: ChainCtx;
let compiled: CompiledContracts;
let stripe: FakeStripe | undefined;
let deployer: Who, merchant: Who, buyer: Who, relayer: Who, squatter: Who, oracle: Who;
let escrow: Address, otherEscrow: Address, registry: Address, feed: Address;
let sites: SqlitePublishedSiteStore | undefined;
let domains: SqliteDomainStore | undefined;
let orders: SqliteOrderStore | undefined;
let edge: ReturnType<typeof createEdgeHandler>;
const commerceLog: Array<{ level: string; msg: string; data?: Record<string, unknown> }> = [];
/** Commerce clock. Follows wall time (which anvil also uses) plus a skew a test may set. */
let skewMs = 0;
const clock = () => Date.now() + skewMs;

const edgeCfg: EdgeConfig = { ...DEFAULT_EDGE_CONFIG, ingressIPv4: ['203.0.113.10'], tokenSecret: 'tier7-edge-secret-'.padEnd(48, 's') };

function dnsFor(domain: string, merchantAddress: string): DnsLookup[] {
  const token = deriveVerificationToken(edgeCfg, domain, STORE, merchantAddress);
  const nx = () => Object.assign(new Error('not found'), { code: 'ENODATA' });
  const r: DnsLookup = {
    resolve4: async (h) => (h === domain ? [...edgeCfg.ingressIPv4] : Promise.reject(nx())),
    resolveCname: async () => Promise.reject(nx()),
    resolveTxt: async (h) => (h === `${edgeCfg.challengeLabel}.${domain}` ? [[formatTxtValue(token)]] : Promise.reject(nx())),
  };
  return [r, r, r];
}

const certificates: CertificateProvider = {
  issue: async () => ({ issuer: 'Test CA (tier7)', issuedAt: Date.now(), expiresAt: Date.now() + 90 * 86_400_000, ocspStapled: false }),
  inspect: async () => null,
};

async function api(path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json: Record<string, unknown> }> {
  const init: RequestInit = body === undefined
    ? { method: 'GET', headers: { host: DOMAIN, ...headers } }
    : { method: 'POST', headers: { host: DOMAIN, 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) };
  const res = await edge(new Request(`http://edge.internal/api/commerce/${path}`, init), { remoteAddress: '198.51.100.7' });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json };
}

async function webhook(payload: string, signature: string) {
  return api('webhooks/stripe', payload, { 'stripe-signature': signature });
}

interface CryptoCheckout {
  orderId: string;
  tx: { chainId: number; to: Address; data: Hex; value: Hex };
  quote: { wei: string; rateSource: string; expiresAt: number; totalCents: number };
}

async function checkoutCrypto(items: Array<{ productId: string; qty: number }>, who: Who = buyer): Promise<CryptoCheckout> {
  const r = await api('checkout/crypto', { items, buyerAddress: who.address });
  if (r.status !== 200) throw new Error(`checkout/crypto ${r.status}: ${JSON.stringify(r.json)}`);
  return r.json as unknown as CryptoCheckout;
}

function escrowArgs(data: Hex) {
  const d = decodeFunctionData({ abi: YOURWEI_ESCROW_ABI, data });
  if (d.functionName !== 'createEscrow') throw new Error(`unexpected call ${d.functionName}`);
  return d.args;
}

async function setFeed(updatedAtSeconds: number) {
  await chain.send(deployer.wallet, {
    to: feed,
    data: encodeFunctionData({ abi: compiled.aggregator.abi, functionName: 'setRound', args: [ETH_USD, BigInt(updatedAtSeconds)] }),
  });
}

async function readEscrow(escrowId: Hex) {
  return chain.pub.readContract({ address: escrow, abi: YOURWEI_ESCROW_ABI, functionName: 'getEscrow', args: [escrowId] });
}

// ---------------------------------------------------------------------------
// Setup / teardown
// ---------------------------------------------------------------------------

beforeAll(async () => {
  if (!toolchain.ok) return;
  tmp = mkdtempSync(join(tmpdir(), 'yw-tier7-'));
  compiled = compileContracts(toolchain.tools.forge, tmp);
  anvil = await startAnvil(toolchain.tools.anvil);
  chain = chainCtx(anvil.rpcUrl);
  deployer = await chain.newAccount();
  merchant = await chain.newAccount();
  buyer = await chain.newAccount();
  relayer = await chain.newAccount();
  squatter = await chain.newAccount();
  oracle = await chain.newAccount();

  escrow = await chain.deploy(compiled.escrow, deployer.wallet, [oracle.address]);
  otherEscrow = await chain.deploy(compiled.escrow, deployer.wallet, [oracle.address]);
  registry = await chain.deploy(compiled.registry, deployer.wallet);
  feed = await chain.deploy(compiled.aggregator, deployer.wallet, [FEED_DECIMALS]);
  await setFeed(Math.floor(clock() / 1000));

  stripe = startFakeStripe();
  const dbPath = join(tmp, 'yourwei.db');
  sites = new SqlitePublishedSiteStore(dbPath);
  domains = new SqliteDomainStore(dbPath);
  orders = new SqliteOrderStore(join(tmp, 'orders.db'));

  const published = await publishSite(sites, buildManifest(merchant.address, escrow), `merchant:${merchant.address}`, lintSiteForPublish, 'tier7 launch');
  if (!published.ok) throw new Error(`publish refused: ${published.issues.map((i) => i.message).join('; ')}`);

  const svc = new DomainService({ edge: edgeCfg, store: domains, resolvers: dnsFor(DOMAIN, merchant.address), certificates });
  await svc.addDomain({ domain: DOMAIN, storeId: STORE, merchantAddress: merchant.address });
  const verified = await svc.verifyDomain(DOMAIN);
  if (!verified.result.verified) throw new Error(`DNS not verified: ${verified.result.diagnostics.join(' ')}`);
  const active = await svc.provision(DOMAIN);
  if (active.status !== 'active') throw new Error(`domain not active: ${active.status} ${active.lastError ?? ''}`);

  const fake = stripe;
  edge = createEdgeHandler({
    domains,
    sites,
    commerce: createCommerceRouter({
      catalog: sites,
      orders,
      stripe: {
        secretKey: fake.secretKey,
        webhookSecret: fake.webhookSecret,
        successUrl: (o) => `https://${DOMAIN}/order/${o}`,
        cancelUrl: `https://${DOMAIN}/cart`,
        apiBase: fake.apiBase,
      },
      crypto: {
        rpcUrl: anvil.rpcUrl,
        chainId: CHAIN_ID,
        escrowAddress: escrow,
        priceOracle: ChainlinkFeedOracle.fromRpc(CHAIN_ID, anvil.rpcUrl, feed, { now: clock }),
      },
      now: clock,
      log: (level, msg, data) => commerceLog.push({ level, msg, data }),
    }),
  });
}, 180_000);

afterAll(async () => {
  stripe?.stop();
  orders?.close();
  sites?.close();
  domains?.close();
  await anvil?.stop();
  if (tmp) {
    try {
      rmSync(tmp, { recursive: true, force: true });
    } catch {
      /* Windows may hold the SQLite WAL briefly; left in the OS temp dir */
    }
  }
});

// ---------------------------------------------------------------------------
// Storefront is live on its custom domain
// ---------------------------------------------------------------------------

describe.skipIf(!toolchain.ok)(`${TIER}: storefront`, () => {
  it('serves the published site on the custom domain with the crypto button enabled', async () => {
    const res = await edge(new Request('http://edge.internal/', { headers: { host: DOMAIN } }), { remoteAddress: '198.51.100.7' });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('Stoneware from the Kilnworks studio');
    expect(html).toContain('data-action="checkout-crypto"');
    expect(html).toContain('data-action="checkout-fiat"');
  }, T);

  it('commerce is not mounted on an unknown host', async () => {
    const res = await edge(new Request('http://edge.internal/api/commerce/quote', { method: 'POST', headers: { host: 'not-kilnworks.com', 'content-type': 'application/json' }, body: '{"items":[]}' }));
    expect(res.status).toBe(404);
  }, T);

  it('quotes from the live manifest, never from the client', async () => {
    const q = await api('quote', { items: [{ productId: MOON_JAR.productId, qty: 2 }, { productId: GUIDE.productId, qty: 1 }] });
    expect(q.status).toBe(200);
    expect(q.json.subtotalCents).toBe(2 * MOON_JAR.priceCents + GUIDE.priceCents);
    const forged = await api('quote', { items: [{ productId: MOON_JAR.productId, qty: 1, priceCents: 1 }] });
    expect(forged.status).toBe(400);
  });
});

// ---------------------------------------------------------------------------
// Crypto rail on anvil
// ---------------------------------------------------------------------------

describe.skipIf(!toolchain.ok)(`${TIER}: crypto purchase`, () => {
  let paidTx: Hex;
  let paidOrder: string;

  it('quote -> checkout/crypto -> buyer sends the tx -> confirm -> paid -> funds in escrow -> buyer releases -> merchant +amount', async () => {
    const q = await api('quote', { items: [{ productId: MOON_JAR.productId, qty: 1 }] });
    expect(q.json.subtotalCents).toBe(MOON_JAR.priceCents);

    const co = await checkoutCrypto([{ productId: MOON_JAR.productId, qty: 1 }]);
    const wei = expectedWei(MOON_JAR.priceCents);
    expect(BigInt(co.quote.wei)).toBe(wei);
    expect(co.quote.rateSource).toContain(`chainlink:${CHAIN_ID}:${feed}`);
    expect(co.tx.chainId).toBe(CHAIN_ID);
    expect(co.tx.to.toLowerCase()).toBe(escrow.toLowerCase());
    expect(BigInt(co.tx.value)).toBe(wei);
    const args = escrowArgs(co.tx.data);
    const [escrowId, orderId, payTo, payer, token, amount, oracleRequired] = args;
    expect(orderId).toBe(co.orderId);
    expect(payTo.toLowerCase()).toBe(merchant.address.toLowerCase());
    expect(payer.toLowerCase()).toBe(buyer.address.toLowerCase());
    expect(token).toBe('0x0000000000000000000000000000000000000000');
    expect(amount).toBe(wei);
    expect(oracleRequired).toBe(true); // physical goods

    const escrowBefore = await chain.balance(escrow);
    const sent = await chain.send(buyer.wallet, { to: co.tx.to, data: co.tx.data, value: BigInt(co.tx.value) });
    expect(sent.status).toBe('success');
    expect((await chain.balance(escrow)) - escrowBefore).toBe(wei);

    const pending = await api(`orders/${co.orderId}`);
    expect(pending.json.status).toBe('pending_payment');

    const confirmed = await api('checkout/crypto/confirm', { orderId: co.orderId, txHash: sent.hash });
    expect(confirmed.status).toBe(200);
    expect(confirmed.json.status).toBe('paid');
    const order = await api(`orders/${co.orderId}`);
    expect(order.json.status).toBe('paid');
    expect(order.json.totalCents).toBe(MOON_JAR.priceCents);

    const onChain = await readEscrow(escrowId);
    expect(onChain.state).toBe(1); // FUNDED
    expect(onChain.amount).toBe(wei);
    expect(onChain.merchant.toLowerCase()).toBe(merchant.address.toLowerCase());

    // The merchant cannot release its own escrow; only the buyer (or the oracle with proof).
    expect(await revertName(chain.pub, compiled.escrow.abi, {
      account: merchant.address, to: escrow,
      data: encodeFunctionData({ abi: YOURWEI_ESCROW_ABI, functionName: 'releaseEscrowOnDelivery', args: [escrowId, 'FAKE_TRACKING'] }),
    })).toBe('UnauthorizedCaller');

    const merchantBefore = await chain.balance(merchant.address);
    const release = await chain.send(buyer.wallet, {
      to: escrow,
      data: encodeFunctionData({ abi: YOURWEI_ESCROW_ABI, functionName: 'releaseEscrowOnDelivery', args: [escrowId, ''] }),
    });
    expect(release.status).toBe('success');
    expect((await chain.balance(merchant.address)) - merchantBefore).toBe(wei); // exactly the amount, 0% fee
    expect((await readEscrow(escrowId)).state).toBe(2); // RELEASED

    // Confirming the same tx again is idempotent.
    const again = await api('checkout/crypto/confirm', { orderId: co.orderId, txHash: sent.hash });
    expect(again.status).toBe(200);
    expect(again.json.status).toBe('paid');
    paidTx = sent.hash;
    paidOrder = co.orderId;
  }, T);

  it('an escrow funded with less than the quote is rejected (underpaid), and a short value reverts on-chain', async () => {
    const co = await checkoutCrypto([{ productId: GUIDE.productId, qty: 1 }]);
    const [escrowId, orderId, payTo, payer, token, amount, oracleRequired, timeout] = escrowArgs(co.tx.data);
    expect(oracleRequired).toBe(false); // digital goods
    const short = amount - 1n;

    // Same call but the value alone lowered: the contract itself refuses (ValueMismatch), the tx is mined reverted.
    const lowValue = await chain.send(buyer.wallet, { to: co.tx.to, data: co.tx.data, value: short, gas: 300_000n });
    expect(lowValue.status).toBe('reverted');
    const r1 = await api('checkout/crypto/confirm', { orderId: co.orderId, txHash: lowValue.hash });
    expect(r1.status).toBe(422);
    expect(r1.json.reason).toBe('reverted');

    // Re-encoded with a lower amount and matching value: the escrow is created, but for less than quoted.
    const data = encodeFunctionData({ abi: YOURWEI_ESCROW_ABI, functionName: 'createEscrow', args: [escrowId, orderId, payTo, payer, token, short, oracleRequired, timeout] });
    const under = await chain.send(buyer.wallet, { to: co.tx.to, data, value: short });
    expect(under.status).toBe('success');
    const r2 = await api('checkout/crypto/confirm', { orderId: co.orderId, txHash: under.hash });
    expect(r2.status).toBe(422);
    expect(r2.json.reason).toBe('underpaid');
    expect((await api(`orders/${co.orderId}`)).json.status).toBe('pending_payment');
  }, T);

  it('a tx sent to another contract (a second escrow deployment) is rejected', async () => {
    const co = await checkoutCrypto([{ productId: GUIDE.productId, qty: 1 }]);
    const sent = await chain.send(buyer.wallet, { to: otherEscrow, data: co.tx.data, value: BigInt(co.tx.value) });
    expect(sent.status).toBe('success'); // the look-alike contract accepted the money...
    const r = await api('checkout/crypto/confirm', { orderId: co.orderId, txHash: sent.hash });
    expect(r.status).toBe(422); // ...but it is not the store's escrow
    expect(r.json.reason).toBe('wrong_contract');
    expect((await api(`orders/${co.orderId}`)).json.status).toBe('pending_payment');
  }, T);

  it('replaying a paid tx for another order is rejected', async () => {
    expect(paidTx).toBeDefined();
    const co = await checkoutCrypto([{ productId: MOON_JAR.productId, qty: 1 }]);
    const r = await api('checkout/crypto/confirm', { orderId: co.orderId, txHash: paidTx });
    expect(r.status).toBe(422);
    expect(['event_not_found', 'mismatch']).toContain(r.json.reason as string);
    expect((await api(`orders/${co.orderId}`)).json.status).toBe('pending_payment');
    expect((await api(`orders/${paidOrder}`)).json.status).toBe('paid');
  }, T);

  it('a payment mined after the quote expired is rejected', async () => {
    // Take the quote 20 minutes in the past (feed fresh at that time); the quote TTL is 15 minutes.
    skewMs = -20 * 60_000;
    let co: CryptoCheckout;
    try {
      await setFeed(Math.floor(clock() / 1000));
      co = await checkoutCrypto([{ productId: GUIDE.productId, qty: 1 }]);
    } finally {
      skewMs = 0;
      await setFeed(Math.floor(clock() / 1000));
    }
    expect(co.quote.expiresAt).toBeLessThan(Date.now());
    const sent = await chain.send(buyer.wallet, { to: co.tx.to, data: co.tx.data, value: BigInt(co.tx.value) });
    expect(sent.status).toBe('success');
    const r = await api('checkout/crypto/confirm', { orderId: co.orderId, txHash: sent.hash });
    expect(r.status).toBe(422);
    expect(r.json.reason).toBe('quote_expired');
    expect((await api(`orders/${co.orderId}`)).json.status).not.toBe('paid');
  }, T);

  it('a stale price feed means checkout is refused', async () => {
    await setFeed(Math.floor(clock() / 1000) - 2 * 3600); // two hours old; max age is one hour
    try {
      const r = await api('checkout/crypto', { items: [{ productId: GUIDE.productId, qty: 1 }], buyerAddress: buyer.address });
      expect(r.status).toBe(503);
      expect(r.json.error).toBe('price_unavailable');
    } finally {
      await setFeed(Math.floor(clock() / 1000));
    }
    // And fresh again, checkout works.
    expect((await checkoutCrypto([{ productId: GUIDE.productId, qty: 1 }])).orderId).toMatch(/^ord_/);
  }, T);
});

// ---------------------------------------------------------------------------
// Card rail against the fake Stripe server
// ---------------------------------------------------------------------------

describe.skipIf(!toolchain.ok)(`${TIER}: card purchase`, () => {
  let orderId = '';
  let completed: { payload: string; signature: string; eventId: string };

  it('checkout/fiat creates a Stripe session whose prices come from the server', async () => {
    const r = await api('checkout/fiat', { items: [{ productId: MOON_JAR.productId, qty: 2 }, { productId: GUIDE.productId, qty: 1 }], email: 'buyer@example.test' });
    expect(r.status).toBe(200);
    orderId = r.json.orderId as string;
    const session = [...stripe!.sessions.values()].find((s) => s.clientReferenceId === orderId)!;
    expect(session).toBeDefined();
    expect(r.json.redirectUrl).toBe(session.url);
    expect(session.metadata.storeId).toBe(STORE);
    expect(session.currency).toBe('usd');
    expect(session.lineItems.map((l) => [l.name, l.unitAmount, l.quantity])).toEqual([
      [MOON_JAR.title, MOON_JAR.priceCents, 2],
      [GUIDE.title, GUIDE.priceCents, 1],
    ]);
    expect(session.amountTotal).toBe(2 * MOON_JAR.priceCents + GUIDE.priceCents);
    expect((await api(`orders/${orderId}`)).json.status).toBe('pending_payment');

    const withPrice = await api('checkout/fiat', { items: [{ productId: MOON_JAR.productId, qty: 1, unitCents: 1 }], email: 'buyer@example.test' });
    expect(withPrice.status).toBe(400);
  }, T);

  it('a signed webhook for the wrong amount does not pay the order', async () => {
    const session = [...stripe!.sessions.values()].find((s) => s.clientReferenceId === orderId)!;
    const wrong = stripe!.completedEvent(session.id, { amountTotal: 1, nowSeconds: Math.floor(clock() / 1000) });
    expect((await webhook(wrong.payload, wrong.signature)).status).toBe(200);
    expect((await api(`orders/${orderId}`)).json.status).toBe('pending_payment');
  }, T);

  it('a tampered signature gets 400 and changes nothing', async () => {
    const session = [...stripe!.sessions.values()].find((s) => s.clientReferenceId === orderId)!;
    const ev = stripe!.completedEvent(session.id, { nowSeconds: Math.floor(clock() / 1000) });
    const last = ev.signature.slice(-1);
    const flipped = ev.signature.slice(0, -1) + (last === '0' ? '1' : '0');
    expect((await webhook(ev.payload, flipped)).status).toBe(400);
    const otherSecret = stripe!.sign(ev.payload, Math.floor(clock() / 1000), 'whsec_attacker');
    expect((await webhook(ev.payload, otherSecret)).status).toBe(400);
    const tamperedBody = ev.payload.replace('"payment_status":"paid"', '"payment_status":"paid" ');
    expect((await webhook(tamperedBody, ev.signature)).status).toBe(400);
    const old = stripe!.completedEvent(session.id, { nowSeconds: Math.floor(clock() / 1000) - 3600 });
    expect((await webhook(old.payload, old.signature)).status).toBe(400);
    expect((await api(`orders/${orderId}`)).json.status).toBe('pending_payment');
  }, T);

  it('a correctly signed checkout.session.completed marks the order paid', async () => {
    const session = [...stripe!.sessions.values()].find((s) => s.clientReferenceId === orderId)!;
    completed = stripe!.completedEvent(session.id, { nowSeconds: Math.floor(clock() / 1000) });
    const r = await webhook(completed.payload, completed.signature);
    expect(r.status).toBe(200);
    expect((await api(`orders/${orderId}`)).json.status).toBe('paid');
    expect((await orders!.getOrder(orderId, clock()))!.paymentRef).toBe(`pi_${session.id.slice(3)}`);
  }, T);

  it('a replayed webhook is idempotent', async () => {
    const before = await orders!.getOrder(orderId, clock());
    const r = await webhook(completed.payload, completed.signature);
    expect(r.status).toBe(200);
    const after = await orders!.getOrder(orderId, clock());
    expect(after!.status).toBe('paid');
    expect(after!.paidAt).toBe(before!.paidAt);
    expect(after!.updatedAt).toBe(before!.updatedAt);
  }, T);
});

// ---------------------------------------------------------------------------
// Store registry on anvil
// ---------------------------------------------------------------------------

describe.skipIf(!toolchain.ok)(`${TIER}: store registry`, () => {
  const deadline = () => BigInt(Math.floor(clock() / 1000) + 3600);
  const getStore = (d: string) => chain.pub.readContract({ address: registry, abi: YOURWEI_STORE_REGISTRY_ABI, functionName: 'getStore', args: [d] });

  it('the merchant registers its domain directly', async () => {
    const claim = buildDomainClaim({ domain: DOMAIN, storeId: STORE, merchant: merchant.address, ipfsManifestHash: CID, nonce: 0n, deadline: deadline() });
    const sent = await chain.send(merchant.wallet, { to: registry, data: encodeRegisterStore(claim) });
    expect(sent.status).toBe('success');
    const s = await getStore(DOMAIN);
    expect(s.merchantAddress.toLowerCase()).toBe(merchant.address.toLowerCase());
    expect(s.ipfsManifestHash).toBe(CID);
    expect(s.isActive).toBe(true);
  }, T);

  it('a relayer registers with the merchant\'s EIP-712 signature over boltevm_sync\'s typed data', async () => {
    const p = { chainId: CHAIN_ID, registryAddress: registry };
    const nonce = await readMerchantNonce(chain.pub, registry, merchant.address);
    expect(nonce).toBe(0n);
    const claim = buildDomainClaim({ domain: 'Shop.Kilnworks.com', storeId: STORE, merchant: merchant.address, ipfsManifestHash: CID, nonce, deadline: deadline() });
    expect(claim.domain).toBe('shop.kilnworks.com');
    const typed = domainClaimTypedData(claim, p);
    const signature = await merchant.account.signTypedData!(typed);

    // Off-chain digest == on-chain digest, and the platform's pre-relay check passes.
    expect(await chain.pub.readContract({ address: registry, abi: YOURWEI_STORE_REGISTRY_ABI, functionName: 'hashDomainClaim', args: [claim] })).toBe(hashDomainClaim(claim, p));
    expect(await verifyDomainClaimSignature(claim, signature, p, Math.floor(clock() / 1000))).toEqual({ ok: true });

    const sent = await chain.send(relayer.wallet, { to: registry, data: encodeRegisterStoreWithSig(claim, signature) });
    expect(sent.status).toBe('success');
    expect((await getStore('shop.kilnworks.com')).merchantAddress.toLowerCase()).toBe(merchant.address.toLowerCase());
    expect(await readMerchantNonce(chain.pub, registry, merchant.address)).toBe(1n);

    // The same signature cannot be relayed twice.
    expect(await revertName(chain.pub, compiled.registry.abi, { account: relayer.address, to: registry, data: encodeRegisterStoreWithSig(claim, signature) })).toBe('InvalidNonce');
  }, T);

  it('a squatter is rejected on every path', async () => {
    const p = { chainId: CHAIN_ID, registryAddress: registry };
    const nonce = await readMerchantNonce(chain.pub, registry, merchant.address);
    const claim = buildDomainClaim({ domain: 'squat.kilnworks.com', storeId: STORE, merchant: merchant.address, ipfsManifestHash: CID, nonce, deadline: deadline() });

    // Direct path in the merchant's name, sent by the squatter.
    expect(await revertName(chain.pub, compiled.registry.abi, { account: squatter.address, to: registry, data: encodeRegisterStore(claim) })).toBe('UnauthorizedStoreAccess');

    // Relayed path with the squatter's own signature over the merchant's claim.
    const forged = await squatter.account.signTypedData!(domainClaimTypedData(claim, p));
    expect((await verifyDomainClaimSignature(claim, forged, p, Math.floor(clock() / 1000))).ok).toBe(false);
    expect(await revertName(chain.pub, compiled.registry.abi, { account: squatter.address, to: registry, data: encodeRegisterStoreWithSig(claim, forged) })).toBe('InvalidSigner');

    // Taking the merchant's already-registered domain for itself.
    const steal = buildDomainClaim({ domain: DOMAIN, storeId: 'store_squat', merchant: squatter.address, ipfsManifestHash: CID, nonce: 0n, deadline: deadline() });
    expect(await revertName(chain.pub, compiled.registry.abi, { account: squatter.address, to: registry, data: encodeRegisterStore(steal) })).toBe('DomainAlreadyRegistered');

    expect((await getStore('squat.kilnworks.com')).merchantAddress).toBe('0x0000000000000000000000000000000000000000');
    expect((await getStore(DOMAIN)).merchantAddress.toLowerCase()).toBe(merchant.address.toLowerCase());
  }, T);
});

// ---------------------------------------------------------------------------
// Booking with a card deposit
// ---------------------------------------------------------------------------

describe.skipIf(!toolchain.ok)(`${TIER}: booking`, () => {
  it('availability -> hold -> deposit paid by card -> booking confirmed; an overlapping hold is rejected', async () => {
    const dayStart = Math.ceil((clock() + 2 * 86_400_000) / 86_400_000) * 86_400_000;
    const avail = await api('bookings/availability', { serviceId: LESSON.serviceId, from: new Date(dayStart).toISOString(), to: new Date(dayStart + 8 * 3_600_000).toISOString() });
    expect(avail.status).toBe(200);
    const slots = avail.json.slots as Array<{ start: string; end: string }>;
    expect(slots.length).toBeGreaterThan(0);
    const slot = slots[0]!;
    expect(Date.parse(slot.end) - Date.parse(slot.start)).toBe(LESSON.durationMinutes * 60_000);

    const hold = await api('bookings/hold', { serviceId: LESSON.serviceId, start: slot.start, email: 'learner@example.test' });
    expect(hold.status).toBe(200);
    expect(hold.json.depositCents).toBe(LESSON.depositCents);
    const { bookingId, orderId } = hold.json as { bookingId: string; orderId: string };

    // Same start, and a start 30 minutes in (inside the 90-minute lesson): both refused.
    expect((await api('bookings/hold', { serviceId: LESSON.serviceId, start: slot.start, email: 'other@example.test' })).status).toBe(409);
    const overlap = new Date(Date.parse(slot.start) + 30 * 60_000).toISOString();
    const o = await api('bookings/hold', { serviceId: LESSON.serviceId, start: overlap, email: 'other@example.test' });
    expect(o.status).toBe(409);
    expect(o.json.error).toBe('slot_unavailable');

    // The held slot no longer shows as available.
    const after = await api('bookings/availability', { serviceId: LESSON.serviceId, from: new Date(dayStart).toISOString(), to: new Date(dayStart + 8 * 3_600_000).toISOString() });
    expect((after.json.slots as Array<{ start: string }>).map((s) => s.start)).not.toContain(slot.start);

    const pay = await api('checkout/fiat', { orderId, email: 'learner@example.test' });
    expect(pay.status).toBe(200);
    const session = [...stripe!.sessions.values()].find((s) => s.clientReferenceId === orderId)!;
    expect(session.amountTotal).toBe(LESSON.depositCents);
    expect(session.lineItems).toHaveLength(1);
    expect((await orders!.getBookingsForOrder(orderId))[0]!.status).toBe('held');

    const ev = stripe!.completedEvent(session.id, { nowSeconds: Math.floor(clock() / 1000) });
    expect((await webhook(ev.payload, ev.signature)).status).toBe(200);
    expect((await api(`orders/${orderId}`)).json.status).toBe('paid');
    const bookings = await orders!.getBookingsForOrder(orderId);
    expect(bookings).toHaveLength(1);
    expect(bookings[0]!.bookingId).toBe(bookingId);
    expect(bookings[0]!.status).toBe('confirmed');
  }, T);
});

describe.skipIf(!toolchain.ok)(`${TIER}: server log`, () => {
  it('no commerce handler crashed during the run', () => {
    expect(commerceLog.filter((l) => l.level === 'error')).toEqual([]);
  });
});

// Keeps the skip and its reason visible in the run output when Foundry is absent.
if (!toolchain.ok) {
  describe('tier7 real e2e', () => {
    it.skip(`skipped: ${toolchain.reason}`, () => {});
  });
}
