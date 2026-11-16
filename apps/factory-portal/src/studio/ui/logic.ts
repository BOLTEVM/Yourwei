/**
 * Pure logic of the Builder Studio browser UI (swarm contract section 9).
 *
 * Every function in UI_LIB is serialised with Function.prototype.toString()
 * into the studio page (same technique as site-builder's client_runtime.ts).
 * Rules for editing this file:
 *  - each exported function must be SELF-CONTAINED: no references to other
 *    module-level identifiers (they do not exist in the page). Small helpers
 *    are declared inside the function that needs them.
 *  - ES2017 syntax only (no `?.`, `??`, object spread, optional catch binding,
 *    BigInt). Tests check the shipped source.
 *  - no DOM access: these run in Bun tests as well as the browser.
 */

/* ------------------------------------------------------------------------ */
/* Types (erased at runtime)                                                */
/* ------------------------------------------------------------------------ */

export type FormFieldKind =
  | 'text' | 'textarea' | 'richtext' | 'number' | 'money_cents' | 'boolean'
  | 'select' | 'url' | 'image' | 'list' | 'color';

export interface FormField {
  path: string;
  label: string;
  kind: FormFieldKind;
  required: boolean;
  options?: string[];
  max?: number;
  itemFields?: FormField[];
  help?: string;
}

export interface BlockFormSchema { type: string; label: string; fields: FormField[] }

export interface LintIssue { severity: 'error' | 'warning'; blockId?: string; pageSlug?: string; message: string }

/** A draft is a SiteManifest (contract section 1); kept loose for the client. */
export type Draft = any;

export interface History {
  past: string[];
  future: string[];
  cap: number;
  lastKey: string | null;
  lastAt: number;
}

export type DraftOp =
  | { type: 'page.add'; title: string; pageId: string; now: number }
  | { type: 'page.rename'; slug: string; title: string; newSlug?: string }
  | { type: 'page.delete'; slug: string }
  | { type: 'page.move'; from: number; to: number }
  | { type: 'page.seo'; slug: string; title?: string; description?: string }
  | { type: 'block.add'; pageSlug: string; block: any; index?: number }
  | { type: 'block.remove'; pageSlug: string; blockId: string }
  | { type: 'block.move'; pageSlug: string; from: number; to: number }
  | { type: 'block.duplicate'; pageSlug: string; blockId: string; newId: string }
  | { type: 'block.set'; pageSlug: string; blockId: string; path: string; value: unknown }
  | { type: 'block.visible'; pageSlug: string; blockId: string; visible: boolean }
  | { type: 'grid.fill'; pageSlug: string; blockId: string }
  | { type: 'product.add'; productId: string; title?: string }
  | { type: 'product.update'; productId: string; patch: Record<string, unknown> }
  | { type: 'product.remove'; productId: string }
  | { type: 'product.move'; from: number; to: number }
  | { type: 'service.add'; serviceId: string; timezone?: string }
  | { type: 'service.update'; serviceId: string; patch: Record<string, unknown> }
  | { type: 'service.remove'; serviceId: string }
  | { type: 'store.set'; field: 'storeName' | 'faviconUrl' | 'contactEmail'; value: string }
  | { type: 'legal.set'; kind: 'privacy' | 'terms' | 'returns'; on: boolean }
  | { type: 'policies.set'; path: string; value: unknown; now: number }
  | { type: 'payments.set'; patch: Record<string, unknown> };

export type OpResult = { ok: true; draft: Draft } | { ok: false; error: string };

export type NavTarget =
  | { kind: 'block'; pageSlug: string; blockId: string; path?: string }
  | { kind: 'page'; pageSlug: string }
  | { kind: 'product'; productId: string }
  | { kind: 'service'; serviceId: string }
  | { kind: 'products' }
  | { kind: 'settings'; section: 'general' | 'legal' | 'payments' | 'domains' | 'members'; field?: string }
  | { kind: 'publish' };

export interface FieldControl {
  control: 'input' | 'textarea' | 'richtext' | 'checkbox' | 'select' | 'money' | 'image' | 'list' | 'color';
  inputType: string;
  inputMode?: string;
  maxLength?: number;
}

export type BridgeMessage =
  | { type: 'ready'; page: string }
  | { type: 'select'; page: string; blockId: string }
  | { type: 'edit'; page: string; blockId: string; path: string; text: string };

export interface ChecklistItem { id: string; label: string; done: boolean; hint: string; target: NavTarget }

export interface RichNode { t: 'text' | 'el'; v?: string; tag?: string; href?: string; c?: RichNode[] }

/* ------------------------------------------------------------------------ */
/* Undo / redo over JSON snapshots                                          */
/* ------------------------------------------------------------------------ */

/** A fresh, empty history. `cap` bounds the undo stack (default 100). */
export function historyCreate(cap?: number): History {
  var c = typeof cap === 'number' && cap >= 1 ? Math.floor(cap) : 100;
  return { past: [], future: [], cap: c, lastKey: null, lastAt: 0 };
}

/**
 * Records `before` (the snapshot BEFORE a change) as an undo point and clears
 * redo. Consecutive changes with the same non-empty `key` within 1.5 s are
 * coalesced (typing in one field is one undo step). An identical snapshot to
 * the last undo point is not recorded twice.
 */
export function historyRecord(h: History, before: string, key?: string | null, now?: number): History {
  var t = typeof now === 'number' ? now : 0;
  var k = key ? String(key) : null;
  var past = h.past.slice();
  var coalesce = k !== null && h.lastKey === k && t - h.lastAt < 1500 && past.length > 0;
  if (!coalesce && past[past.length - 1] !== before) past.push(before);
  while (past.length > h.cap) past.shift();
  return { past: past, future: [], cap: h.cap, lastKey: k, lastAt: t };
}

/** Steps back. Returns null when there is nothing to undo. */
export function historyUndo(h: History, current: string): { history: History; snapshot: string } | null {
  if (h.past.length === 0) return null;
  var past = h.past.slice();
  var snap = past.pop() as string;
  var future = h.future.slice();
  future.push(current);
  while (future.length > h.cap) future.shift();
  return { history: { past: past, future: future, cap: h.cap, lastKey: null, lastAt: 0 }, snapshot: snap };
}

/** Steps forward. Returns null when there is nothing to redo. */
export function historyRedo(h: History, current: string): { history: History; snapshot: string } | null {
  if (h.future.length === 0) return null;
  var future = h.future.slice();
  var snap = future.pop() as string;
  var past = h.past.slice();
  past.push(current);
  while (past.length > h.cap) past.shift();
  return { history: { past: past, future: future, cap: h.cap, lastKey: null, lastAt: 0 }, snapshot: snap };
}

/* ------------------------------------------------------------------------ */
/* Money                                                                    */
/* ------------------------------------------------------------------------ */

/**
 * Parses what a merchant types as a dollar amount into integer cents, with no
 * floating point: "12" -> 1200, "$1,234.5" -> 123450, "0.05" -> 5.
 * Returns null for empty, negative, malformed, more than 2 decimals, or above
 * $100,000,000.00.
 */
export function dollarsToCents(input: unknown): number | null {
  if (typeof input === 'number') {
    if (!isFinite(input) || input < 0) return null;
    input = String(input);
  }
  if (typeof input !== 'string') return null;
  var s = input.trim().replace(/^\$\s*/, '').replace(/,/g, '');
  if (!/^(\d+)(\.(\d{0,2}))?$/.test(s) && !/^\.(\d{1,2})$/.test(s)) return null;
  var parts = s.split('.');
  var whole = parts[0] === '' ? '0' : (parts[0] as string);
  var frac = parts.length > 1 ? (parts[1] as string) : '';
  while (frac.length < 2) frac += '0';
  whole = whole.replace(/^0+(?=\d)/, '');
  if (whole.length > 9) return null;
  var cents = parseInt(whole, 10) * 100 + parseInt(frac, 10);
  if (!(cents >= 0) || cents > 10000000000) return null;
  return cents;
}

