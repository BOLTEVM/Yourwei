/**
 * Yourwei storefront client runtime (swarm contract section 4).
 *
 * Everything in this file is serialised with Function.prototype.toString()
 * into ONE inline, CSP-nonce'd <script> by HtmlCompiler. Rules for editing:
 *  - every function in RUNTIME_LIB and runtimeMain must be SELF-CONTAINED:
 *    no references to other module-level identifiers (they do not exist in
 *    the page). runtimeMain reaches the pure helpers only through `lib.*`.
 *  - ES2017 syntax only: no `?.`, `??`, object spread, optional catch
 *    binding or BigInt. Tests check for these.
 *  - never build HTML strings from server or merchant data; use textContent.
 * Prices shown come only from POST /api/commerce/quote; data-price-cents
 * attributes in the page are ignored.
 */

export interface CartItem { productId: string; qty: number }
export interface CartState { items: CartItem[] }
export interface CartAction {
  type: 'add' | 'setQty' | 'increment' | 'decrement' | 'remove' | 'clear' | 'reconcile';
  productId?: string;
  qty?: number;
  productIds?: string[];
}
export type WalletErrorKind = 'rejected' | 'unknown-chain' | 'busy' | 'unauthorized' | 'failed';
export type OrderStatusKind = 'confirmed' | 'failed' | 'pending';

export interface RuntimeConfig {
  storeId: string;
  /** Same-origin path prefix of the commerce router, e.g. '/api/commerce'. */
  api: string;
  rails: { fiat: boolean; crypto: boolean };
}

/** Pure cart reducer. Quantities are clamped to 1..99, at most 50 distinct lines. */
export function cartReducer(state: CartState | null | undefined, action: CartAction): CartState {
  var MAX = 99;
  var items: CartItem[] = (state && Array.isArray(state.items) ? state.items : []).map(function (i) {
    return { productId: i.productId, qty: i.qty };
  });
  if (!action || typeof action !== 'object') return { items: items };
  var id = action.productId;
  var valid = typeof id === 'string' && id.length > 0 && id.length <= 128;
  var idx = -1;
  for (var k = 0; k < items.length; k++) if ((items[k] as CartItem).productId === id) idx = k;
  var cur = idx >= 0 ? (items[idx] as CartItem) : null;
  switch (action.type) {
    case 'add': {
      if (!valid) break;
      var n = action.qty == null ? 1 : Math.floor(Number(action.qty));
      if (!(n > 0)) break;
      if (cur) cur.qty = Math.min(MAX, cur.qty + n);
      else if (items.length < 50) items.push({ productId: id as string, qty: Math.min(MAX, n) });
      break;
    }
    case 'setQty': {
      if (!cur) break;
      var q = Math.floor(Number(action.qty));
      if (!(q > 0)) items.splice(idx, 1);
      else cur.qty = Math.min(MAX, q);
      break;
    }
    case 'increment':
      if (cur) cur.qty = Math.min(MAX, cur.qty + 1);
      break;
    case 'decrement':
      if (cur) {
        if (cur.qty <= 1) items.splice(idx, 1);
        else cur.qty -= 1;
      }
      break;
    case 'remove':
      if (cur) items.splice(idx, 1);
      break;
    case 'clear':
      items = [];
      break;
    case 'reconcile': {
      var keep = Array.isArray(action.productIds) ? action.productIds : [];
      items = items.filter(function (i) { return keep.indexOf(i.productId) >= 0; });
      break;
    }
    default:
      break;
  }
  return { items: items };
}

/** Parses the localStorage value; anything malformed becomes an empty cart. */
export function parseStoredCart(raw: string | null | undefined): CartState {
  var out: CartItem[] = [];
  if (typeof raw !== 'string' || !raw) return { items: out };
  var data: any;
  try { data = JSON.parse(raw); } catch (e) { return { items: out }; }
  if (!data || !Array.isArray(data.items)) return { items: out };
  data.items.forEach(function (i: any) {
    if (!i || typeof i.productId !== 'string' || !i.productId || i.productId.length > 128) return;
    var q = Math.floor(Number(i.qty));
    if (!(q > 0)) return;
    var hit = out.filter(function (o) { return o.productId === i.productId; })[0];
    if (hit) hit.qty = Math.min(99, hit.qty + q);
    else if (out.length < 50) out.push({ productId: i.productId, qty: Math.min(99, q) });
  });
  return { items: out };
}

export function cartCount(state: CartState | null | undefined): number {
  if (!state || !Array.isArray(state.items)) return 0;
  return state.items.reduce(function (s, i) { return s + i.qty; }, 0);
}

/** Integer minor units to a display string. Display only: never used for totals. */
export function formatMoney(cents: number, currency: string): string {
  if (typeof cents !== 'number' || !isFinite(cents)) return '—';
  var cur = currency || 'USD';
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: cur }).format(cents / 100);
  } catch (e) {
    var a = Math.abs(Math.round(cents));
    return (cents < 0 ? '-' : '') + Math.floor(a / 100) + '.' + ('0' + (a % 100)).slice(-2) + ' ' + cur;
  }
}

export function isValidEmail(s: unknown): boolean {
  return typeof s === 'string' && s.length <= 254 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(s);
}

