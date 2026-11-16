import { describe, expect, it } from 'bun:test';
import {
  RUNTIME_LIB,
  buildClientRuntimeScript,
  buildRuntimeLibSource,
  type RuntimeLib,
} from '../src/index.js';

// The same helpers, rebuilt from the exact source string shipped to the page.
const shippedLib = new Function(`${buildRuntimeLibSource()}\nreturn lib;`)() as RuntimeLib;

for (const [label, lib] of [['TS module', RUNTIME_LIB], ['stringified page copy', shippedLib]] as const) {
  describe(`client runtime pure logic (${label})`, () => {
    it('cartReducer adds, merges, clamps, decrements and removes', () => {
      let s = lib.cartReducer({ items: [] }, { type: 'add', productId: 'p1' });
      s = lib.cartReducer(s, { type: 'add', productId: 'p1', qty: 2 });
      s = lib.cartReducer(s, { type: 'add', productId: 'p2' });
      expect(s.items).toEqual([{ productId: 'p1', qty: 3 }, { productId: 'p2', qty: 1 }]);
      s = lib.cartReducer(s, { type: 'setQty', productId: 'p1', qty: 500 });
      expect(s.items[0]).toEqual({ productId: 'p1', qty: 99 });
      s = lib.cartReducer(s, { type: 'increment', productId: 'p1' });
      expect(s.items[0]!.qty).toBe(99);
      s = lib.cartReducer(s, { type: 'decrement', productId: 'p2' });
      expect(s.items).toEqual([{ productId: 'p1', qty: 99 }]);
      s = lib.cartReducer(s, { type: 'setQty', productId: 'p1', qty: 0 });
      expect(s.items).toEqual([]);
    });

    it('cartReducer ignores invalid input and does not mutate state', () => {
      const start = { items: [{ productId: 'p1', qty: 1 }] };
      const frozen = JSON.stringify(start);
      expect(lib.cartReducer(start, { type: 'add', productId: '' }).items).toEqual(start.items);
      expect(lib.cartReducer(start, { type: 'add', productId: 'x'.repeat(129) }).items).toEqual(start.items);
      expect(lib.cartReducer(start, { type: 'add', productId: 'p1', qty: -3 }).items).toEqual(start.items);
      lib.cartReducer(start, { type: 'increment', productId: 'p1' });
      lib.cartReducer(start, { type: 'remove', productId: 'p1' });
      expect(JSON.stringify(start)).toBe(frozen);
      expect(lib.cartReducer(null, { type: 'clear' }).items).toEqual([]);
    });

    it('cartReducer reconcile keeps only products the server quoted', () => {
      let s = lib.cartReducer({ items: [] }, { type: 'add', productId: 'a' });
      s = lib.cartReducer(s, { type: 'add', productId: 'b' });
      s = lib.cartReducer(s, { type: 'reconcile', productIds: ['b'] });
      expect(s.items).toEqual([{ productId: 'b', qty: 1 }]);
    });

    it('parseStoredCart survives garbage and merges duplicates', () => {
      expect(lib.parseStoredCart(null).items).toEqual([]);
      expect(lib.parseStoredCart('{not json').items).toEqual([]);
      expect(lib.parseStoredCart('{"items":"nope"}').items).toEqual([]);
      const raw = JSON.stringify({ items: [
        { productId: 'a', qty: 2 }, { productId: 'a', qty: 3 }, { productId: 7, qty: 1 },
        { productId: 'b', qty: 0 }, { productId: 'c', qty: '2', priceCents: 1 },
      ] });
      expect(lib.parseStoredCart(raw).items).toEqual([{ productId: 'a', qty: 5 }, { productId: 'c', qty: 2 }]);
      expect(lib.cartCount(lib.parseStoredCart(raw))).toBe(7);
    });

    it('formatMoney formats integer cents', () => {
      expect(lib.formatMoney(12000, 'USD')).toBe('$120.00');
      expect(lib.formatMoney(5, 'USD')).toBe('$0.05');
      expect(lib.formatMoney(Number.NaN, 'USD')).toBe('—');
      expect(lib.formatMoney(1999, 'NOT-A-CURRENCY')).toBe('19.99 NOT-A-CURRENCY');
    });

    it('isValidEmail and isSafeRedirect', () => {
      expect(lib.isValidEmail('a@b.co')).toBe(true);
      expect(lib.isValidEmail('nope')).toBe(false);
      expect(lib.isValidEmail('a@b')).toBe(false);
      const origin = 'https://shop.example';
      expect(lib.isSafeRedirect('https://checkout.stripe.com/c/pay/cs_test', origin)).toBe(true);
      expect(lib.isSafeRedirect('/thanks', origin)).toBe(true);
      expect(lib.isSafeRedirect('javascript:alert(1)', origin)).toBe(false);
      expect(lib.isSafeRedirect('http://evil.example/', origin)).toBe(false);
      expect(lib.isSafeRedirect(undefined, origin)).toBe(false);
    });

    it('decimalToHexQuantity converts wei without BigInt', () => {
      expect(lib.decimalToHexQuantity('0')).toBe('0x0');
      expect(lib.decimalToHexQuantity(255)).toBe('0xff');
      expect(lib.decimalToHexQuantity('007')).toBe('0x7');
      expect(lib.decimalToHexQuantity('0x00FF')).toBe('0xff');
      const big = '123456789012345678901234567890';
      expect(lib.decimalToHexQuantity(big)).toBe('0x' + BigInt(big).toString(16));
      expect(() => lib.decimalToHexQuantity('1.5')).toThrow();
    });

    it('toHexChainId', () => {
      expect(lib.toHexChainId(1)).toBe('0x1');
      expect(lib.toHexChainId(8453)).toBe('0x2105');
      expect(lib.toHexChainId('0x2105')).toBe('0x2105');
      expect(() => lib.toHexChainId(0)).toThrow();
    });

    it('walletErrorKind maps EIP-1193 codes', () => {
      expect(lib.walletErrorKind({ code: 4001 })).toBe('rejected');
      expect(lib.walletErrorKind({ code: 'ACTION_REJECTED' })).toBe('rejected');
      expect(lib.walletErrorKind({ code: 4902 })).toBe('unknown-chain');
      expect(lib.walletErrorKind({ code: -32603, data: { originalError: { code: 4902 } } })).toBe('unknown-chain');
      expect(lib.walletErrorKind({ code: -32002 })).toBe('busy');
      expect(lib.walletErrorKind(new Error('x'))).toBe('failed');
      expect(lib.walletErrorKind(null)).toBe('failed');
    });

    it('classifyOrderStatus', () => {
      expect(lib.classifyOrderStatus('paid')).toBe('confirmed');
      expect(lib.classifyOrderStatus('ESCROWED')).toBe('confirmed');
      expect(lib.classifyOrderStatus('reverted')).toBe('failed');
      expect(lib.classifyOrderStatus('pending_confirmation')).toBe('pending');
      expect(lib.classifyOrderStatus(undefined)).toBe('pending');
    });

    it('parseCheckoutReturn reads Stripe success and cancel returns', () => {
      const id = 'ord_' + 'a'.repeat(32);
      const tok = 'abc123.' + 'Z'.repeat(22);
      expect(lib.parseCheckoutReturn(`?checkout=success&order=${id}&t=${tok}`)).toEqual({ kind: 'success', orderId: id, token: tok });
      expect(lib.parseCheckoutReturn(`checkout=success&order=${id}`)).toEqual({ kind: 'success', orderId: id, token: null });
      expect(lib.parseCheckoutReturn(`?checkout=success&order=${id}&t=%3Cscript%3E`)).toEqual({ kind: 'success', orderId: id, token: null });
      expect(lib.parseCheckoutReturn('?checkout=cancelled')).toEqual({ kind: 'cancelled' });
      expect(lib.parseCheckoutReturn('?checkout=canceled&x=1')).toEqual({ kind: 'cancelled' });
      // Malformed or foreign ids never reach the API.
      expect(lib.parseCheckoutReturn('?checkout=success&order=ord_../../x')).toBeNull();
      expect(lib.parseCheckoutReturn('?checkout=success')).toBeNull();
      expect(lib.parseCheckoutReturn('?checkout=pwned&order=' + id)).toBeNull();
      expect(lib.parseCheckoutReturn('')).toBeNull();
      expect(lib.parseCheckoutReturn(null)).toBeNull();
      expect(lib.parseCheckoutReturn('?checkout=%E0%A4%A')).toBeNull();
      // First occurrence wins: a second checkout= cannot flip a cancel into a success.
      expect(lib.parseCheckoutReturn(`?checkout=cancelled&checkout=success&order=${id}`)).toEqual({ kind: 'cancelled' });
    });

    it('stripCheckoutParams removes only the return parameters', () => {
      const id = 'ord_' + 'b'.repeat(32);
      expect(lib.stripCheckoutParams(`https://shop.test/?checkout=success&order=${id}&t=x`)).toBe('/');
      expect(lib.stripCheckoutParams('https://shop.test/about?utm=1&checkout=cancelled#top')).toBe('/about?utm=1#top');
      expect(lib.stripCheckoutParams('https://shop.test/about?utm=1')).toBeNull();
      expect(lib.stripCheckoutParams('https://shop.test/')).toBeNull();
      expect(lib.stripCheckoutParams('not a url')).toBeNull();
      // Always a same-origin path, never a protocol-relative URL.
      expect(lib.stripCheckoutParams('https://shop.test//evil.example/?checkout=cancelled')).toBe('/evil.example/');
    });

    it('orderPagePath only links well-formed ids and tokens', () => {
      const id = 'ord_' + 'c'.repeat(32);
      const tok = 'k1.' + 'A'.repeat(30);
      expect(lib.orderPagePath(id, tok)).toBe(`/order/${id}?t=${tok}`);
      expect(lib.orderPagePath(id, null)).toBeNull();
      expect(lib.orderPagePath('ord_x', tok)).toBeNull();
      expect(lib.orderPagePath(id, 'short')).toBeNull();
    });

    it('zonedDayRange bounds a local day in an IANA zone', () => {
      expect(lib.zonedDayRange('2026-07-01', 'UTC')).toEqual({ from: '2026-07-01T00:00:00.000Z', to: '2026-07-02T00:00:00.000Z' });
      expect(lib.zonedDayRange('2026-07-01', 'America/New_York')).toEqual({ from: '2026-07-01T04:00:00.000Z', to: '2026-07-02T04:00:00.000Z' });
      expect(lib.zonedDayRange('2026-01-15', 'Asia/Tokyo')).toEqual({ from: '2026-01-14T15:00:00.000Z', to: '2026-01-15T15:00:00.000Z' });
      // DST start day in New York is 23 hours long
      const dst = lib.zonedDayRange('2026-03-08', 'America/New_York')!;
      expect(Date.parse(dst.to) - Date.parse(dst.from)).toBe(23 * 3600 * 1000);
      expect(lib.zonedDayRange('tomorrow', 'UTC')).toBeNull();
    });
  });
}