/** Integer cents to a plain dollar string for an input: 123450 -> "1234.50". */
export function centsToDollars(cents: unknown): string {
  if (typeof cents !== 'number' || !isFinite(cents) || Math.floor(cents) !== cents) return '';
  var neg = cents < 0;
  var a = Math.abs(cents);
  var whole = Math.floor(a / 100);
  var frac = a % 100;
  return (neg ? '-' : '') + String(whole) + '.' + (frac < 10 ? '0' : '') + String(frac);
}

/** Cents to a display price: 123450 -> "$1,234.50". */
export function formatPrice(cents: unknown): string {
  if (typeof cents !== 'number' || !isFinite(cents) || Math.floor(cents) !== cents) return '';
  var a = Math.abs(cents);
  var whole = String(Math.floor(a / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  var frac = a % 100;
  return (cents < 0 ? '-' : '') + '$' + whole + '.' + (frac < 10 ? '0' : '') + String(frac);
}

/* ------------------------------------------------------------------------ */
/* Small validators / formatters                                            */
/* ------------------------------------------------------------------------ */

export function isAddress(v: unknown): boolean {
  return typeof v === 'string' && /^0x[0-9a-fA-F]{40}$/.test(v);
}

export function isEmail(v: unknown): boolean {
  return typeof v === 'string' && v.length <= 254 && /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(v.trim());
}

export function isHttpsUrl(v: unknown): boolean {
  if (typeof v !== 'string' || v.length > 2048) return false;
  return /^https:\/\/[^\s/?#]+\.[^\s/?#]+([/?#][^\s]*)?$/i.test(v.trim());
}

/** Links a merchant may type in a url field: https, http, mailto, tel, /path or #anchor. */
export function isSafeLink(v: unknown): boolean {
  if (typeof v !== 'string') return false;
  var s = v.trim();
  if (!s || s.length > 2048 || /\s/.test(s)) return false;
  if (/^(https?:\/\/[^/?#]+|mailto:[^\s]+|tel:[+0-9() -]+)/i.test(s)) return true;
  if (/^\/(?!\/)/.test(s) || s === '/') return true;
  return /^#[A-Za-z0-9_-]*$/.test(s);
}

/** Lowercase url-safe slug, made unique against `taken` with -2, -3, ... */
export function slugify(text: unknown, taken?: string[]): string {
  var base = String(text == null ? '' : text).toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
  if (!base) base = 'page';
  if (!/^[a-z0-9]/.test(base)) base = 'p-' + base;
  var list = taken || [];
  var reserved = ['products', 'legal', 'api', 'favicon', 'sitemap', 'robots', 'home'];
  var slug = base;
  var n = 2;
  while (list.indexOf(slug) >= 0 || reserved.indexOf(slug) >= 0) {
    slug = base + '-' + n;
    n++;
  }
  return slug;
}

/** Store id suggestion from a store name: 1-64 chars of [a-z0-9-]. */
export function storeIdFromName(name: unknown): string {
  var s = String(name == null ? '' : name).toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/g, '');
  return s;
}

export function isValidStoreId(v: unknown): boolean {
  return typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v);
}

export function formatBytes(n: unknown): string {
  if (typeof n !== 'number' || !isFinite(n) || n < 0) return '';
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (Math.round(n / 102.4) / 10) + ' KB';
  return (Math.round(n / (1024 * 104.8576)) / 10) + ' MB';
}

/** "0x1234…abcd" */
export function shortAddress(a: unknown): string {
  if (typeof a !== 'string') return '';
  return a.length > 12 ? a.slice(0, 6) + '…' + a.slice(-4) : a;
}

/**
 * Object path lookup: "props.primaryCta.label", "props.items.0.question".
 * Form paths are relative to the block (contract section 9); '' is the value itself.
 */
export function getPath(obj: unknown, path: string): unknown {
  var p = String(path == null ? '' : path);
  if (!p) return obj;
  var segs = p.split('.');
  var cur: any = obj;
  for (var i = 0; i < segs.length; i++) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    var k = segs[i] as string;
    if (!Object.prototype.hasOwnProperty.call(cur, k)) return undefined;
    cur = cur[k];
  }
  return cur;
}

/* ------------------------------------------------------------------------ */
/* Draft reducer                                                            */
/* ------------------------------------------------------------------------ */

/**
 * Applies one editing operation to a draft SiteManifest and returns a NEW
 * draft (the input is never mutated), or an error a merchant can read.
 */
export function applyDraftOp(draft: Draft, op: DraftOp): OpResult {
  function clone(x: any): any { return JSON.parse(JSON.stringify(x)); }
  function fail(msg: string): OpResult { return { ok: false, error: msg }; }
  function badKey(k: string): boolean { return k === '__proto__' || k === 'prototype' || k === 'constructor'; }
  function setPath(obj: any, path: string, value: unknown): boolean {
    var p = String(path || '');
    if (!p) return false;
    var segs = p.split('.');
    var cur = obj;
    for (var i = 0; i < segs.length - 1; i++) {
      var k = segs[i] as string;
      if (badKey(k)) return false;
      var nextIsIndex = /^\d+$/.test(segs[i + 1] as string);
      if (cur[k] === null || cur[k] === undefined || typeof cur[k] !== 'object') cur[k] = nextIsIndex ? [] : {};
      cur = cur[k];
    }
    var last = segs[segs.length - 1] as string;
    if (badKey(last)) return false;
    if (value === undefined) {
      if (Array.isArray(cur) && /^\d+$/.test(last)) cur.splice(Number(last), 1);
      else delete cur[last];
    } else {
      cur[last] = value;
    }
    return true;
  }
  function slugOf(text: string, taken: string[]): string {
    var base = String(text).toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/g, '');
    if (!base) base = 'item';
    var reserved = ['products', 'legal', 'api', 'favicon', 'sitemap', 'robots', 'home'];
    var s = base;
    var n = 2;
    while (taken.indexOf(s) >= 0 || reserved.indexOf(s) >= 0) { s = base + '-' + n; n++; }
    return s;
  }
  function page(d: any, slug: string): any {
    for (var i = 0; i < d.pages.length; i++) if (d.pages[i].slug === slug) return d.pages[i];
    return null;
  }
  function findBlock(pg: any, id: string): any {
    if (pg.header && pg.header.id === id) return pg.header;
    if (pg.footer && pg.footer.id === id) return pg.footer;
    for (var i = 0; i < pg.blocks.length; i++) if (pg.blocks[i].id === id) return pg.blocks[i];
    return null;
  }
  function renumber(pg: any): void { pg.blocks.forEach(function (b: any, i: number) { b.order = i; }); }
  function move(arr: any[], from: number, to: number): boolean {
    if (!(from >= 0 && from < arr.length && to >= 0 && to < arr.length)) return false;
    var it = arr.splice(from, 1)[0];
    arr.splice(to, 0, it);
    return true;
  }
  function stamp(pg: any): void { if (pg) pg.updatedAt = Math.max(Date.now(), (pg.updatedAt || 0) + 1); }

  if (!draft || typeof draft !== 'object' || !Array.isArray(draft.pages)) return fail('No site is loaded.');
  if (!op || typeof op !== 'object') return fail('Unknown change.');
  var d = clone(draft);
  if (!Array.isArray(d.products)) d.products = [];
  if (!Array.isArray(d.services)) d.services = [];
  if (!d.legal || typeof d.legal !== 'object') d.legal = {};
  if (!d.payments || typeof d.payments !== 'object') d.payments = { fiat: false, crypto: false };
  var o: any = op;
  var pg: any;
  var b: any;
  var i: number;

  switch (o.type) {
    case 'page.add': {
      var title = String(o.title || '').trim();
      if (!title) return fail('Give the page a name.');
      if (title.length > 120) return fail('Page names can be at most 120 characters.');
      if (d.pages.length >= 50) return fail('A site can have at most 50 pages.');
      var home = page(d, 'home') || d.pages[0];
      var slug = slugOf(title, d.pages.map(function (p: any) { return p.slug; }));
      var now = typeof o.now === 'number' ? o.now : 1;
      d.pages.push({
        version: '1.0.0',
        pageId: String(o.pageId),
        storeId: d.storeId,
        slug: slug,
        title: title,
        seo: { title: title.slice(0, 70), description: '', keywords: [], robots: 'index, follow' },
        themeConfig: clone(home.themeConfig),
        header: clone(home.header),
        blocks: [],
        footer: clone(home.footer),
        createdAt: now,
        updatedAt: now,
      });
      return { ok: true, draft: d };
    }
    case 'page.rename': {
      pg = page(d, o.slug);
      if (!pg) return fail('That page no longer exists.');
      var t = String(o.title || '').trim();
      if (!t) return fail('Give the page a name.');
      if (t.length > 120) return fail('Page names can be at most 120 characters.');
      pg.title = t;
      if (o.newSlug !== undefined && pg.slug !== 'home') {
        var ns = String(o.newSlug);
        if (!/^[a-z0-9][a-z0-9_-]{0,95}$/.test(ns)) return fail('Page addresses use lowercase letters, numbers and dashes.');
        var reservedSlugs = ['products', 'legal', 'api', 'favicon', 'sitemap', 'robots', 'home'];
        if (reservedSlugs.indexOf(ns) >= 0) return fail("'" + ns + "' is reserved. Pick another page address.");
        for (i = 0; i < d.pages.length; i++) if (d.pages[i] !== pg && d.pages[i].slug === ns) return fail('Another page already uses /' + ns + '.');
        pg.slug = ns;
      }
      stamp(pg);
      return { ok: true, draft: d };
    }
    case 'page.delete': {
      if (o.slug === 'home') return fail("The home page can't be deleted.");
      var before = d.pages.length;
      d.pages = d.pages.filter(function (p: any) { return p.slug !== o.slug; });
      if (d.pages.length === before) return fail('That page no longer exists.');
      return { ok: true, draft: d };
    }
    case 'page.move':
      if (!move(d.pages, o.from, o.to)) return fail("That page can't move there.");
      return { ok: true, draft: d };
    case 'page.seo': {
      pg = page(d, o.slug);
      if (!pg) return fail('That page no longer exists.');
      if (!pg.seo || typeof pg.seo !== 'object') pg.seo = { title: pg.title, description: '', keywords: [], robots: 'index, follow' };
      if (o.title !== undefined) {
        var st = String(o.title);
        if (st.length > 70) return fail('Search titles can be at most 70 characters.');
        pg.seo.title = st;
      }
      if (o.description !== undefined) {
        var sd = String(o.description);
        if (sd.length > 160) return fail('Search descriptions can be at most 160 characters.');
        pg.seo.description = sd;
      }
      stamp(pg);
      return { ok: true, draft: d };
    }
    case 'block.add': {
      pg = page(d, o.pageSlug);
      if (!pg) return fail('That page no longer exists.');
      if (!o.block || typeof o.block !== 'object' || typeof o.block.id !== 'string') return fail('Unknown section type.');
      if (o.block.type === 'HEADER' || o.block.type === 'FOOTER') return fail('Every page already has a header and footer.');
      if (pg.blocks.length >= 50) return fail('A page can have at most 50 sections.');
      if (findBlock(pg, o.block.id)) return fail('A section with that id already exists.');
      var idx = typeof o.index === 'number' && o.index >= 0 && o.index <= pg.blocks.length ? o.index : pg.blocks.length;
      pg.blocks.splice(idx, 0, clone(o.block));
      renumber(pg);
      stamp(pg);
      return { ok: true, draft: d };
    }
    case 'block.remove': {
      pg = page(d, o.pageSlug);
      if (!pg) return fail('That page no longer exists.');
      if ((pg.header && pg.header.id === o.blockId) || (pg.footer && pg.footer.id === o.blockId)) return fail("The header and footer can't be removed.");
      var n0 = pg.blocks.length;
      pg.blocks = pg.blocks.filter(function (x: any) { return x.id !== o.blockId; });
      if (pg.blocks.length === n0) return fail('That section no longer exists.');
      renumber(pg);
      stamp(pg);
      return { ok: true, draft: d };
    }
    case 'block.move': {
      pg = page(d, o.pageSlug);
      if (!pg) return fail('That page no longer exists.');
      if (!move(pg.blocks, o.from, o.to)) return fail("That section can't move there.");
      renumber(pg);
      stamp(pg);
      return { ok: true, draft: d };
    }
    case 'block.duplicate': {
      pg = page(d, o.pageSlug);
      if (!pg) return fail('That page no longer exists.');
      var at = -1;
      for (i = 0; i < pg.blocks.length; i++) if (pg.blocks[i].id === o.blockId) at = i;
      if (at < 0) return fail('Only page sections can be duplicated.');
      if (pg.blocks.length >= 50) return fail('A page can have at most 50 sections.');
      if (findBlock(pg, o.newId)) return fail('A section with that id already exists.');
      var copy = clone(pg.blocks[at]);
      copy.id = String(o.newId);
      pg.blocks.splice(at + 1, 0, copy);
      renumber(pg);
      stamp(pg);
      return { ok: true, draft: d };
    }
    case 'block.set': {
      pg = page(d, o.pageSlug);
      if (!pg) return fail('That page no longer exists.');
      b = findBlock(pg, o.blockId);
      if (!b) return fail('That section no longer exists.');
      // Paths are relative to the block: props.*, styles.* or visible.
      var bp = String(o.path || '');
      if (!/^(props|styles)\.[A-Za-z0-9_.]+$|^visible$/.test(bp)) return fail('That field cannot be changed.');
      if (!b.props || typeof b.props !== 'object') b.props = {};
      if (!setPath(b, bp, o.value === undefined ? undefined : clone({ v: o.value }).v)) return fail('That field cannot be changed.');
      stamp(pg);
      return { ok: true, draft: d };
    }
    case 'block.visible': {
      pg = page(d, o.pageSlug);
      if (!pg) return fail('That page no longer exists.');
      b = findBlock(pg, o.blockId);
      if (!b) return fail('That section no longer exists.');
      b.visible = !!o.visible;
      stamp(pg);
      return { ok: true, draft: d };
    }
    case 'grid.fill': {
      pg = page(d, o.pageSlug);
      if (!pg) return fail('That page no longer exists.');
      b = findBlock(pg, o.blockId);
      if (!b || b.type !== 'PRODUCT_GRID') return fail('That section is not a product grid.');
      var items = d.products.filter(function (p: any) { return typeof p.imageUrl === 'string' && p.imageUrl; }).slice(0, 100).map(function (p: any) {
        var item: any = {
          productId: p.productId, title: p.title, slug: p.slug, basePriceCents: p.priceCents, currency: 'USD',
          mediaUrl: p.imageUrl, altText: p.imageAlt || '', badges: [],
          inventoryQuantity: typeof p.inventory === 'number' ? p.inventory : 10,
          requiresShipping: p.kind !== 'digital', variantsCount: 1,
        };
        return item;
      });
      if (items.length === 0) return fail('Add a photo to at least one product first; the grid only shows products with photos.');
      b.props.products = items;
      stamp(pg);
      return { ok: true, draft: d };
    }
    case 'product.add': {
      if (d.products.length >= 2000) return fail('A store can have at most 2,000 products.');
      var pid = String(o.productId);
      for (i = 0; i < d.products.length; i++) if (d.products[i].productId === pid) return fail('A product with that id already exists.');
      var ptitle = String(o.title || 'New product');
      d.products.push({
        productId: pid,
        slug: slugOf(ptitle, d.products.map(function (p: any) { return p.slug; })),
        title: ptitle, description: '', priceCents: 0, currency: 'USD', inventory: null, kind: 'physical',
      });
      return { ok: true, draft: d };
    }
    case 'product.update': {
      var prod: any = null;
      for (i = 0; i < d.products.length; i++) if (d.products[i].productId === o.productId) prod = d.products[i];
      if (!prod) return fail('That product no longer exists.');
      var patch = o.patch || {};
      var allowed = ['title', 'description', 'priceCents', 'imageUrl', 'imageAlt', 'inventory', 'kind', 'slug'];
      var keys = Object.keys(patch);
      for (i = 0; i < keys.length; i++) {
        var key = keys[i] as string;
        if (allowed.indexOf(key) < 0) return fail('That product field cannot be changed.');
        var val = patch[key];
        if (key === 'priceCents' && !(typeof val === 'number' && Math.floor(val) === val && val >= 0)) return fail('Enter a price like 12.50.');
        if (key === 'inventory' && !(val === null || (typeof val === 'number' && Math.floor(val) === val && val >= 0))) return fail('Stock must be a whole number, or empty to not track it.');
        if (key === 'kind' && val !== 'physical' && val !== 'digital') return fail('Pick physical or digital.');
        if (key === 'slug') {
          if (typeof val !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,95}$/.test(val)) return fail('Product addresses use lowercase letters, numbers and dashes.');
          for (var j = 0; j < d.products.length; j++) if (d.products[j] !== prod && d.products[j].slug === val) return fail('Another product already uses that address.');
        }
        if (val === undefined || ((key === 'imageUrl' || key === 'imageAlt') && val === '')) delete prod[key];
        else prod[key] = val;
      }
      return { ok: true, draft: d };
    }
    case 'product.remove': {
      var pl = d.products.length;
      d.products = d.products.filter(function (p: any) { return p.productId !== o.productId; });
      if (d.products.length === pl) return fail('That product no longer exists.');
      return { ok: true, draft: d };
    }
    case 'product.move':
      if (!move(d.products, o.from, o.to)) return fail("That product can't move there.");
      return { ok: true, draft: d };
    case 'service.add': {
      if (d.services.length >= 200) return fail('A store can have at most 200 services.');
      var sid = String(o.serviceId);
      for (i = 0; i < d.services.length; i++) if (d.services[i].serviceId === sid) return fail('A service with that id already exists.');
      d.services.push({ serviceId: sid, title: 'New service', durationMinutes: 60, depositCents: 0, timezone: o.timezone || 'UTC' });
      return { ok: true, draft: d };
    }
    case 'service.update': {
      var svc: any = null;
      for (i = 0; i < d.services.length; i++) if (d.services[i].serviceId === o.serviceId) svc = d.services[i];
      if (!svc) return fail('That service no longer exists.');
      var sp = o.patch || {};
      var sk = Object.keys(sp);
      for (i = 0; i < sk.length; i++) {
        var k2 = sk[i] as string;
        var v2 = sp[k2];
        if (['title', 'durationMinutes', 'depositCents', 'timezone'].indexOf(k2) < 0) return fail('That service field cannot be changed.');
        if (k2 === 'durationMinutes' && !(typeof v2 === 'number' && Math.floor(v2) === v2 && v2 > 0 && v2 <= 1440)) return fail('Duration must be 1 to 1440 minutes.');
        if (k2 === 'depositCents' && !(typeof v2 === 'number' && Math.floor(v2) === v2 && v2 >= 0)) return fail('Enter a deposit like 25.00.');
        svc[k2] = v2;
      }
      return { ok: true, draft: d };
    }
    case 'service.remove': {
      var sl = d.services.length;
      d.services = d.services.filter(function (s: any) { return s.serviceId !== o.serviceId; });
      if (d.services.length === sl) return fail('That service no longer exists.');
      return { ok: true, draft: d };
    }
    case 'store.set': {
      var f = o.field;
      var v = typeof o.value === 'string' ? o.value : '';
      if (f === 'storeName') {
        if (v.length > 120) return fail('Store names can be at most 120 characters.');
        var old = d.storeName;
        d.storeName = v;
        // Keep header/footer store names in step when they still show the old name.
        d.pages.forEach(function (p: any) {
          if (p.header && p.header.props && p.header.props.logoText === old) p.header.props.logoText = v;
          if (p.footer && p.footer.props && p.footer.props.storeName === old) p.footer.props.storeName = v;
        });
      } else if (f === 'faviconUrl' || f === 'contactEmail') {
        if (v.trim() === '') delete d[f];
        else d[f] = v.trim();
      } else {
        return fail('That setting cannot be changed.');
      }
      return { ok: true, draft: d };
    }
    case 'legal.set':
      if (['privacy', 'terms', 'returns'].indexOf(o.kind) < 0) return fail('Unknown policy page.');
      d.legal[o.kind] = !!o.on;
      return { ok: true, draft: d };
    case 'policies.set': {
      if (!d.policies || typeof d.policies !== 'object') {
        d.policies = {
          storeId: d.storeId,
          returnPolicy: { acceptsReturns: true, returnWindowDays: 14, buyerPaysReturnShipping: true, restockingFeePercentage: 0, conditionRequirements: 'Items must be unworn and in original packaging.' },
          shippingPolicy: { handlingDaysMax: 2, shipsDomestically: true, shipsInternationally: false, defaultCarrier: 'USPS', domesticFlatRateCents: 500, excludedCountries: [] },
          privacyPolicy: { zeroTrackingPromise: true, dataRetentionDays: 30, localDataOnly: true, noThirdPartyAnalytics: true },
          disputeResolution: { arbitrationPeriodDays: 7, acceptedDeliveryProofTypes: ['CARRIER_API_WEBHOOK', 'BUYER_CONFIRMATION'], merchantTimeoutDays: 14 },
        };
      }
      var pp = String(o.path || '');
      if (!/^(returnPolicy|shippingPolicy|privacyPolicy|disputeResolution)\.[A-Za-z]+$|^customTerms$/.test(pp)) return fail('That policy field cannot be changed.');
      if (pp === 'privacyPolicy.zeroTrackingPromise' || pp === 'privacyPolicy.noThirdPartyAnalytics') return fail('That promise is always on.');
      if (!setPath(d.policies, pp, o.value === '' && pp === 'customTerms' ? undefined : o.value)) return fail('That policy field cannot be changed.');
      d.policies.storeId = d.storeId;
      d.policies.updatedAt = new Date(typeof o.now === 'number' ? o.now : 0).toISOString();
      return { ok: true, draft: d };
    }
    case 'payments.set': {
      var pt = o.patch || {};
      var pk = Object.keys(pt);
      for (i = 0; i < pk.length; i++) {
        var k3 = pk[i] as string;
        var v3 = pt[k3];
        if (['fiat', 'crypto', 'merchantAddress', 'chainId', 'escrowAddress'].indexOf(k3) < 0) return fail('That payment setting cannot be changed.');
        if (k3 === 'fiat' || k3 === 'crypto') { d.payments[k3] = !!v3; continue; }
        if (v3 === '' || v3 === null || v3 === undefined) { delete d.payments[k3]; continue; }
        if (k3 === 'chainId') {
          if (!(typeof v3 === 'number' && Math.floor(v3) === v3 && v3 > 0)) return fail('The network id must be a positive whole number.');
          d.payments.chainId = v3;
          continue;
        }
        if (typeof v3 !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(v3)) return fail('Wallet addresses start with 0x followed by 40 letters and numbers.');
        d.payments[k3] = v3;
      }
      return { ok: true, draft: d };
    }
    default:
      return fail('Unknown change.');
  }
}

/* ------------------------------------------------------------------------ */
/* Form fields                                                              */
/* ------------------------------------------------------------------------ */

/** Which control renders a BlockFormSchema field. */
export function fieldControl(field: FormField): FieldControl {
  var max = typeof field.max === 'number' && field.max > 0 ? field.max : undefined;
  switch (field.kind) {
    case 'textarea': return { control: 'textarea', inputType: 'text', maxLength: max };
    case 'richtext': return { control: 'richtext', inputType: 'text', maxLength: max };
    case 'number': return { control: 'input', inputType: 'number', inputMode: 'decimal' };
    case 'money_cents': return { control: 'money', inputType: 'text', inputMode: 'decimal' };
    case 'boolean': return { control: 'checkbox', inputType: 'checkbox' };
    case 'select': return Array.isArray(field.options) && field.options.length > 0
      ? { control: 'select', inputType: 'select' }
      : { control: 'input', inputType: 'text', maxLength: max };
    case 'url': return { control: 'input', inputType: 'url', inputMode: 'url', maxLength: max || 2048 };
    case 'image': return { control: 'image', inputType: 'url' };
    case 'list': return { control: 'list', inputType: 'list' };
    case 'color': return { control: 'color', inputType: 'color' };
    default: return { control: 'input', inputType: 'text', maxLength: max };
  }
}

/**
 * Turns what the control holds into the value stored in the draft, or a plain
 * error. `raw` is a string for text-like controls and a boolean for checkboxes.
 */
export function coerceFieldValue(field: FormField, raw: unknown): { ok: true; value: unknown } | { ok: false; error: string } {
  var label = field.label || 'This field';
  var s = typeof raw === 'string' ? raw : raw == null ? '' : String(raw);
  var max = typeof field.max === 'number' && field.max > 0 ? field.max : 0;
  switch (field.kind) {
    case 'boolean':
      return { ok: true, value: raw === true || raw === 'true' || raw === 'on' };
    case 'number': {
      if (s.trim() === '') return field.required ? { ok: false, error: label + ' is required.' } : { ok: true, value: undefined };
      var n = Number(s);
      if (!isFinite(n)) return { ok: false, error: label + ' must be a number.' };
      if (max && n > max) return { ok: false, error: label + ' can be at most ' + max + '.' };
      return { ok: true, value: n };
    }
    case 'money_cents': {
      if (s.trim() === '') return field.required ? { ok: false, error: label + ' is required.' } : { ok: true, value: undefined };
      var t = s.trim().replace(/^\$\s*/, '').replace(/,/g, '');
      var m = /^(\d{1,9})(?:\.(\d{0,2}))?$/.exec(t) || /^()\.(\d{1,2})$/.exec(t);
      if (!m) return { ok: false, error: 'Enter an amount like 12.50.' };
      var frac = (m[2] || '');
      while (frac.length < 2) frac += '0';
      return { ok: true, value: parseInt(m[1] || '0', 10) * 100 + parseInt(frac, 10) };
    }
    case 'select': {
      if (Array.isArray(field.options) && field.options.length > 0 && field.options.indexOf(s) < 0) {
        if (s === '' && !field.required) return { ok: true, value: undefined };
        return { ok: false, error: 'Pick one of the options.' };
      }
      return { ok: true, value: s };
    }
    case 'url':
    case 'image': {
      var u = s.trim();
      if (u === '') return field.required ? { ok: false, error: label + ' is required.' } : { ok: true, value: undefined };
      if (field.kind === 'image') {
        if (!/^https:\/\/[^\s/?#]+\.[^\s/?#]+/i.test(u)) return { ok: false, error: 'Choose an image from your media library.' };
        return { ok: true, value: u };
      }
      if (/\s/.test(u) || !(/^(https?:\/\/[^/?#]+|mailto:\S+|tel:[+0-9() -]+)/i.test(u) || /^\/(?!\/)/.test(u) || u === '/' || /^#[A-Za-z0-9_-]*$/.test(u))) {
        return { ok: false, error: 'Use a full web address (https://...), a page path like /about, or #section.' };
      }
      return { ok: true, value: u };
    }
    case 'color': {
      if (s.trim() === '' && !field.required) return { ok: true, value: undefined };
      if (!/^#[0-9a-fA-F]{6}$|^#[0-9a-fA-F]{3}$/.test(s.trim())) return { ok: false, error: 'Use a colour like #1a2b3c.' };
      return { ok: true, value: s.trim().toLowerCase() };
    }
    default: {
      if (field.required && s.trim() === '') return { ok: false, error: label + ' is required.' };
      if (max && s.length > max) return { ok: false, error: label + ' can be at most ' + max + ' characters.' };
      return { ok: true, value: s };
    }
  }
}

/** Value a new list item gets for one field. */
export function defaultValueForField(field: FormField): unknown {
  switch (field.kind) {
    case 'boolean': return false;
    case 'number': return 0;
    case 'money_cents': return 0;
    case 'select': return Array.isArray(field.options) && field.options.length > 0 ? field.options[0] : '';
    case 'list': return [];
    case 'color': return '#000000';
    case 'url':
    case 'image': return field.required ? '' : undefined;
    default: return '';
  }
}

/** A new list item built from `itemFields` (or '' for a list of plain strings). */
export function newListItem(itemFields: FormField[] | undefined, makeId?: string): unknown {
  if (!Array.isArray(itemFields) || itemFields.length === 0) return '';
  var only = itemFields[0] as FormField;
  if (itemFields.length === 1 && (only.path === '' || only.path == null)) {
    // A list of primitives: the item IS the value.
    if (only.kind === 'boolean') return false;
    if (only.kind === 'number' || only.kind === 'money_cents') return 0;
    if (only.kind === 'select') return Array.isArray(only.options) && only.options.length ? only.options[0] : '';
    return '';
  }
  var item: any = {};
  for (var i = 0; i < itemFields.length; i++) {
    var f = itemFields[i] as FormField;
    var p = String(f.path || '');
    if (!p || p === '__proto__' || p === 'constructor' || p === 'prototype') continue;
    var v: unknown;
    switch (f.kind) {
      case 'boolean': v = false; break;
      // Optional numbers are left out so the server's schema default applies
      // (a 0 would fail fields like a heading level of 2 or 3).
      case 'number':
      case 'money_cents': v = f.required ? 0 : undefined; break;
      case 'select': v = Array.isArray(f.options) && f.options.length ? f.options[0] : ''; break;
      case 'list': v = []; break;
      case 'color': v = '#000000'; break;
      case 'url':
      case 'image': v = f.required ? '' : undefined; break;
      default: v = '';
    }
    if (p === 'id' && makeId) v = makeId;
    if (v === undefined) continue;
    // Nested object fields arrive flattened ("cta.label"): rebuild the nesting.
    var segs = p.split('.');
    var cur = item;
    var bad = false;
    for (var s = 0; s < segs.length - 1; s++) {
      var k = segs[s] as string;
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') { bad = true; break; }
      if (!cur[k] || typeof cur[k] !== 'object') cur[k] = {};
      cur = cur[k];
    }
    var leaf = segs[segs.length - 1] as string;
    if (!bad && leaf !== '__proto__' && leaf !== 'constructor' && leaf !== 'prototype') cur[leaf] = v;
  }
  return item;
}

/** Moves one list element; returns a new array or null when out of range. */
export function moveListItem(list: unknown, from: number, to: number): unknown[] | null {
  if (!Array.isArray(list)) return null;
  if (!(from >= 0 && from < list.length && to >= 0 && to < list.length) || from === to) return null;
  var out = list.slice();
  var it = out.splice(from, 1)[0];
  out.splice(to, 0, it);
  return out;
}

/**
 * The alt-text field paired with an image field, if the schema has one:
 * imageUrl -> imageAlt, mediaUrl -> altText, logoImageUrl -> logoText is NOT
 * an alt (no match). Only siblings at the same object level are considered.
 */
export function altFieldFor(fields: FormField[], imagePath: string): string | null {
  var dot = imagePath.lastIndexOf('.');
  var prefix = dot >= 0 ? imagePath.slice(0, dot + 1) : '';
  var leaf = imagePath.slice(prefix.length);
  var stem = leaf.replace(/(Url|URL|Src)$/, '');
  var best: string | null = null;
  for (var i = 0; i < fields.length; i++) {
    var p = String((fields[i] as FormField).path || '');
    if (p.slice(0, prefix.length) !== prefix) continue;
    var l = p.slice(prefix.length);
    if (l.indexOf('.') >= 0) continue;
    if (l === stem + 'Alt' || l === stem + 'AltText') return p;
    if (!best && /^(alt|altText|imageAlt|mediaAlt)$/.test(l)) best = p;
  }
  return best;
}

/* ------------------------------------------------------------------------ */
/* Rich text (allowlisted HTML, built without innerHTML)                    */
/* ------------------------------------------------------------------------ */

/**
 * Parses stored rich text into an allowlisted node tree. Mirrors the
 * storefront sanitizer: tags outside the allowlist are unwrapped (their text
 * kept), script-like elements are dropped with their content, and the only
 * attribute kept is a safe href on <a>. b -> strong, i -> em, div -> p.
 */
export function parseRichHtml(html: unknown): RichNode[] {
  var ALLOWED = ['p', 'br', 'strong', 'em', 'u', 'ul', 'ol', 'li', 'a', 'h3', 'h4', 'blockquote'];
  function decode(s: string): string {
    return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ')
      .replace(/&#(\d+);/g, function (_m: string, dd: string) { var c = Number(dd); return c > 0 && c <= 0x10ffff ? String.fromCodePoint(c) : ''; })
      .replace(/&amp;/g, '&');
  }
  function safeHref(raw: string): string | null {
    var v = raw.trim();
    if (/^(https?:|mailto:)/i.test(v) || /^\/(?!\/)/.test(v) || v.charAt(0) === '#') return v;
    return null;
  }
  var src = String(html == null ? '' : html).replace(/<!-{2}[\s\S]*?(-{2}>|$)/g, '') /* comment open written as -{2}: the shipped source must never contain an HTML comment opener */
    .replace(/<(script|style|iframe|object|embed|template|noscript|textarea|title|svg|math)\b[\s\S]*?(<\/\1\s*>|$)/gi, '');
  var root: RichNode = { t: 'el', tag: '#root', c: [] };
  var stack: RichNode[] = [root];
  var re = /<\/?([a-zA-Z][a-zA-Z0-9]*)\b([^>]*)>|([^<]+)|(<)/g;
  var m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    var top = stack[stack.length - 1] as RichNode;
    if (m[3] !== undefined || m[4] !== undefined) {
      var text = m[3] !== undefined ? decode(m[3]) : '<';
      var kids = top.c as RichNode[];
      var last = kids[kids.length - 1];
      if (last && last.t === 'text') last.v = (last.v || '') + text;
      else kids.push({ t: 'text', v: text });
      continue;
    }
    var tag = (m[1] as string).toLowerCase();
    if (tag === 'b') tag = 'strong';
    if (tag === 'i') tag = 'em';
    if (tag === 'div') tag = 'p';
    if (ALLOWED.indexOf(tag) < 0) continue;
    var closing = m[0].charAt(1) === '/';
    if (closing) {
      for (var k = stack.length - 1; k > 0; k--) {
        if ((stack[k] as RichNode).tag === tag) { stack.length = k; break; }
      }
      continue;
    }
    if (tag === 'br') { (top.c as RichNode[]).push({ t: 'el', tag: 'br', c: [] }); continue; }
    var node: RichNode = { t: 'el', tag: tag, c: [] };
    if (tag === 'a') {
      var hm = /\bhref\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(m[2] || '');
      var href = hm ? safeHref(decode(hm[2] || hm[3] || hm[4] || '')) : null;
      if (href) node.href = href;
    }
    (top.c as RichNode[]).push(node);
    stack.push(node);
  }
  return root.c as RichNode[];
}

/** Serialises a rich node tree to allowlisted HTML with everything escaped. */
export function serializeRich(nodes: RichNode[]): string {
  var ALLOWED = ['p', 'br', 'strong', 'em', 'u', 'ul', 'ol', 'li', 'a', 'h3', 'h4', 'blockquote'];
  function esc(s: string): string {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function safeHref(raw: string): string | null {
    var v = raw.trim();
    if (/^(https?:|mailto:)/i.test(v) || /^\/(?!\/)/.test(v) || v.charAt(0) === '#') return v;
    return null;
  }
  function walk(list: RichNode[] | undefined, depth: number): string {
    if (!Array.isArray(list) || depth > 40) return '';
    var out = '';
    for (var i = 0; i < list.length; i++) {
      var n = list[i] as RichNode;
      if (!n || typeof n !== 'object') continue;
      if (n.t === 'text') { out += esc(String(n.v == null ? '' : n.v).replace(/ /g, ' ')); continue; }
      var tag = String(n.tag || '').toLowerCase();
      if (tag === 'b') tag = 'strong';
      if (tag === 'i') tag = 'em';
      if (tag === 'div') tag = 'p';
      var inner = walk(n.c, depth + 1);
      if (ALLOWED.indexOf(tag) < 0) { out += inner; continue; }
      if (tag === 'br') { out += '<br>'; continue; }
      if (tag === 'a') {
        var href = typeof n.href === 'string' ? safeHref(n.href) : null;
        out += href ? '<a href="' + esc(href) + '">' + inner + '</a>' : inner;
        continue;
      }
      if ((tag === 'p' || tag === 'li') && inner.replace(/<br>/g, '').trim() === '' && tag === 'p') continue;
      out += '<' + tag + '>' + inner + '</' + tag + '>';
    }
    return out;
  }
  return walk(nodes, 0);
}

/**
 * Reads a DOM subtree (a contenteditable) into rich nodes. Takes anything
 * node-shaped so it is testable without a DOM.
 */
export function richNodesFromDom(node: any): RichNode[] {
  function walk(n: any, depth: number): RichNode[] {
    var out: RichNode[] = [];
    if (!n || depth > 40) return out;
    var kids = n.childNodes || [];
    for (var i = 0; i < kids.length; i++) {
      var k = kids[i];
      if (k.nodeType === 3) { out.push({ t: 'text', v: String(k.nodeValue == null ? '' : k.nodeValue) }); continue; }
      if (k.nodeType !== 1) continue;
      var tag = String(k.nodeName || '').toLowerCase();
      var el: RichNode = { t: 'el', tag: tag, c: walk(k, depth + 1) };
      if (tag === 'a' && typeof k.getAttribute === 'function') {
        var h = k.getAttribute('href');
        if (typeof h === 'string') el.href = h;
      }
      if (tag === 'span' || tag === 'font') { out = out.concat(el.c as RichNode[]); continue; }
      out.push(el);
    }
    return out;
  }
  return walk(node, 0);
}

/* ------------------------------------------------------------------------ */
/* Lint                                                                     */
/* ------------------------------------------------------------------------ */

export function groupIssues(issues: unknown): { errors: LintIssue[]; warnings: LintIssue[] } {
  var errors: LintIssue[] = [];
  var warnings: LintIssue[] = [];
  if (Array.isArray(issues)) {
    for (var i = 0; i < issues.length; i++) {
      var it = issues[i];
      if (!it || typeof it !== 'object' || typeof it.message !== 'string') continue;
      if (it.severity === 'error') errors.push(it);
      else warnings.push(it);
    }
  }
  return { errors: errors, warnings: warnings };
}

/** Where a "Fix" link for a lint issue should take the merchant. */
export function lintTarget(issue: LintIssue, draft: Draft): NavTarget {
  var pages = draft && Array.isArray(draft.pages) ? draft.pages : [];
  var hasPage = function (slug: string): boolean { return pages.some(function (p: any) { return p.slug === slug; }); };
  if (issue.pageSlug && hasPage(issue.pageSlug)) {
    if (issue.blockId) return { kind: 'block', pageSlug: issue.pageSlug, blockId: issue.blockId };
    return { kind: 'page', pageSlug: issue.pageSlug };
  }
  if (issue.blockId) {
    for (var i = 0; i < pages.length; i++) {
      var p = pages[i];
      var all = [p.header, p.footer].concat(p.blocks || []);
      for (var j = 0; j < all.length; j++) if (all[j] && all[j].id === issue.blockId) return { kind: 'block', pageSlug: p.slug, blockId: issue.blockId };
    }
  }
  var msg = String(issue.message || '');
  var low = msg.toLowerCase();
  var products = draft && Array.isArray(draft.products) ? draft.products : [];
  var bestP: any = null;
  for (var a = 0; a < products.length; a++) {
    var t = products[a].title;
    if (typeof t === 'string' && t && msg.indexOf("'" + t + "'") >= 0 && (!bestP || t.length > bestP.title.length)) bestP = products[a];
  }
  if (bestP && /product|photo|price/.test(low)) return { kind: 'product', productId: bestP.productId };
  var services = draft && Array.isArray(draft.services) ? draft.services : [];
  for (var b = 0; b < services.length; b++) {
    var st = services[b].title;
    if (typeof st === 'string' && st && msg.indexOf("'" + st + "'") >= 0) return { kind: 'service', serviceId: services[b].serviceId };
  }
  if (bestP) return { kind: 'product', productId: bestP.productId };
  if (/payment|crypto|wallet|escrow/.test(low)) return { kind: 'settings', section: 'payments' };
  if (/policy|policies|legal|privacy|terms|returns|contact email/.test(low)) return { kind: 'settings', section: 'legal' };
  if (/domain/.test(low)) return { kind: 'settings', section: 'domains' };
  if (/store is still called|business name|store name/.test(low)) return { kind: 'settings', section: 'general', field: 'storeName' };
  if (/product/.test(low)) return { kind: 'products' };
  return { kind: 'settings', section: 'general' };
}

/* ------------------------------------------------------------------------ */
/* Onboarding checklist                                                     */
/* ------------------------------------------------------------------------ */

export function computeChecklist(
  draft: Draft,
  ctx: { issues?: LintIssue[] | null; domains?: Array<{ status?: string }> | null; published?: boolean }
): ChecklistItem[] {
  var d = draft || {};
  var issues = ctx && Array.isArray(ctx.issues) ? ctx.issues : [];
  var domains = ctx && Array.isArray(ctx.domains) ? ctx.domains : [];
  var name = typeof d.storeName === 'string' ? d.storeName.trim() : '';
  var defaultName = /^(?:(?:your|my|the|test|demo|sample|example|new)\s+)?(?:store|shop|business|brand|company)(?:\s+name)?$/i.test(name) ||
    ['sovereign atelier', 'sovereign merchant atelier', 'store name', 'untitled', 'untitled store', 'your brand'].indexOf(name.toLowerCase()) >= 0;
  var nameFlagged = issues.some(function (i) { return /store is still called/i.test(i.message); });
  var home: any = null;
  var pages = Array.isArray(d.pages) ? d.pages : [];
  for (var i = 0; i < pages.length; i++) if (pages[i].slug === 'home') home = pages[i];
  var logo = !!d.faviconUrl || !!(home && home.header && home.header.props && home.header.props.logoImageUrl);
  var products = Array.isArray(d.products) ? d.products : [];
  var realProduct = products.some(function (p: any) {
    if (!p || typeof p.imageUrl !== 'string' || !p.imageUrl) return false;
    if (p.imageUrl.indexOf('https://cdn.yourwei.store/templates/') === 0) return false;
    if (!p.imageAlt || !String(p.imageAlt).trim()) return false;
    if (/^sample[_-]/i.test(String(p.productId))) return false;
    return !issues.some(function (iss) { return iss.message.indexOf("'" + p.title + "' is a sample product") >= 0; });
  });
  var pay = d.payments || {};
  var wallet = typeof pay.merchantAddress === 'string' && /^0x[0-9a-fA-F]{40}$/.test(pay.merchantAddress);
  var email = typeof d.contactEmail === 'string' && /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(d.contactEmail);
  var legal = email && !!d.policies;
  var activeDomain = domains.some(function (x) { return x && x.status === 'active'; });
  var anyDomain = domains.length > 0;
  return [
    { id: 'name', label: 'Name your store', done: !!name && !defaultName && !nameFlagged, hint: 'Use your real business name.', target: { kind: 'settings', section: 'general', field: 'storeName' } },
    { id: 'logo', label: 'Add a logo or favicon', done: logo, hint: 'Shown in browser tabs and your header.', target: { kind: 'settings', section: 'general', field: 'faviconUrl' } },
    { id: 'product', label: 'Add your first product with a real photo', done: realProduct, hint: 'A product with your own photo and a description of it.', target: products.length ? { kind: 'product', productId: products[0].productId } : { kind: 'products' } },
    { id: 'payments', label: 'Set your payout wallet', done: wallet, hint: 'The wallet address that receives your payments.', target: { kind: 'settings', section: 'payments', field: 'merchantAddress' } },
    { id: 'legal', label: 'Add contact email and policies', done: legal, hint: 'Needed for your privacy, terms and returns pages.', target: { kind: 'settings', section: 'legal', field: 'contactEmail' } },
    { id: 'domain', label: 'Connect your domain', done: activeDomain, hint: anyDomain ? 'Waiting for DNS: open Domains to check.' : 'Point your own web address at your store.', target: { kind: 'settings', section: 'domains' } },
    { id: 'publish', label: 'Publish your store', done: !!(ctx && ctx.published), hint: 'Make your changes live.', target: { kind: 'publish' } },
  ];
}

/* ------------------------------------------------------------------------ */
/* Preview bridge                                                           */
/* ------------------------------------------------------------------------ */

/**
 * Validates a postMessage payload from the preview iframe (shape defined in
 * studio/preview_bridge.ts):
 *   {source:'yourwei-preview', v:1, type:'ready',  page}
 *   {source:'yourwei-preview', v:1, type:'select', page, blockId}
 *   {source:'yourwei-preview', v:1, type:'edit',   page, blockId, path, text}
 * `page` is 'page:<slug>', 'product:<slug>' or 'legal:<kind>'. The caller must
 * already have checked event.source === iframe.contentWindow (origin is
 * 'null' for the sandboxed frame); this checks the SHAPE only and returns a
 * fresh object holding nothing but known fields.
 */
export function validateBridgeMessage(data: unknown): BridgeMessage | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  var o: any = data;
  if (o.source !== 'yourwei-preview' || o.v !== 1) return null;
  if (typeof o.page !== 'string' || !/^(page|product|legal):[a-z0-9][a-z0-9_-]{0,95}$/.test(o.page)) return null;
  var ID = /^[A-Za-z0-9_.:-]{1,128}$/;
  switch (o.type) {
    case 'ready':
      return { type: 'ready', page: o.page };
    case 'select':
      if (typeof o.blockId !== 'string' || !ID.test(o.blockId)) return null;
      return { type: 'select', page: o.page, blockId: o.blockId };
    case 'edit': {
      if (typeof o.blockId !== 'string' || !ID.test(o.blockId)) return null;
      var p = o.path;
      if (typeof p !== 'string' || p.length > 200 || !/^(props|styles)(\.[A-Za-z0-9_]+){1,8}$/.test(p)) return null;
      if (p.split('.').some(function (s: string) { return s === '__proto__' || s === 'prototype' || s === 'constructor'; })) return null;
      if (typeof o.text !== 'string' || o.text.length > 5000) return null;
      return { type: 'edit', page: o.page, blockId: o.blockId, path: p, text: o.text };
    }
    default:
      return null;
  }
}

/**
 * Finds the form field a concrete value path belongs to, following list
 * indices into `itemFields`: 'props.items.2.question' -> the 'question' item
 * field of the 'props.items' list. Returns null when the schema has no such
 * field (the path must then not be written).
 */
export function schemaFieldForPath(fields: FormField[] | undefined, path: string): FormField | null {
  if (!Array.isArray(fields) || typeof path !== 'string') return null;
  for (var i = 0; i < fields.length; i++) {
    var f = fields[i] as FormField;
    var fp = String(f.path == null ? '' : f.path);
    if (fp === path) return f;
    if (f.kind === 'list' && Array.isArray(f.itemFields) && (fp === '' || path.indexOf(fp + '.') === 0)) {
      var rest = fp === '' ? path : path.slice(fp.length + 1);
      var m = /^(\d+)(?:\.(.*))?$/.exec(rest);
      if (!m) continue;
      var sub = m[2] === undefined ? '' : m[2];
      // Self-recursion is safe in the page: the shipped source is a named function expression.
      var found = schemaFieldForPath(f.itemFields, sub);
      if (found) return found;
    }
  }
  return null;
}

/* ------------------------------------------------------------------------ */
/* Server responses                                                         */
/* ------------------------------------------------------------------------ */

/** Classifies a PUT /draft response. */
export function saveOutcome(status: number): 'saved' | 'conflict' | 'invalid' | 'auth' | 'offline' | 'error' {
  if (status >= 200 && status < 300) return 'saved';
  if (status === 409) return 'conflict';
  if (status === 400 || status === 422 || status === 413) return 'invalid';
  if (status === 401 || status === 403) return 'auth';
  if (status === 0) return 'offline';
  return 'error';
}

/** Plain-language message for a media upload error code. */
export function mediaErrorMessage(code: unknown, fallback?: string): string {
  var map: Record<string, string> = {
    too_large: 'That file is too big. Images must be 10 MB or smaller.',
    empty: 'That file is empty. Pick another image.',
    unsupported_type: 'That file type is not supported. Upload a JPEG, PNG, WebP or GIF image.',
    svg_rejected: 'SVG images are not accepted. Export it as PNG or JPEG and upload that.',
    polyglot: 'That file looks like an image but contains other data, so it was refused. Re-save it from an image editor.',
    corrupt: "That image couldn't be read. It may be damaged; re-save it and try again.",
    dimensions_too_large: 'That image is too large in pixels. Resize it and try again.',
    decompression_bomb: 'That image is too large in pixels. Resize it and try again.',
    metadata_not_strippable: "That image's hidden data (such as location) couldn't be removed, so it was refused. Re-save it and try again.",
    alt_required: 'Describe the image (alt text) before uploading.',
    quota_bytes: "Your media library is full. Delete images you don't use and try again.",
    quota_count: "Your media library is full. Delete images you don't use and try again.",
    rate_limited: 'Too many uploads at once. Wait a minute and try again.',
    not_found: 'That image no longer exists.',
    unauthorized: 'Your session ended. Sign in again.',
    forbidden: "You don't have permission to change this store's media.",
    bad_request: 'The upload was not understood. Try again.',
  };
  if (typeof code === 'string' && Object.prototype.hasOwnProperty.call(map, code)) return map[code] as string;
  return fallback && typeof fallback === 'string' ? fallback : 'The upload failed. Try again.';
}

/** Plain-language message for a sign-in error code from /auth/*. */
export function authErrorMessage(code: unknown, message?: unknown): string {
  var map: Record<string, string> = {
    chain_not_allowed: 'Your wallet is on a network this studio does not accept. Switch networks in your wallet, then try again.',
    rate_limited: 'Too many sign-in attempts. Wait a minute and try again.',
    bad_request: 'The sign-in request was not understood. Try again.',
    invalid_signature: "The signature didn't match your wallet address. Try again.",
    expired: 'The sign-in request expired. Try again.',
    nonce_used: 'That sign-in request was already used. Try again.',
    forbidden_origin: 'Sign-in must happen on the studio page itself.',
  };
  if (typeof code === 'string' && Object.prototype.hasOwnProperty.call(map, code)) return map[code] as string;
  if (typeof message === 'string' && message && message.length < 200) return 'Sign-in failed: ' + message;
  return 'Sign-in failed. Try again.';
}

/** EIP-1193 error -> what to tell the merchant. */
export function walletErrorKind(err: any): 'rejected' | 'pending' | 'unsupported' | 'failed' {
  var code = err && typeof err === 'object' ? err.code : undefined;
  if (code === 4001 || code === 'ACTION_REJECTED') return 'rejected';
  if (code === -32002) return 'pending';
  if (code === 4200 || code === -32601) return 'unsupported';
  var msg = err && typeof err.message === 'string' ? err.message.toLowerCase() : '';
  if (msg.indexOf('reject') >= 0 || msg.indexOf('denied') >= 0 || msg.indexOf('cancel') >= 0) return 'rejected';
  return 'failed';
}

/** personal_sign wants the message as 0x-hex UTF-8. */
export function utf8ToHex(s: string): string {
  var out = '0x';
  var str = String(s);
  for (var i = 0; i < str.length; i++) {
    var c = str.codePointAt(i) as number;
    if (c > 0xffff) i++;
    var bytes: number[];
    if (c < 0x80) bytes = [c];
    else if (c < 0x800) bytes = [0xc0 | (c >> 6), 0x80 | (c & 63)];
    else if (c < 0x10000) bytes = [0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63)];
    else bytes = [0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63)];
    for (var j = 0; j < bytes.length; j++) out += ((bytes[j] as number) < 16 ? '0' : '') + (bytes[j] as number).toString(16);
  }
  return out;
}

/** "https://<domain>" for every active domain, primary first. */
export function liveUrls(domains: unknown): string[] {
  if (!Array.isArray(domains)) return [];
  var act = domains.filter(function (x: any) { return x && x.status === 'active' && typeof x.domain === 'string' && /^[a-z0-9.-]{1,253}$/.test(x.domain); });
  act.sort(function (a: any, b: any) { return (b.primary ? 1 : 0) - (a.primary ? 1 : 0); });
  return act.map(function (x: any) { return 'https://' + x.domain + '/'; });
}

/** Search the add-section catalog by name, type or description. */
export function filterCatalog<T extends { type: string; name: string; description: string }>(list: T[], query: unknown): T[] {
  var q = String(query == null ? '' : query).trim().toLowerCase();
  if (!q) return list.slice();
  var words = q.split(/\s+/);
  return list.filter(function (b) {
    var hay = (b.name + ' ' + b.type.replace(/_/g, ' ') + ' ' + b.description).toLowerCase();
    return words.every(function (w) { return hay.indexOf(w) >= 0; });
  });
}

/** What a role may do (section 9: viewer = read, editor = edit/publish, owner = members, domains, payments). */
export function roleCan(role: unknown, action: 'read' | 'edit' | 'publish' | 'payments' | 'members' | 'domains'): boolean {
  var rank = role === 'owner' ? 3 : role === 'editor' ? 2 : role === 'viewer' ? 1 : 0;
  if (action === 'read') return rank >= 1;
  if (action === 'edit' || action === 'publish') return rank >= 2;
  return rank >= 3;
}

/** A short human label for a block in lists: "Hero Banner: Handmade mugs". */
export function blockLabel(block: any, typeName?: string): string {
  var name = typeName || (block && typeof block.type === 'string' ? block.type.charAt(0) + block.type.slice(1).toLowerCase().replace(/_/g, ' ') : 'Section');
  var p = block && block.props && typeof block.props === 'object' ? block.props : {};
  var keys = ['heading', 'headline', 'title', 'logoText', 'storeName'];
  for (var i = 0; i < keys.length; i++) {
    var v = p[keys[i] as string];
    if (typeof v === 'string' && v.trim()) {
      var t = v.replace(/\s+/g, ' ').trim();
      return name + ': ' + (t.length > 40 ? t.slice(0, 39) + '…' : t);
    }
  }
  return name;
}

/** Index a dragged item lands at when dropped on `target` (above or below its middle). */
export function dropIndex(from: number, target: number, below: boolean): number {
  var to = below ? target + 1 : target;
  if (from < to) to -= 1;
  return to;
}

/** The pure helpers shipped to the page as `lib.<name>`. */
export const UI_LIB = {
  historyCreate,
  historyRecord,
  historyUndo,
  historyRedo,
  dollarsToCents,
  centsToDollars,
  formatPrice,
  isAddress,
  isEmail,
  isHttpsUrl,
  isSafeLink,
  slugify,
  storeIdFromName,
  isValidStoreId,
  formatBytes,
  shortAddress,
  getPath,
  applyDraftOp,
  fieldControl,
  coerceFieldValue,
  defaultValueForField,
  newListItem,
  moveListItem,
  altFieldFor,
  parseRichHtml,
  serializeRich,
  richNodesFromDom,
  groupIssues,
  lintTarget,
  computeChecklist,
  validateBridgeMessage,
  schemaFieldForPath,
  saveOutcome,
  mediaErrorMessage,
  authErrorMessage,
  walletErrorKind,
  utf8ToHex,
  liveUrls,
  filterCatalog,
  roleCan,
  blockLabel,
  dropIndex,
};
export type UiLib = typeof UI_LIB;

/** `var lib={...}` source for the pure helpers, exactly as shipped to the page. */
export function buildUiLibSource(): string {
  return 'var lib={};\n' + (Object.keys(UI_LIB) as Array<keyof UiLib>)
    .map((k) => 'lib.' + k + '=(' + UI_LIB[k].toString() + ');')
    .join('\n');
}