/** Only https: (the payment provider) or same-origin redirects are followed. */
export function isSafeRedirect(url: unknown, origin: string): boolean {
  if (typeof url !== 'string' || !url) return false;
  try {
    var u = new URL(url, origin);
    return u.protocol === 'https:' || u.origin === origin;
  } catch (e) {
    return false;
  }
}

/** Decimal (or 0x) wei string to an EIP-1193 hex quantity, without BigInt. */
export function decimalToHexQuantity(v: unknown): string {
  var s = String(v == null ? '' : v).trim();
  if (/^0x[0-9a-fA-F]+$/.test(s)) {
    var h = s.slice(2).replace(/^0+/, '').toLowerCase();
    return '0x' + (h || '0');
  }
  if (!/^\d+$/.test(s)) throw new Error('Invalid quantity: ' + s);
  var digits = s.split('').map(Number);
  var out = '';
  while (digits.length) {
    var rem = 0;
    var next: number[] = [];
    for (var i = 0; i < digits.length; i++) {
      var c = rem * 10 + (digits[i] as number);
      var q = Math.floor(c / 16);
      rem = c % 16;
      if (next.length || q) next.push(q);
    }
    out = '0123456789abcdef'.charAt(rem) + out;
    digits = next;
  }
  out = out.replace(/^0+/, '');
  return '0x' + (out || '0');
}

export function toHexChainId(n: unknown): string {
  if (typeof n === 'string' && /^0x[0-9a-fA-F]+$/.test(n)) return '0x' + parseInt(n, 16).toString(16);
  var x = Number(n);
  if (!isFinite(x) || x <= 0 || x % 1 !== 0) throw new Error('Invalid chain id: ' + String(n));
  return '0x' + x.toString(16);
}

/** Maps EIP-1193 provider errors (incl. nested MetaMask shapes) to a UI state. */
export function walletErrorKind(err: any): WalletErrorKind {
  if (!err) return 'failed';
  var code = err.code;
  var nested = err.data && err.data.originalError ? err.data.originalError.code : undefined;
  if (code === 4001 || code === 'ACTION_REJECTED' || nested === 4001) return 'rejected';
  if (code === 4902 || nested === 4902) return 'unknown-chain';
  if (code === -32002) return 'busy';
  if (code === 4100) return 'unauthorized';
  return 'failed';
}

export function classifyOrderStatus(status: unknown): OrderStatusKind {
  var s = String(status == null ? '' : status).toLowerCase();
  if (['paid', 'confirmed', 'escrowed', 'funded', 'complete', 'completed', 'fulfilled'].indexOf(s) >= 0) return 'confirmed';
  if (['failed', 'reverted', 'rejected', 'expired', 'cancelled', 'canceled', 'invalid'].indexOf(s) >= 0) return 'failed';
  return 'pending';
}

/** UTC instants bounding the calendar day `YYYY-MM-DD` in IANA zone `tz`. */
export function zonedDayRange(dateStr: string, tz: string): { from: string; to: string } | null {
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr));
  if (!m) return null;
  var y = Number(m[1]);
  var mo = Number(m[2]) - 1;
  var d = Number(m[3]);
  function offset(ms: number): number {
    try {
      var parts = new Intl.DateTimeFormat('en-US', {
        timeZone: tz || 'UTC', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit',
      }).formatToParts(new Date(ms));
      var v: Record<string, number> = {};
      parts.forEach(function (p) { v[p.type] = Number(p.value); });
      var asUtc = Date.UTC(v.year as number, (v.month as number) - 1, v.day as number,
        (v.hour as number) % 24, v.minute as number, v.second as number);
      return asUtc - Math.floor(ms / 1000) * 1000;
    } catch (e) {
      return 0;
    }
  }
  function startOf(dd: number): number {
    var guess = Date.UTC(y, mo, dd);
    var off = offset(guess);
    var t = guess - off;
    var off2 = offset(t);
    return off2 !== off ? guess - off2 : t;
  }
  return { from: new Date(startOf(d)).toISOString(), to: new Date(startOf(d + 1)).toISOString() };
}

export type CheckoutReturn =
  | { kind: 'success'; orderId: string; token: string | null }
  | { kind: 'cancelled' }
  | null;

/**
 * Reads a Stripe return query: `?checkout=success&order=<id>[&t=<token>]` or
 * `?checkout=cancelled`. Anything malformed (bad order id, unknown value) is null.
 */
export function parseCheckoutReturn(search: unknown): CheckoutReturn {
  var q = String(search == null ? '' : search).replace(/^\?/, '');
  if (!q) return null;
  var vals: Record<string, string> = {};
  q.split('&').forEach(function (pair) {
    var i = pair.indexOf('=');
    var k = i >= 0 ? pair.slice(0, i) : pair;
    var v = i >= 0 ? pair.slice(i + 1) : '';
    try { k = decodeURIComponent(k.replace(/\+/g, ' ')); v = decodeURIComponent(v.replace(/\+/g, ' ')); } catch (e) { return; }
    if (!Object.prototype.hasOwnProperty.call(vals, k)) vals[k] = v;
  });
  var c = vals.checkout;
  if (c === 'cancelled' || c === 'canceled') return { kind: 'cancelled' };
  if (c !== 'success') return null;
  var id = vals.order;
  if (typeof id !== 'string' || !/^ord_[0-9a-f]{32}$/.test(id)) return null;
  var t = vals.t;
  return { kind: 'success', orderId: id, token: typeof t === 'string' && /^[A-Za-z0-9_.-]{16,200}$/.test(t) ? t : null };
}