describe('client runtime script', () => {
  const cfg = { storeId: 'store_</script><b>', api: '/api/commerce', rails: { fiat: true, crypto: false } };
  const script = buildClientRuntimeScript(cfg);

  it('parses as a script and cannot break out of <script>', () => {
    expect(() => new Function(script)).not.toThrow();
    expect(script.toLowerCase()).not.toContain('</script');
    expect(script).not.toContain('<!--');
    expect(script).toContain('"store_\\u003c/script\\u003e\\u003cb\\u003e"');
  });

  it('uses ES2017 syntax only', () => {
    expect(script).not.toMatch(/\?\.[A-Za-z_$([]/); // optional chaining
    expect(script).not.toContain('??');
    expect(script).not.toContain('...'); // spread / rest
    expect(script).not.toMatch(/catch\s*\{/); // optional catch binding
    expect(script).not.toMatch(/\d+n\b/); // BigInt literals
  });

  it('never uses data-price attributes, innerHTML or eval', () => {
    expect(script).not.toContain('data-price');
    expect(script).not.toContain('innerHTML');
    expect(script).not.toMatch(/\beval\(/);
  });

  it('talks only to the contract endpoints', () => {
    for (const p of ['/quote', '/checkout/fiat', '/checkout/crypto', '/checkout/crypto/confirm', '/bookings/availability', '/bookings/hold']) {
      expect(script).toContain(`"${p}"`);
    }
    for (const m of ['eth_requestAccounts', 'eth_chainId', 'wallet_switchEthereumChain', 'eth_sendTransaction']) {
      expect(script).toContain(m);
    }
  });

  it('handles Stripe returns: polls the order, clears the cart only when paid, strips the query', () => {
    expect(script).toContain('handleCheckoutReturn');
    expect(script).toContain('history.replaceState');
    expect(script).toContain('"/orders/"');
    expect(script).toContain('aria-live');
  });

  it('stays reasonably small', () => {
    // 28k before the Stripe-return banner (2026-11-09); it is inline in every page.
    expect(script.length).toBeLessThan(32_000);
  });
});
