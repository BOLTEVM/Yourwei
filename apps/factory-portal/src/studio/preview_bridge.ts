/**
 * Inline-edit bridge for the studio preview iframe.
 *
 * CONTRACT FOR THE STUDIO UI (consume these; the UI injects nothing):
 *
 * The preview is served by GET /preview/:storeId?target=...&t=... and must be
 * framed as
 *   <iframe sandbox="allow-scripts" src="{url from POST /api/stores/:id/preview-token}">
 * with NO allow-same-origin, so the page runs in an opaque origin and cannot
 * read the studio's cookies or DOM. Its messages therefore arrive with
 * `event.origin === 'null'`: the UI must check `event.source ===
 * iframe.contentWindow` and `event.data.source === 'yourwei-preview'`, and
 * treat every field as untrusted input (validate `path` against the block's
 * BlockFormSchema before applying, and re-validate the draft on save; the
 * server does too).
 *
 * Editable text nodes carry
 *   data-yw-edit="1" data-yw-block="<blockId>" data-yw-path="<field path>"
 * where the path is relative to the block, exactly as in BlockFormSchema
 * (`props.heading`, `props.primaryCta.label`, `props.items.2.question`).
 * Only plain text/textarea fields of the draft's own pages are marked; product
 * and legal previews are generated pages and have no editable nodes.
 *
 * Messages posted to window.parent (targetOrigin = the studio origin):
 *
 *   { source: 'yourwei-preview', v: 1, type: 'ready',  page: string }
 *       once on load; `page` is the preview target ('page:home',
 *       'product:<slug>', 'legal:<kind>').
 *   { source: 'yourwei-preview', v: 1, type: 'select', page: string, blockId: string }
 *       a click anywhere inside a block (not on an editable node).
 *   { source: 'yourwei-preview', v: 1, type: 'edit',   page: string, blockId: string, path: string, text: string }
 *       an editable node was changed and committed (blur or Enter). `text` is
 *       the node's plain textContent (never HTML), at most 5000 characters.
 *
 * Interaction: clicking an editable node makes it contenteditable
 * (plaintext-only where supported) and focuses it; link navigation inside the
 * preview is suppressed while editing. Enter commits (Shift+Enter on textarea
 * fields inserts a newline), Escape reverts. The preview's CSP has
 * connect-src 'none', so the page itself can never talk to the API.
 */
import { escapeHtml, type PageLayoutTree } from '@yourwei/site-builder';
import type { BlockFormSchema, FormField } from './form_schema.js';

export const PREVIEW_MESSAGE_SOURCE = 'yourwei-preview';
export const PREVIEW_MESSAGE_VERSION = 1;
export const MAX_EDIT_TEXT = 5000;

export type PreviewMessage =
  | { source: typeof PREVIEW_MESSAGE_SOURCE; v: 1; type: 'ready'; page: string }
  | { source: typeof PREVIEW_MESSAGE_SOURCE; v: 1; type: 'select'; page: string; blockId: string }
  | { source: typeof PREVIEW_MESSAGE_SOURCE; v: 1; type: 'edit'; page: string; blockId: string; path: string; text: string };

const LS = String.fromCharCode(0x2028);
const LINE_SEP_RE = new RegExp(`[${LS}${String.fromCharCode(0x2029)}]`, 'g');

/** JSON for embedding inside a <script>: escapes `<`, `>`, `&` and line separators. */
function scriptJson(v: unknown): string {
  return JSON.stringify(v)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(LINE_SEP_RE, (c) => (c === LS ? '\\u2028' : '\\u2029'));
}

/**
 * The bridge as an inline script body (no <script> tag). `studioOrigin` is the
 * only origin messages are delivered to; `page` labels them.
 */
export function buildPreviewBridgeScript(opts: { studioOrigin: string; page: string }): string {
  const cfg = scriptJson({ origin: opts.studioOrigin, page: opts.page, max: MAX_EDIT_TEXT, src: PREVIEW_MESSAGE_SOURCE, v: PREVIEW_MESSAGE_VERSION });
  return `(function(){
  'use strict';
  var C = ${cfg};
  function post(m){ m.source = C.src; m.v = C.v; m.page = C.page; try { window.parent.postMessage(m, C.origin); } catch (e) {} }
  var editing = null, original = '';
  function blockOf(el){ var b = el && el.closest ? el.closest('[id^="yw-block-"]') : null; return b ? b.id.slice(9) : null; }
  function finish(commit){
    var el = editing; if (!el) return;
    editing = null;
    el.removeAttribute('contenteditable');
    var text = (el.textContent || '').slice(0, C.max);
    if (!commit) { el.textContent = original; return; }
    if (text !== original) post({ type: 'edit', blockId: el.getAttribute('data-yw-block') || '', path: el.getAttribute('data-yw-path') || '', text: text });
  }
  function start(el){
    if (editing === el) return;
    finish(true);
    editing = el; original = el.textContent || '';
    try { el.setAttribute('contenteditable', 'plaintext-only'); if (el.contentEditable !== 'plaintext-only') el.setAttribute('contenteditable', 'true'); }
    catch (e) { el.setAttribute('contenteditable', 'true'); }
    el.focus();
  }
  document.addEventListener('click', function(ev){
    var t = ev.target;
    var el = t && t.closest ? t.closest('[data-yw-edit="1"]') : null;
    if (el) { ev.preventDefault(); ev.stopPropagation(); start(el); return; }
    if (t && t.closest && t.closest('a,button,form')) ev.preventDefault();
    var id = blockOf(t); if (id) post({ type: 'select', blockId: id });
  }, true);
  document.addEventListener('submit', function(ev){ ev.preventDefault(); }, true);
  document.addEventListener('keydown', function(ev){
    if (!editing) return;
    if (ev.key === 'Escape') { ev.preventDefault(); finish(false); }
    else if (ev.key === 'Enter' && !(ev.shiftKey && editing.getAttribute('data-yw-multiline') === '1')) { ev.preventDefault(); finish(true); }
  }, true);
  document.addEventListener('focusout', function(ev){ if (editing && ev.target === editing) finish(true); }, true);
  document.addEventListener('paste', function(ev){
    if (!editing) return;
    ev.preventDefault();
    var txt = (ev.clipboardData && ev.clipboardData.getData('text/plain')) || '';
    document.execCommand('insertText', false, txt);
  }, true);
  post({ type: 'ready' });
})();`;
}