/**
 * The same-origin path + query + hash with the checkout return parameters
 * (checkout, order, t) removed, for history.replaceState. Null when there is
 * nothing to strip.
 */
export function stripCheckoutParams(href: unknown): string | null {
  var u: URL;
  try { u = new URL(String(href)); } catch (e) { return null; }
  var drop = ['checkout', 'order', 't'];
  var kept: string[] = [];
  var removed = false;
  u.search.replace(/^\?/, '').split('&').forEach(function (pair) {
    if (!pair) return;
    var k = pair.split('=')[0] as string;
    var name = k;
    try { name = decodeURIComponent(k.replace(/\+/g, ' ')); } catch (e) { /* keep raw */ }
    if (drop.indexOf(name) >= 0) removed = true;
    else kept.push(pair);
  });
  if (!removed) return null;
  return u.pathname.replace(/^\/+/, '/') + (kept.length ? '?' + kept.join('&') : '') + u.hash;
}

/** Buyer order page on this store's domain, only with a well-formed token. */
export function orderPagePath(orderId: unknown, token: unknown): string | null {
  if (typeof orderId !== 'string' || !/^ord_[0-9a-f]{32}$/.test(orderId)) return null;
  if (typeof token !== 'string' || !/^[A-Za-z0-9_.-]{16,200}$/.test(token)) return null;
  return '/order/' + orderId + '?t=' + encodeURIComponent(token);
}

/** The pure helpers shipped to the page as `lib.<name>`. */
export const RUNTIME_LIB = {
  cartReducer,
  parseStoredCart,
  cartCount,
  formatMoney,
  isValidEmail,
  isSafeRedirect,
  decimalToHexQuantity,
  toHexChainId,
  walletErrorKind,
  classifyOrderStatus,
  zonedDayRange,
  parseCheckoutReturn,
  stripCheckoutParams,
  orderPagePath,
};
export type RuntimeLib = typeof RUNTIME_LIB;

/** Every data-action the runtime handles. The compiler test asserts the page uses no other. */
export const RUNTIME_ACTIONS = [
  'add-to-cart', 'open-cart', 'toggle-cart', 'close-drawer', 'checkout-crypto', 'checkout-fiat',
  'cart-inc', 'cart-dec', 'cart-remove', 'cart-retry', 'cart-clear',
  'book-service', 'booking-check', 'booking-slot', 'booking-hold',
  'toggle-theme', 'switch-currency',
] as const;

