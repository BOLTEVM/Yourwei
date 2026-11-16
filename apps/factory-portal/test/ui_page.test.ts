import { describe, expect, it } from 'bun:test';
import { STUDIO_INSTALLERS, buildStudioScript, renderStudioPage } from '../src/studio/ui.js';
import { buildUiLibSource } from '../src/studio/ui/logic.js';

const NONCE = 'dGVzdE5vbmNlMTIzNDU2Nzg=';
const page = renderStudioPage(NONCE);
const script = buildStudioScript();

describe('renderStudioPage', () => {
  it('rejects a nonce that could break the attribute', () => {
    expect(() => renderStudioPage('a"b')).toThrow();
    expect(() => renderStudioPage('<x>')).toThrow();
  });

  it('puts the nonce on every script and style, and has exactly one of each', () => {
    const scripts = page.match(/<script\b[^>]*>/gi) ?? [];
    const styles = page.match(/<style\b[^>]*>/gi) ?? [];
    expect(scripts).toHaveLength(1);
    expect(styles).toHaveLength(1);
    for (const tag of [...scripts, ...styles]) expect(tag).toContain(`nonce="${NONCE}"`);
    expect(page).not.toMatch(/<script[^>]*\bsrc=/i);
    expect(page).not.toMatch(/<link\b/i);
  });

  it('has no inline event handlers, inline styles or javascript: URLs in the markup', () => {
    const markup = page.replace(/<script\b[\s\S]*?<\/script>/i, '').replace(/<style\b[\s\S]*?<\/style>/i, '');
    expect(markup).not.toMatch(/\son[a-z]+\s*=/i);
    expect(markup).not.toMatch(/\sstyle\s*=/i);
    expect(page.toLowerCase()).not.toContain('javascript:');
    // The script never builds inline handlers or styles either.
    expect(script).not.toMatch(/setAttribute\(\s*['"](on[a-z]+|style)['"]/i);
    expect(script).not.toMatch(/\.innerHTML\s*=|outerHTML\s*=|insertAdjacentHTML|document\.write/);
  });

  it('loads nothing external', () => {
    expect(page).not.toMatch(/\b(src|href|action)\s*=\s*["']?(https?:)?\/\//i);
    const css = /<style\b[^>]*>([\s\S]*?)<\/style>/i.exec(page)![1]!;
    expect(css).not.toMatch(/@import|url\(|@font-face/i);
    // The only absolute URLs in the page are data the app compares against, not loads.
    const urls = page.match(/https?:\/\/[^\s"'`)<]+/g) ?? [];
    for (const u of urls) expect(u === 'https://...' || u.startsWith('https://cdn.yourwei.store/templates/')).toBe(true);
  });

  it('wires every data-action in the markup to a handler', () => {
    const used = new Set([...page.matchAll(/data-action="([a-z-]+)"/g)].map((m) => m[1]!));
    const handled = new Set([...script.matchAll(/A\.on\(\s*["']([a-z-]+)["']/g)].map((m) => m[1]!));
    expect(used.size).toBeGreaterThan(10);
    for (const a of used) expect(handled.has(a)).toBe(true);
  });

  it('has a label for every form control in the static markup', () => {
    const markup = page.replace(/<script\b[\s\S]*?<\/script>/i, '');
    const ids = [...markup.matchAll(/<(input|select|textarea)\b[^>]*\bid="([^"]+)"[^>]*>/g)].map((m) => [m[2]!, m[0]] as const);
    expect(ids.length).toBeGreaterThan(4);
    for (const [id, tag] of ids) {
      const labelled = markup.includes(`for="${id}"`) || /aria-label(ledby)?=/.test(tag);
      expect(labelled).toBe(true);
    }
  });

  it('frames the preview with allow-scripts only and has a polite live region', () => {
    expect(page).toMatch(/<iframe[^>]*sandbox="allow-scripts"/);
    expect(page).not.toContain('allow-same-origin');
    expect(page).toMatch(/role="status"[^>]*aria-live="polite"/);
    expect(page).toContain('prefers-color-scheme:dark');
  });
});

describe('studio script', () => {
  it('parses as a script and cannot break out of <script>', () => {
    expect(() => new Function(script)).not.toThrow();
    expect(script).not.toMatch(/<\/script/i);
    expect(script).not.toContain('<!--');
  });

  it('every installer is self-contained (only A, lib, win and globals)', () => {
    // Compile each installer on its own; a reference to a module-level
    // identifier would only fail at runtime, so check for the known ones.
    const moduleNames = ['installCore', 'installAuth', 'installEditor', 'installInspector', 'installSettings', 'installPublish', 'UI_LIB', 'STUDIO_CSS', 'STUDIO_BODY'];
    for (const fn of STUDIO_INSTALLERS) {
      const src = fn.toString();
      expect(() => new Function('return (' + src + ')')).not.toThrow();
      for (const n of moduleNames) {
        if (src.startsWith('function ' + n)) continue;
        expect(src).not.toContain(n + '(');
      }
      // ES2017 discipline, as in the storefront runtime.
      expect(src).not.toMatch(/\?\.[A-Za-z_$([]/);
      expect(src).not.toContain('??');
      expect(src).not.toMatch(/catch\s*\{/);
    }
    expect(buildUiLibSource()).not.toMatch(/\?\.[A-Za-z_$([]|\?\?|catch\s*\{/);
  });

  it('boots against a stub DOM far enough to show the sign-in screen', async () => {
    // Minimal smoke run: every installer executes and boot() asks /auth/me.
    const calls: string[] = [];
    const nodes = new Map<string, any>();
    const mk = (id = ''): any => {
      const n: any = {
        id, hidden: false, disabled: false, value: '', textContent: '', className: '', style: {}, dataset: {}, children: [] as any[],
        classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
        addEventListener() {}, removeEventListener() {}, setAttribute() {}, getAttribute: () => null, removeAttribute() {},
        appendChild(c: any) { this.children.push(c); return c; }, removeChild() {}, querySelector: () => mk(), querySelectorAll: () => [],
        focus() {}, contains: () => false, closest: () => null, get firstChild() { return null; },
      };
      return n;
    };
    const doc: any = {
      readyState: 'complete', activeElement: null,
      getElementById(id: string) { if (!nodes.has(id)) nodes.set(id, mk(id)); return nodes.get(id); },
      createElement: () => mk(), createTextNode: () => mk(),
      querySelector: () => mk(), querySelectorAll: () => [], addEventListener() {}, contains: () => false,
    };
    const win: any = {
      document: doc, setTimeout: (f: () => void) => { f(); return 1; }, clearTimeout() {}, addEventListener() {},
      sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
      matchMedia: () => ({ matches: false }),
      fetch: (path: string) => { calls.push(path); return Promise.resolve(new Response(JSON.stringify({ error: 'unauthenticated' }), { status: 401 })); },
    };
    const run = new Function('window', 'document', script.replace('A.boot();', 'A.boot();window.__A=A;'));
    run(win, doc);
    await new Promise((r) => setTimeout(r, 20));
    expect([...calls].sort()).toEqual(['/auth/config', '/auth/me']);
    expect(nodes.get('screenSignin').hidden).toBe(false);
    expect(nodes.get('screenEditor').hidden).toBe(true);
    // No wallet in this stub: the sign-in screen says so.
    expect(nodes.get('signinState').textContent).toContain('No browser wallet');
    expect(typeof win.__A.navigate).toBe('function');
  });
});