/** Preview CSS for the hover/edit affordance (served inline, style-src allows it). */
export const PREVIEW_EDIT_STYLE = `[data-yw-edit="1"]{cursor:text;outline:1px dashed transparent;outline-offset:2px}
[data-yw-edit="1"]:hover{outline-color:rgba(99,102,241,.6)}
[data-yw-edit="1"][contenteditable]{outline:2px solid rgb(99,102,241);background:rgba(99,102,241,.06)}`;

interface Candidate {
  path: string;
  value: string;
  multiline: boolean;
}

function getAt(obj: unknown, path: string): unknown {
  if (path === '') return obj;
  let cur: unknown = obj;
  for (const k of path.split('.')) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[k];
  }
  return cur;
}

const TEXT_KINDS = new Set<FormField['kind']>(['text', 'textarea']);

function collectCandidates(block: unknown, fields: readonly FormField[], prefix: string, out: Candidate[]): void {
  for (const f of fields) {
    const full = prefix ? (f.path ? `${prefix}.${f.path}` : prefix) : f.path;
    if (TEXT_KINDS.has(f.kind)) {
      const v = getAt(block, full);
      if (typeof v === 'string' && v.trim().length > 0) out.push({ path: full, value: v, multiline: f.kind === 'textarea' });
    } else if (f.kind === 'list' && f.itemFields) {
      const arr = getAt(block, full);
      if (!Array.isArray(arr)) continue;
      arr.forEach((_item, i) => collectCandidates(block, f.itemFields!, `${full}.${i}`, out));
    }
  }
}

function regexEscape(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const SKIP_TAGS = new Set(['script', 'style', 'title', 'option', 'textarea', 'select', 'noscript', 'template']);

/**
 * Marks the elements of one compiled page whose whole text is exactly one of a
 * block's plain-text fields. Matching is by the HTML-escaped value inside that
 * block's own `id="yw-block-<id>"` region, so a value rendered verbatim (the
 * common case) becomes editable, and one the renderer transforms (formatted
 * prices, truncation) simply stays read-only. Equal strings are assigned in
 * document order.
 */
export function annotateEditableText(html: string, page: PageLayoutTree, schemas: readonly BlockFormSchema[]): string {
  const byType = new Map(schemas.map((s) => [s.type, s]));
  const blocks = [page.header, ...page.blocks, page.footer];
  let out = html;
  for (const block of blocks) {
    const schema = byType.get(block.type);
    if (!schema) continue;
    const marker = `id="yw-block-${escapeHtml(block.id)}"`;
    const start = out.indexOf(marker);
    if (start === -1) continue;
    const nextRel = out.slice(start + marker.length).search(/id="yw-block-/);
    const end = nextRel === -1 ? out.length : start + marker.length + nextRel;
    let region = out.slice(start, end);

    const candidates: Candidate[] = [];
    collectCandidates(block, schema.fields, '', candidates);
    for (const c of candidates) {
      const escaped = regexEscape(escapeHtml(c.value));
      const re = new RegExp(`<([a-zA-Z][a-zA-Z0-9]*)(\\s[^<>]*)?>(\\s*${escaped}\\s*)</\\1>`, 'g');
      let done = false;
      region = region.replace(re, (whole, tag: string, attrs: string | undefined, inner: string) => {
        if (done || SKIP_TAGS.has(tag.toLowerCase()) || (attrs ?? '').includes('data-yw-edit')) return whole;
        done = true;
        const extra = ` data-yw-edit="1" data-yw-block="${escapeHtml(block.id)}" data-yw-path="${escapeHtml(c.path)}"${c.multiline ? ' data-yw-multiline="1"' : ''}`;
        return `<${tag}${attrs ?? ''}${extra}>${inner}</${tag}>`;
      });
    }
    out = out.slice(0, start) + region + out.slice(end);
  }
  return out;
}

/** Inserts the edit style and the nonce'd bridge script into a compiled page. */
export function injectPreviewBridge(html: string, opts: { nonce: string; studioOrigin: string; page: string }): string {
  const style = `<style>${PREVIEW_EDIT_STYLE}</style>`;
  const script = `<script nonce="${escapeHtml(opts.nonce)}">\n${buildPreviewBridgeScript(opts)}\n</script>`;
  let res = html.includes('</head>') ? html.replace('</head>', `${style}\n</head>`) : style + html;
  const idx = res.lastIndexOf('</body>');
  res = idx === -1 ? res + script : res.slice(0, idx) + script + '\n' + res.slice(idx);
  return res;
}