/** DOM side of the runtime. Runs in the browser only. */
export function runtimeMain(cfg: RuntimeConfig, lib: RuntimeLib, win: Window): void {
  var doc = win.document;
  var KEY = 'yourwei:cart:' + cfg.storeId;
  var taking = !!(cfg.rails.fiat || cfg.rails.crypto);
  var cart: CartState = lib.parseStoredCart(store(KEY));
  var quote: any = null;
  var quoteState = 'idle';
  var seq = 0;
  var busy = false;
  var trigger: HTMLElement | null = null;
  var drawer = doc.getElementById('yourwei-checkout-drawer');

  function byId(id: string): any { return doc.getElementById(id); }
  function store(key: string, value?: string): string | null {
    try {
      if (value === undefined) return win.localStorage.getItem(key);
      win.localStorage.setItem(key, value);
    } catch (e) { /* storage blocked: cart lives for this page view only */ }
    return null;
  }
  function save(): void { store(KEY, JSON.stringify(cart)); }
  function el(tag: string, attrs: Record<string, string> | null, text?: string): HTMLElement {
    var n = doc.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) { n.setAttribute(k, attrs[k] as string); });
    if (text != null) n.textContent = text;
    return n;
  }
  function errText(e: any): string { return e && e.message ? String(e.message) : 'unknown error'; }
  function announce(msg: string): void {
    var r = byId('yourwei-live');
    if (!r) return;
    r.textContent = '';
    win.setTimeout(function () { r.textContent = msg; }, 40);
  }
  function setMsg(msg: string, kind: string, state?: string): void {
    var m = byId('yourwei-cart-message');
    if (m) { m.textContent = msg; m.setAttribute('data-kind', kind); m.hidden = !msg; }
    if (drawer && state) drawer.setAttribute('data-checkout-state', state);
    if (msg) announce(msg);
  }
  function post(path: string, body: unknown): Promise<any> {
    return win.fetch(cfg.api + path, {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j: any) {
        if (!r.ok) {
          var err: any = new Error((j && typeof j.error === 'string' && j.error) || 'Request failed (' + r.status + ')');
          err.status = r.status;
          throw err;
        }
        return j;
      });
    });
  }
  function getJson(path: string): Promise<any> {
    return win.fetch(cfg.api + path, { method: 'GET', credentials: 'same-origin', cache: 'no-store' }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j: any) {
        if (!r.ok) {
          var err: any = new Error((j && typeof j.error === 'string' && j.error) || 'Request failed (' + r.status + ')');
          err.status = r.status;
          throw err;
        }
        return j;
      });
    });
  }
  function items(): CartItem[] { return cart.items.map(function (i) { return { productId: i.productId, qty: i.qty }; }); }
  function qtyOf(id: string): number {
    var hit = cart.items.filter(function (i) { return i.productId === id; })[0];
    return hit ? hit.qty : 0;
  }

  function renderCount(): void {
    var n = String(lib.cartCount(cart));
    Array.prototype.forEach.call(doc.querySelectorAll('.yw-cart-counter'), function (c: HTMLElement) {
      c.textContent = n;
      c.setAttribute('data-cart-count', n);
    });
  }
  function syncButtons(): void {
    var ready = cart.items.length > 0 && quoteState === 'ready' && !busy;
    ['yourwei-crypto-checkout-btn', 'yourwei-fiat-checkout-btn'].forEach(function (id) {
      var b = byId(id);
      if (b) b.disabled = !ready;
    });
  }
  function render(): void {
    var box = byId('yourwei-cart-items-container');
    var sub = byId('yourwei-cart-subtotal');
    if (!box) return;
    while (box.firstChild) box.removeChild(box.firstChild);
    box.setAttribute('aria-busy', quoteState === 'loading' ? 'true' : 'false');
    if (!cart.items.length) {
      box.appendChild(el('p', { 'class': 'yourwei-cart-empty-message' }, 'Your cart is empty.'));
      if (sub) sub.textContent = lib.formatMoney(0, 'USD');
      syncButtons();
      return;
    }
    if (quoteState === 'error') {
      box.appendChild(el('p', { 'class': 'yourwei-cart-error' }, 'Prices could not be loaded.'));
      box.appendChild(el('button', { type: 'button', 'class': 'yw-btn yw-btn-outline', 'data-action': 'cart-retry' }, 'Try again'));
      box.appendChild(el('button', { type: 'button', 'class': 'yw-btn yw-btn-outline', 'data-action': 'cart-clear' }, 'Empty cart'));
    } else if (quoteState === 'loading') {
      box.appendChild(el('p', { 'class': 'yourwei-cart-loading' }, 'Loading prices…'));
    }
    if (quote && quoteState !== 'error') {
      quote.lines.forEach(function (line: any) {
        var id = String(line.productId);
        var q = qtyOf(id);
        if (!q) return;
        var title = String(line.title || id);
        var row = el('div', { 'class': 'yourwei-cart-line', 'data-product-id': id });
        row.appendChild(el('span', { 'class': 'yourwei-cart-line-title' }, title));
        var ctl = el('span', { 'class': 'yourwei-cart-line-qty' });
        ctl.appendChild(el('button', { type: 'button', 'data-action': 'cart-dec', 'data-product-id': id, 'aria-label': 'Decrease quantity of ' + title }, '−'));
        ctl.appendChild(el('span', { 'aria-label': 'Quantity' }, String(q)));
        ctl.appendChild(el('button', { type: 'button', 'data-action': 'cart-inc', 'data-product-id': id, 'aria-label': 'Increase quantity of ' + title }, '+'));
        row.appendChild(ctl);
        row.appendChild(el('span', { 'class': 'yourwei-cart-line-total' },
          quoteState === 'ready' ? lib.formatMoney(line.lineCents, quote.currency) : '…'));
        row.appendChild(el('button', { type: 'button', 'class': 'yourwei-cart-remove', 'data-action': 'cart-remove', 'data-product-id': id, 'aria-label': 'Remove ' + title }, 'Remove'));
        box.appendChild(row);
      });
    }
    if (sub) sub.textContent = quote && quoteState === 'ready' ? lib.formatMoney(quote.subtotalCents, quote.currency) : '—';
    syncButtons();
  }
  function refreshQuote(): void {
    if (!cart.items.length) { quote = null; quoteState = 'idle'; render(); return; }
    var my = ++seq;
    quoteState = 'loading';
    render();
    post('/quote', { items: items() }).then(function (q: any) {
      if (my !== seq) return;
      if (!q || !Array.isArray(q.lines)) throw new Error('unexpected quote response');
      var before = lib.cartCount(cart);
      cart = lib.cartReducer(cart, { type: 'reconcile', productIds: q.lines.map(function (l: any) { return String(l.productId); }) });
      q.lines.forEach(function (l: any) {
        if (qtyOf(String(l.productId)) !== Number(l.qty)) cart = lib.cartReducer(cart, { type: 'setQty', productId: String(l.productId), qty: Number(l.qty) });
      });
      if (lib.cartCount(cart) !== before) { save(); renderCount(); announce('Your cart was updated to match what the store has available.'); }
      quote = q;
      quoteState = 'ready';
      render();
    }).catch(function (e: any) {
      if (my !== seq) return;
      quoteState = 'error';
      render();
      setMsg('Prices could not be loaded: ' + errText(e), 'error');
    });
  }
  function dispatch(action: CartAction): void {
    cart = lib.cartReducer(cart, action);
    save();
    renderCount();
    if (isOpen()) refreshQuote(); else render();
  }
  function setBusy(b: boolean): void { busy = b; if (drawer) drawer.setAttribute('aria-busy', b ? 'true' : 'false'); syncButtons(); }

  function isOpen(): boolean { return !!drawer && !drawer.hidden; }
  function syncToggles(open: boolean): void {
    Array.prototype.forEach.call(doc.querySelectorAll('[data-action="toggle-cart"],[data-action="open-cart"]'), function (b: HTMLElement) {
      b.setAttribute('aria-expanded', open ? 'true' : 'false');
      b.setAttribute('aria-controls', 'yourwei-checkout-drawer');
    });
  }
  function openDrawer(from: HTMLElement | null): void {
    if (!drawer) return;
    if (!isOpen()) trigger = from || (doc.activeElement as HTMLElement | null);
    drawer.hidden = false;
    drawer.setAttribute('aria-hidden', 'false');
    doc.body.style.overflow = 'hidden';
    var close = drawer.querySelector('.yourwei-drawer-close-btn') as HTMLElement | null;
    if (close) close.focus();
    syncToggles(true);
    refreshQuote();
  }
  function closeDrawer(): void {
    if (!drawer || !isOpen()) return;
    drawer.hidden = true;
    drawer.setAttribute('aria-hidden', 'true');
    doc.body.style.overflow = '';
    syncToggles(false);
    if (trigger && typeof trigger.focus === 'function' && doc.contains(trigger)) trigger.focus();
    trigger = null;
  }
  function focusables(): HTMLElement[] {
    if (!drawer) return [];
    var sel = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
    return Array.prototype.filter.call(drawer.querySelectorAll(sel), function (n: HTMLElement) {
      return !n.hidden && n.getClientRects().length > 0;
    }) as HTMLElement[];
  }

  function payFiat(): void {
    if (!cfg.rails.fiat || busy) return;
    var input = byId('yourwei-checkout-email');
    var email = input ? String(input.value).trim() : '';
    if (!lib.isValidEmail(email)) {
      setMsg('Enter a valid email address for your receipt.', 'error', 'invalid-email');
      if (input) input.focus();
      return;
    }
    setBusy(true);
    setMsg('Starting card checkout…', 'info', 'pending');
    post('/checkout/fiat', { items: items(), email: email }).then(function (r: any) {
      if (!r || !lib.isSafeRedirect(r.redirectUrl, win.location.origin)) throw new Error('the payment page address was not valid');
      setMsg('Redirecting to the payment page…', 'info', 'redirecting');
      win.location.assign(r.redirectUrl);
    }).catch(function (e: any) {
      setMsg('Card checkout could not start: ' + errText(e), 'error', 'failed');
      setBusy(false);
    });
  }

  function sleep(ms: number): Promise<void> { return new Promise(function (res) { win.setTimeout(res, ms); }); }
  async function pollConfirm(orderId: string, txHash: string): Promise<string> {
    for (var i = 0; i < 24; i++) {
      try {
        var c = await post('/checkout/crypto/confirm', { orderId: orderId, txHash: txHash });
        var k = lib.classifyOrderStatus(c && c.status);
        if (k !== 'pending') return k;
      } catch (e) { /* not mined yet or transient: keep polling */ }
      await sleep(i < 5 ? 3000 : 6000);
    }
    return 'pending';
  }
  async function payCrypto(): Promise<void> {
    if (!cfg.rails.crypto || busy) return;
    var provider = (win as any).ethereum;
    if (!provider || typeof provider.request !== 'function') {
      setMsg('No browser wallet found. Install an Ethereum-compatible wallet extension' + (cfg.rails.fiat ? ', or pay by card.' : '.'), 'error', 'no-wallet');
      return;
    }
    setBusy(true);
    try {
      setMsg('Connecting to your wallet…', 'info', 'connecting');
      var accounts = await provider.request({ method: 'eth_requestAccounts' });
      var from = accounts && accounts[0];
      if (!from) throw new Error('your wallet did not share an account');
      setMsg('Preparing your order…', 'info', 'preparing');
      var r = await post('/checkout/crypto', { items: items(), buyerAddress: from });
      var tx = r && r.tx;
      if (!tx || !tx.to) throw new Error('the store returned an invalid transaction');
      var want = lib.toHexChainId(tx.chainId);
      var net = String(parseInt(want, 16));
      var have = String(await provider.request({ method: 'eth_chainId' })).toLowerCase();
      if (have !== want) {
        setMsg('Switch your wallet to network ' + net + ' to continue.', 'pending', 'wrong-chain');
        try {
          await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: want }] });
        } catch (e) {
          var sk = lib.walletErrorKind(e);
          if (sk === 'unknown-chain') { setMsg('Your wallet does not have network ' + net + '. Add it in your wallet, then try again.', 'error', 'wrong-chain'); return; }
          if (sk === 'rejected') { setMsg('Payment needs network ' + net + '. Switch networks in your wallet and try again.', 'error', 'wrong-chain'); return; }
          throw e;
        }
        have = String(await provider.request({ method: 'eth_chainId' })).toLowerCase();
        if (have !== want) { setMsg('Your wallet is still on the wrong network. Switch to network ' + net + ' and try again.', 'error', 'wrong-chain'); return; }
      }
      setMsg('Confirm the payment in your wallet…', 'pending', 'awaiting-signature');
      var txHash = String(await provider.request({
        method: 'eth_sendTransaction',
        params: [{ from: from, to: tx.to, data: tx.data || '0x', value: lib.decimalToHexQuantity(tx.value == null ? '0' : tx.value) }],
      }));
      setMsg('Payment sent. Waiting for the network to confirm it (order ' + r.orderId + ')…', 'pending', 'pending');
      var outcome = await pollConfirm(String(r.orderId), txHash);
      if (outcome === 'confirmed') {
        cart = lib.cartReducer(cart, { type: 'clear' });
        save(); renderCount(); quote = null; quoteState = 'idle'; render();
        setMsg('Payment confirmed. Your order number is ' + r.orderId + '.', 'success', 'confirmed');
      } else if (outcome === 'failed') {
        setMsg('The payment failed on-chain. Order ' + r.orderId + ' was not paid.', 'error', 'failed');
      } else {
        setMsg('Your payment is still being confirmed. Keep order ' + r.orderId + ' and transaction ' + txHash + '.', 'pending', 'pending');
      }
    } catch (e) {
      var kind = lib.walletErrorKind(e);
      if (kind === 'rejected') setMsg('You cancelled the request in your wallet. No payment was sent.', 'error', 'rejected');
      else if (kind === 'busy') setMsg('Your wallet already has a request open. Check the wallet window.', 'error', 'failed');
      else setMsg('Crypto checkout failed: ' + errText(e), 'error', 'failed');
    } finally {
      setBusy(false);
    }
  }

  function bookingStatus(root: HTMLElement | null, msg: string): void {
    var s = root ? root.querySelector('.yourwei-booking-status') : null;
    if (s) s.textContent = msg;
    announce(msg);
  }
  function initBooking(): void {
    Array.prototype.forEach.call(doc.querySelectorAll('.yourwei-scheduler-root[data-service-id]'), function (root: HTMLElement) {
      var mount = root.querySelector('.yourwei-calendar-grid-container') || root;
      while (mount.firstChild) mount.removeChild(mount.firstChild);
      if (!taking) { mount.appendChild(el('p', { 'class': 'yourwei-booking-closed' }, 'This store is not taking bookings yet.')); return; }
      var ui = el('div', { 'class': 'yourwei-booking-ui' });
      var dl = el('label', null, 'Date ');
      var di = el('input', { type: 'date', 'class': 'yourwei-booking-date' }) as HTMLInputElement;
      di.min = new Date().toISOString().slice(0, 10);
      dl.appendChild(di);
      ui.appendChild(dl);
      ui.appendChild(el('button', { type: 'button', 'class': 'yw-btn yw-btn-outline', 'data-action': 'booking-check' }, 'Check availability'));
      ui.appendChild(el('div', { 'class': 'yourwei-booking-slots', role: 'group', 'aria-label': 'Available times' }));
      var el2 = el('label', null, 'Email ');
      el2.appendChild(el('input', { type: 'email', 'class': 'yourwei-booking-email', autocomplete: 'email' }));
      ui.appendChild(el2);
      ui.appendChild(el('button', { type: 'button', 'class': 'yw-btn yw-btn-primary', 'data-action': 'booking-hold', disabled: '' }, 'Hold selected time'));
      ui.appendChild(el('p', { 'class': 'yourwei-booking-status', role: 'status' }));
      mount.appendChild(ui);
    });
  }
  function tzOf(root: HTMLElement): string {
    var s = root.querySelector('select') as HTMLSelectElement | null;
    return s && s.value ? s.value : 'UTC';
  }

  function banner(kind: string, msg: string, link: string | null): void {
    var b = byId('yourwei-checkout-banner');
    if (!b) {
      b = el('div', { id: 'yourwei-checkout-banner', 'class': 'yourwei-checkout-banner', role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' });
      b.style.cssText = 'padding:0.75rem 1rem;text-align:center;background:var(--yw-color-surface-elevated);border-bottom:1px solid var(--yw-color-border-subtle);color:var(--yw-color-text-primary);';
      var main = byId('main-content');
      if (main && main.parentNode) main.parentNode.insertBefore(b, main);
      else doc.body.insertBefore(b, doc.body.firstChild);
    }
    b.setAttribute('data-kind', kind);
    while (b.firstChild) b.removeChild(b.firstChild);
    b.appendChild(el('span', null, msg));
    if (link) {
      b.appendChild(doc.createTextNode(' '));
      b.appendChild(el('a', { href: link }, 'View your order'));
    }
  }
  function handleCheckoutReturn(): void {
    var ret = lib.parseCheckoutReturn(win.location.search);
    var clean = lib.stripCheckoutParams(win.location.href);
    if (clean !== null) {
      try { win.history.replaceState(win.history.state, '', clean); } catch (e) { /* history blocked */ }
    }
    if (!ret) return;
    if (ret.kind === 'cancelled') {
      banner('info', 'Checkout was cancelled. Nothing was charged, and your cart is still here.', null);
      return;
    }
    var orderId = ret.orderId;
    var link = lib.orderPagePath(orderId, ret.token);
    banner('pending', 'Thanks! Confirming the payment for order ' + orderId + '…', null);
    var tries = 0;
    function check(): void {
      tries++;
      getJson('/orders/' + orderId).then(function (o: any) {
        var k = lib.classifyOrderStatus(o && o.status);
        if (k === 'confirmed') {
          cart = lib.cartReducer(cart, { type: 'clear' });
          save(); renderCount(); quote = null; quoteState = 'idle'; render();
          banner('success', 'Payment confirmed. Your order number is ' + orderId + '.', link);
          return;
        }
        if (k === 'failed') {
          banner('error', 'The payment for order ' + orderId + ' was not completed. Your cart is still here.', link);
          return;
        }
        retry();
      }).catch(function () { retry(); });
    }
    function retry(): void {
      if (tries >= 8) {
        banner('pending', 'Your payment for order ' + orderId + ' is still being confirmed. You will get an email once it is.', link);
        return;
      }
      win.setTimeout(check, tries < 4 ? 1500 : 3000);
    }
    check();
  }

  function applyTheme(): void {
    var t = store('yourwei:theme');
    if (t === 'light' || t === 'dark') doc.body.setAttribute('data-theme', t);
  }

  var actions: Record<string, (a: HTMLElement, ev: Event) => void> = {
    'add-to-cart': function (a, ev) {
      ev.preventDefault();
      if (!taking) { announce('This store is not taking orders yet.'); return; }
      var id = a.getAttribute('data-product-id') || '';
      dispatch({ type: 'add', productId: id });
      announce('Added ' + (a.getAttribute('data-title') || 'item') + ' to your cart.');
      openDrawer(a);
    },
    'open-cart': function (a, ev) { ev.preventDefault(); openDrawer(a); },
    'toggle-cart': function (a, ev) { ev.preventDefault(); if (isOpen()) closeDrawer(); else openDrawer(a); },
    'close-drawer': function (_a, ev) { ev.preventDefault(); closeDrawer(); },
    'checkout-fiat': function () { payFiat(); },
    'checkout-crypto': function () { payCrypto(); },
    'cart-inc': function (a) { dispatch({ type: 'increment', productId: a.getAttribute('data-product-id') || '' }); },
    'cart-dec': function (a) { dispatch({ type: 'decrement', productId: a.getAttribute('data-product-id') || '' }); },
    'cart-remove': function (a) { dispatch({ type: 'remove', productId: a.getAttribute('data-product-id') || '' }); announce('Item removed from your cart.'); },
    'cart-retry': function () { refreshQuote(); },
    'cart-clear': function () { dispatch({ type: 'clear' }); announce('Your cart is empty.'); },
    'book-service': function () {
      win.setTimeout(function () { var i = doc.querySelector('.yourwei-booking-date') as HTMLElement | null; if (i) i.focus(); }, 60);
    },
    'booking-check': function (a) {
      var root = a.closest('.yourwei-scheduler-root') as HTMLElement | null;
      if (!root) return;
      var date = root.querySelector('.yourwei-booking-date') as HTMLInputElement | null;
      var tz = tzOf(root);
      var range = lib.zonedDayRange(date ? date.value : '', tz);
      if (!range) { bookingStatus(root, 'Choose a date first.'); return; }
      var list = root.querySelector('.yourwei-booking-slots') as HTMLElement;
      while (list.firstChild) list.removeChild(list.firstChild);
      root.removeAttribute('data-selected-start');
      (root.querySelector('[data-action="booking-hold"]') as HTMLButtonElement).disabled = true;
      bookingStatus(root, 'Checking availability…');
      post('/bookings/availability', { serviceId: root.getAttribute('data-service-id'), from: range.from, to: range.to }).then(function (r: any) {
        var slots = r && Array.isArray(r.slots) ? r.slots : [];
        if (!slots.length) { bookingStatus(root, 'No open times on this date.'); return; }
        var fmt: Intl.DateTimeFormat;
        try { fmt = new Intl.DateTimeFormat(undefined, { timeZone: tz, hour: 'numeric', minute: '2-digit' }); } catch (e) { fmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }); }
        slots.forEach(function (s: any) {
          var d = new Date(s.start);
          if (isNaN(d.getTime())) return;
          list.appendChild(el('button', { type: 'button', 'class': 'yw-btn yw-btn-outline', 'data-action': 'booking-slot', 'data-start': String(s.start), 'aria-pressed': 'false' }, fmt.format(d)));
        });
        bookingStatus(root, slots.length + ' open time' + (slots.length === 1 ? '' : 's') + ' found.');
      }).catch(function (e: any) { bookingStatus(root, 'Availability could not be loaded: ' + errText(e)); });
    },
    'booking-slot': function (a) {
      var root = a.closest('.yourwei-scheduler-root') as HTMLElement | null;
      if (!root) return;
      Array.prototype.forEach.call(root.querySelectorAll('[data-action="booking-slot"]'), function (b: HTMLElement) { b.setAttribute('aria-pressed', b === a ? 'true' : 'false'); });
      root.setAttribute('data-selected-start', a.getAttribute('data-start') || '');
      (root.querySelector('[data-action="booking-hold"]') as HTMLButtonElement).disabled = false;
    },
    'booking-hold': function (a) {
      var root = a.closest('.yourwei-scheduler-root') as HTMLElement | null;
      if (!root) return;
      var start = root.getAttribute('data-selected-start');
      var em = root.querySelector('.yourwei-booking-email') as HTMLInputElement | null;
      var email = em ? em.value.trim() : '';
      if (!start) { bookingStatus(root, 'Choose a time first.'); return; }
      if (!lib.isValidEmail(email)) { bookingStatus(root, 'Enter a valid email address.'); if (em) em.focus(); return; }
      (a as HTMLButtonElement).disabled = true;
      bookingStatus(root, 'Holding your time…');
      post('/bookings/hold', { serviceId: root.getAttribute('data-service-id'), start: start, email: email }).then(function (r: any) {
        bookingStatus(root, 'Time held. Booking reference ' + r.bookingId + ', order ' + r.orderId + '.');
      }).catch(function (e: any) {
        (a as HTMLButtonElement).disabled = false;
        bookingStatus(root, 'That time could not be held: ' + errText(e));
      });
    },
    'toggle-theme': function (a) {
      var cur = doc.body.getAttribute('data-theme');
      var dark = cur === 'dark' || (cur !== 'light' && !!win.matchMedia && win.matchMedia('(prefers-color-scheme: dark)').matches);
      var next = dark ? 'light' : 'dark';
      doc.body.setAttribute('data-theme', next);
      a.setAttribute('aria-pressed', next === 'dark' ? 'true' : 'false');
      store('yourwei:theme', next);
    },
    'switch-currency': function (a) {
      var s = a as HTMLSelectElement;
      if (s.value !== 'USD') {
        s.value = 'USD';
        announce('Prices are only available in USD.');
      }
    },
  };

  doc.addEventListener('click', function (ev) {
    var t = ev.target as Element | null;
    var a = t && t.closest ? (t.closest('[data-action]') as HTMLElement | null) : null;
    if (!a || a.tagName === 'SELECT') return;
    var h = actions[a.getAttribute('data-action') || ''];
    if (h) h(a, ev);
  });
  doc.addEventListener('change', function (ev) {
    var t = ev.target as HTMLElement | null;
    if (t && t.getAttribute && t.getAttribute('data-action') === 'switch-currency') {
      var h = actions['switch-currency'];
      if (h) h(t, ev);
    }
  });
  doc.addEventListener('keydown', function (ev) {
    if (!isOpen() || !drawer) return;
    if (ev.key === 'Escape' || ev.key === 'Esc') { ev.preventDefault(); closeDrawer(); return; }
    if (ev.key !== 'Tab') return;
    var f = focusables();
    if (!f.length) { ev.preventDefault(); return; }
    var first = f[0] as HTMLElement;
    var last = f[f.length - 1] as HTMLElement;
    var act = doc.activeElement;
    if (ev.shiftKey && (act === first || !drawer.contains(act))) { ev.preventDefault(); last.focus(); }
    else if (!ev.shiftKey && (act === last || !drawer.contains(act))) { ev.preventDefault(); first.focus(); }
  });

  if (!taking) {
    Array.prototype.forEach.call(doc.querySelectorAll('[data-action="add-to-cart"]'), function (b: HTMLButtonElement) {
      b.disabled = true;
      b.setAttribute('aria-disabled', 'true');
      b.textContent = 'Not taking orders yet';
    });
  }
  if (drawer) { drawer.hidden = true; drawer.setAttribute('aria-hidden', 'true'); }
  applyTheme();
  initBooking();
  renderCount();
  render();
  handleCheckoutReturn();
}

function scriptSafeJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .split(String.fromCharCode(0x2028)).join('\\u2028')
    .split(String.fromCharCode(0x2029)).join('\\u2029');
}

/** `var lib={...}` source for the pure helpers, exactly as shipped to the page. */
export function buildRuntimeLibSource(): string {
  return 'var lib={};\n' + (Object.keys(RUNTIME_LIB) as Array<keyof RuntimeLib>)
    .map((k) => 'lib.' + k + '=(' + RUNTIME_LIB[k].toString() + ');')
    .join('\n');
}

/** The full inline runtime (without the <script> tag). */
export function buildClientRuntimeScript(cfg: RuntimeConfig): string {
  const src = '(function(){"use strict";\n' + buildRuntimeLibSource() +
    '\nvar main=(' + runtimeMain.toString() + ');\n' +
    'function start(){main(' + scriptSafeJson(cfg) + ',lib,window);}\n' +
    'if(document.readyState==="loading"){document.addEventListener("DOMContentLoaded",start);}else{start();}\n})();';
  // Drop indentation only. Safe because the runtime has no template literals
  // or multi-line strings.
  const compact = src.split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
  if (/<\/script/i.test(compact) || compact.indexOf('<!--') >= 0) {
    throw new Error('client runtime contains a sequence that would break out of <script>');
  }
  return compact;
}
