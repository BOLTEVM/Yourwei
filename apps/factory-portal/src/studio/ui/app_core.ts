/**
 * Studio app core: DOM helpers, API client, dialogs, delegated actions,
 * undo/redo and autosave. Serialised into the page with toString(), so the
 * function must be SELF-CONTAINED (see logic.ts header). Other installers
 * reach this code only through the shared app object `A`.
 */
import type { UiLib } from './logic.js';

export function installCore(A: any, lib: UiLib, win: Window): void {
  var doc = win.document;

  /* ---------------- DOM helpers ---------------- */
  A.$ = function (id: string): any { return doc.getElementById(id); };
  A.el = function (tag: string, attrs?: Record<string, any> | null, text?: unknown): any {
    var n: any = doc.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        var v = attrs[k];
        if (v === undefined || v === null || v === false) return;
        if (k === 'class') n.className = String(v);
        else if (k === 'value') n.value = String(v);
        else if (k === 'checked') n.checked = !!v;
        else if (k === 'disabled') n.disabled = !!v;
        else if (k === 'hidden') n.hidden = !!v;
        else if (/^on/i.test(k) || k === 'style') return; // never inline handlers or styles (CSP)
        else n.setAttribute(k, v === true ? '' : String(v));
      });
    }
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  };
  A.clear = function (node: any): void { while (node && node.firstChild) node.removeChild(node.firstChild); };
  A.button = function (label: string, opts: any, onClick: (ev: any) => void): any {
    var o = opts || {};
    var b = A.el('button', { type: 'button', class: o.cls || '', 'aria-label': o.aria || null, title: o.title || null, disabled: !!o.disabled }, label);
    b.addEventListener('click', function (ev: any) { ev.stopPropagation(); onClick(ev); });
    return b;
  };
  var seq = 0;
  A.uid = function (prefix: string): string {
    seq++;
    return (prefix || 'f') + '_' + seq.toString(36);
  };
  A.randomId = function (prefix: string): string {
    var bytes = new Uint8Array(6);
    try { win.crypto.getRandomValues(bytes); } catch (e) { for (var i = 0; i < 6; i++) bytes[i] = Math.floor(Math.random() * 256); }
    var hex = '';
    for (var j = 0; j < bytes.length; j++) hex += ((bytes[j] as number) < 16 ? '0' : '') + (bytes[j] as number).toString(16);
    return prefix + '_' + hex;
  };

  /* ---------------- status & announcements ---------------- */
  var toastTimer: any = null;
  A.announce = function (msg: string): void {
    var live = A.$('live');
    live.textContent = '';
    win.setTimeout(function () { live.textContent = msg; }, 30);
  };
  A.toast = function (msg: string, kind?: string): void {
    var t = A.$('toast');
    t.textContent = msg;
    t.className = 'toast' + (kind === 'bad' ? ' bad' : '');
    t.hidden = false;
    if (kind === 'bad') { var al = A.$('alertLive'); al.textContent = ''; win.setTimeout(function () { al.textContent = msg; }, 30); }
    else A.announce(msg);
    if (toastTimer) win.clearTimeout(toastTimer);
    toastTimer = win.setTimeout(function () { t.hidden = true; }, kind === 'bad' ? 7000 : 3500);
  };

  /* ---------------- API ---------------- */
  /** Resolves {status, data}; status 0 means the network failed. Never rejects. */
  A.api = function (method: string, path: string, body?: unknown): Promise<{ status: number; data: any }> {
    var init: any = { method: method, credentials: 'same-origin', headers: { Accept: 'application/json' } };
    if (body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    return win.fetch(path, init).then(function (res: Response) {
      return res.text().then(function (txt: string) {
        var data: any = null;
        if (txt) { try { data = JSON.parse(txt); } catch (e) { data = null; } }
        if (res.status === 401 && path.indexOf('/auth/') !== 0) A.sessionEnded();
        return { status: res.status, data: data };
      });
    }, function () { return { status: 0, data: null }; });
  };
  A.errText = function (r: { status: number; data: any }, fallback: string): string {
    if (r.status === 0) return 'You appear to be offline. Check your connection and try again.';
    if (r.status === 403) return "You don't have permission to do that for this store.";
    var d = r.data;
    var msg = d && typeof d.error === 'string' ? d.error : '';
    if (d && typeof d.message === 'string' && (msg === '' || /^[a-z_]+$/.test(msg))) msg = d.message;
    if (d && Array.isArray(d.issues) && d.issues.length) {
      msg = (msg ? msg + ': ' : '') + d.issues.slice(0, 3).map(function (i: any) { return (i.path ? i.path + ' ' : '') + i.message; }).join('; ');
    }
    return msg && msg.length < 400 ? msg : fallback;
  };
  A.storePath = function (rest?: string): string {
    return '/api/stores/' + encodeURIComponent(A.s.store.storeId) + (rest || '');
  };

  /* ---------------- state ---------------- */
  A.s = {
    session: null, stores: [], templates: null, store: null,
    draft: null, revision: 0, schemas: {}, history: lib.historyCreate(100),
    dirty: false, saving: false, saveTimer: null, saveState: 'saved', offline: false, conflict: false, saveSeq: 0,
    issues: null, domains: null, versions: null, live: null, published: false,
    sel: null, pageSlug: 'home', leftTab: 'pages', device: 'desktop',
  };
  A.canEdit = function (): boolean { return !!A.s.store && lib.roleCan(A.s.store.role, 'edit'); };
  A.isOwner = function (): boolean { return !!A.s.store && lib.roleCan(A.s.store.role, 'payments'); };

  A.showScreen = function (name: string): void {
    ['signin', 'picker', 'editor'].forEach(function (n) {
      A.$('screen' + n.charAt(0).toUpperCase() + n.slice(1)).hidden = n !== name;
    });
    var inEditor = name === 'editor';
    A.$('editTools').hidden = !inEditor;
    A.$('saveState').hidden = !inEditor;
    A.$('storeSwitch').hidden = !inEditor;
    A.$('account').hidden = !A.s.session;
  };

  /* ---------------- dialogs ---------------- */
  var openers: any[] = [];
  var FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]):not([type=hidden]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"]),[contenteditable=true]';
  A.openDialog = function (dlg: any, focusEl?: any): void {
    if (dlg.open) return;
    openers.push(doc.activeElement);
    if (typeof dlg.showModal === 'function') dlg.showModal();
    else dlg.setAttribute('open', '');
    var f = focusEl || dlg.querySelector('input:not([type=file]),select,textarea') || dlg.querySelector(FOCUSABLE);
    if (f && typeof f.focus === 'function') win.setTimeout(function () { f.focus(); }, 0);
  };
  A.closeDialog = function (dlg: any): void {
    if (!dlg || !dlg.open) return;
    if (typeof dlg.close === 'function') dlg.close();
    else dlg.removeAttribute('open');
  };
  Array.prototype.forEach.call(doc.querySelectorAll('dialog'), function (dlg: any) {
    dlg.addEventListener('close', function () {
      var back = openers.pop();
      if (dlg.id === 'dlgConfirm' && confirmResolve) { var r = confirmResolve; confirmResolve = null; r(false); }
      if (dlg.onCloseHook) { var h = dlg.onCloseHook; dlg.onCloseHook = null; h(); }
      if (back && doc.contains(back) && typeof back.focus === 'function') back.focus();
    });
    dlg.addEventListener('keydown', function (ev: any) {
      if (ev.key === 'Escape') {
        if (dlg.id === 'dlgConflict') { ev.preventDefault(); return; } // must choose
        ev.preventDefault();
        A.closeDialog(dlg);
        return;
      }
      if (ev.key !== 'Tab') return;
      var items = Array.prototype.filter.call(dlg.querySelectorAll(FOCUSABLE), function (n: any) { return n.offsetParent !== null || n === doc.activeElement; });
      if (!items.length) return;
      var first = items[0];
      var last = items[items.length - 1];
      if (ev.shiftKey && doc.activeElement === first) { ev.preventDefault(); last.focus(); }
      else if (!ev.shiftKey && doc.activeElement === last) { ev.preventDefault(); first.focus(); }
    });
    dlg.addEventListener('cancel', function (ev: any) { if (dlg.id === 'dlgConflict') ev.preventDefault(); });
  });

  var confirmResolve: any = null;
  A.confirm = function (text: string, yesLabel?: string, danger?: boolean): Promise<boolean> {
    return new Promise(function (resolve) {
      if (confirmResolve) confirmResolve(false);
      A.$('confirmText').textContent = text;
      var yes = A.$('confirmYes');
      yes.textContent = yesLabel || 'Confirm';
      yes.className = danger ? 'danger' : 'primary';
      confirmResolve = resolve;
      A.openDialog(A.$('dlgConfirm'), A.$('dlgConfirm').querySelector('[data-action="confirm-no"]'));
    });
  };

  /* ---------------- delegated actions ---------------- */
  var actions: Record<string, (el: any, ev: any) => void> = {};
  A.on = function (name: string, fn: (el: any, ev: any) => void): void { actions[name] = fn; };
  doc.addEventListener('click', function (ev: any) {
    var t = ev.target && ev.target.closest ? ev.target.closest('[data-action]') : null;
    if (!t || t.disabled) return;
    var fn = actions[t.getAttribute('data-action')];
    if (fn) { ev.preventDefault(); fn(t, ev); }
  });
  A.on('close-dialog', function (el: any) { A.closeDialog(el.closest('dialog')); });
  A.on('confirm-yes', function () {
    var r = confirmResolve; confirmResolve = null;
    A.closeDialog(A.$('dlgConfirm'));
    if (r) r(true);
  });
  A.on('confirm-no', function () { A.closeDialog(A.$('dlgConfirm')); });

  /* ---------------- save indicator ---------------- */
  A.setSaveState = function (st: string, detail?: string): void {
    A.s.saveState = st;
    var n = A.$('saveState');
    var text: Record<string, string> = {
      saved: 'All changes saved', saving: 'Saving...', dirty: 'Unsaved changes',
      offline: 'Offline: changes will save when you reconnect', error: "Couldn't save", conflict: 'Not saved: conflict',
      readonly: 'View only',
    };
    n.className = 'save ' + (st === 'conflict' ? 'error' : st === 'readonly' ? 'saved' : st);
    n.textContent = (text[st] || st) + (detail ? ': ' + detail : '');
    n.title = n.textContent;
  };

  /* ---------------- history & mutation ---------------- */
  A.snapshot = function (): string { return JSON.stringify(A.s.draft); };
  A.updateUndoButtons = function (): void {
    A.$('btnUndo').disabled = !A.canEdit() || A.s.history.past.length === 0;
    A.$('btnRedo').disabled = !A.canEdit() || A.s.history.future.length === 0;
  };
  /**
   * Applies a draft operation. opts.key coalesces typing into one undo step;
   * opts.render: 'all' (default) | 'lists' | 'none' (the caller keeps focus).
   */
  A.mutate = function (op: any, opts?: any): boolean {
    var o = opts || {};
    if (!A.canEdit()) { A.toast("You have view-only access to this store.", 'bad'); return false; }
    var res = lib.applyDraftOp(A.s.draft, op);
    if (!res.ok) { A.toast(res.error, 'bad'); return false; }
    A.s.history = lib.historyRecord(A.s.history, A.snapshot(), o.key || null, Date.now());
    A.s.draft = res.draft;
    A.afterChange(o.render || 'all');
    return true;
  };
  A.afterChange = function (render: string): void {
    A.s.dirty = true;
    A.s.issues = null;
    if (!A.s.offline && !A.s.conflict) A.setSaveState('dirty');
    A.updateUndoButtons();
    if (render === 'all') A.render();
    else if (render === 'lists') { A.renderLeft(true); A.renderChecklist(); }
    A.scheduleSave();
  };
  A.undo = function (): void {
    if (!A.canEdit()) return;
    var r = lib.historyUndo(A.s.history, A.snapshot());
    if (!r) { A.announce('Nothing to undo.'); return; }
    A.s.history = r.history;
    A.s.draft = JSON.parse(r.snapshot);
    A.afterChange('all');
    A.announce('Undone.');
  };
  A.redo = function (): void {
    if (!A.canEdit()) return;
    var r = lib.historyRedo(A.s.history, A.snapshot());
    if (!r) { A.announce('Nothing to redo.'); return; }
    A.s.history = r.history;
    A.s.draft = JSON.parse(r.snapshot);
    A.afterChange('all');
    A.announce('Redone.');
  };
  A.on('undo', function () { A.undo(); });
  A.on('redo', function () { A.redo(); });

  doc.addEventListener('keydown', function (ev: any) {
    if (!(ev.ctrlKey || ev.metaKey) || ev.altKey) return;
    if (A.$('screenEditor').hidden) return;
    var k = String(ev.key || '').toLowerCase();
    if (k !== 'z' && k !== 'y') return;
    var t = ev.target;
    // Let text fields keep their native undo while the merchant is typing.
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) && !(t.type === 'checkbox' || t.type === 'radio')) return;
    if (doc.querySelector('dialog[open]')) return;
    ev.preventDefault();
    if (k === 'y' || (k === 'z' && ev.shiftKey)) A.redo();
    else A.undo();
  });

  /* ---------------- autosave ---------------- */
  A.scheduleSave = function (): void {
    if (A.s.saveTimer) win.clearTimeout(A.s.saveTimer);
    A.s.saveTimer = win.setTimeout(function () { A.s.saveTimer = null; A.saveNow(); }, 1000);
  };
  /** Saves the current draft; resolves true when the server has everything. */
  A.saveNow = function (force?: boolean): Promise<boolean> {
    if (A.s.saveTimer) { win.clearTimeout(A.s.saveTimer); A.s.saveTimer = null; }
    if (!A.s.store || !A.canEdit()) return Promise.resolve(true);
    if (A.s.conflict && !force) return Promise.resolve(false);
    if (!A.s.dirty) return Promise.resolve(true);
    if (A.s.saving) {
      return A.s.saving.then(function () { return A.saveNow(force); });
    }
    var sent = A.snapshot();
    var storeId = A.s.store.storeId;
    A.setSaveState('saving');
    var p = A.api('PUT', A.storePath('/draft'), { draft: A.s.draft, baseRevision: A.s.revision }).then(function (r: any) {
      A.s.saving = null;
      if (!A.s.store || A.s.store.storeId !== storeId) return false;
      var out = lib.saveOutcome(r.status);
      if (out === 'saved') {
        A.s.offline = false;
        if (r.data && typeof r.data.revision === 'number') A.s.revision = r.data.revision;
        if (A.snapshot() === sent) { A.s.dirty = false; A.setSaveState('saved'); }
        else A.scheduleSave();
        A.refreshPreview();
        A.renderChecklist();
        return !A.s.dirty;
      }
      if (out === 'conflict') {
        A.s.conflict = true;
        A.s.conflictData = r.data || {};
        A.setSaveState('conflict');
        A.openDialog(A.$('dlgConflict'), A.$('dlgConflict').querySelector('[data-action="conflict-reload"]'));
        return false;
      }
      if (out === 'offline') {
        A.s.offline = true;
        A.setSaveState('offline');
        win.setTimeout(function () { if (A.s.offline && A.s.dirty) A.saveNow(); }, 10000);
        return false;
      }
      if (out === 'auth') {
        A.setSaveState('error', r.status === 403 ? 'no permission' : 'signed out');
        if (r.status === 403) A.toast("Couldn't save: " + A.errText(r, "you don't have permission for that change") + '. Undo it to continue saving.', 'bad');
        return false;
      }
      if (out === 'invalid' && r.data && Array.isArray(r.data.issues) && r.data.issues.length) {
        // Usually a field left empty (a new list item, say): keep the edit here, explain plainly.
        var first = r.data.issues[0];
        A.setSaveState('error', 'a field needs attention');
        A.toast("Not saved yet: a required field is empty or invalid (" + String(first.path || 'site') + ': ' + String(first.message || '') + '). Your edits are kept; they save once it is fixed.', 'bad');
        return false;
      }
      var msg = A.errText(r, 'the server refused the change');
      A.setSaveState('error', msg.length > 80 ? msg.slice(0, 79) + '…' : msg);
      A.toast("Couldn't save: " + msg, 'bad');
      return false;
    });
    A.s.saving = p;
    return p;
  };
  win.addEventListener('online', function () { if (A.s.dirty) A.saveNow(); });
  win.addEventListener('offline', function () { if (A.s.dirty) { A.s.offline = true; A.setSaveState('offline'); } });
  win.addEventListener('beforeunload', function (ev: any) {
    if (A.s.dirty || A.s.saving) { ev.preventDefault(); ev.returnValue = ''; return ''; }
    return undefined;
  });

  A.on('conflict-reload', function () {
    var d = A.s.conflictData || {};
    A.s.conflict = false;
    A.closeDialog(A.$('dlgConflict'));
    if (d.draft && typeof d.revision === 'number') {
      A.s.draft = d.draft;
      A.s.revision = d.revision;
      A.s.dirty = false;
      A.s.history = lib.historyCreate(100);
      A.setSaveState('saved');
      A.render();
      A.refreshPreview();
      A.announce('Loaded the latest saved version.');
    } else {
      A.s.dirty = false;
      A.loadStore(A.s.store.storeId);
    }
  });
  A.on('conflict-overwrite', function () {
    var d = A.s.conflictData || {};
    A.s.conflict = false;
    A.closeDialog(A.$('dlgConflict'));
    if (typeof d.revision === 'number') A.s.revision = d.revision;
    A.s.dirty = true;
    A.saveNow(true).then(function (ok: boolean) { if (ok) A.announce('Your version was saved.'); });
  });

  /* ---------------- session ---------------- */
  A.sessionEnded = function (): void {
    if (!A.s.session) return;
    A.s.session = null;
    if (A.s.dirty) A.toast('Your session ended. Sign in again to save your changes (keep this tab open).', 'bad');
    A.showSignin('Your session ended. Sign in again.', 'warn');
  };

  /* ---------------- rendering entry points (filled by other installers) ---------------- */
  A.render = function (): void {
    if (!A.s.draft) return;
    A.renderTopbar();
    A.renderLeft(false);
    A.renderInspector();
    A.renderChecklist();
    A.updateUndoButtons();
  };
  A.renderTopbar = function (): void {
    A.$('storeSwitchName').textContent = (A.s.draft && A.s.draft.storeName) || (A.s.store && A.s.store.storeName) || 'Store';
    A.$('btnPublish').disabled = !lib.roleCan(A.s.store && A.s.store.role, 'publish');
    A.$('roBanner').hidden = A.canEdit();
  };

  A.loadStore = function (storeId: string): Promise<boolean> {
    A.toast('Opening store...');
    return A.api('GET', '/api/stores/' + encodeURIComponent(storeId) + '/draft').then(function (r: any) {
      if (r.status !== 200 || !r.data || !r.data.draft) {
        A.toast(A.errText(r, "Couldn't open that store."), 'bad');
        return false;
      }
      var entry = null;
      for (var i = 0; i < A.s.stores.length; i++) if (A.s.stores[i].storeId === storeId) entry = A.s.stores[i];
      A.s.store = entry || { storeId: storeId, storeName: r.data.draft.storeName, role: 'viewer' };
      if (r.data.role === 'owner' || r.data.role === 'editor' || r.data.role === 'viewer') A.s.store.role = r.data.role;
      A.s.draft = r.data.draft;
      A.s.revision = typeof r.data.revision === 'number' ? r.data.revision : 0;
      A.s.schemas = {};
      (Array.isArray(r.data.schemas) ? r.data.schemas : []).forEach(function (sc: any) { if (sc && typeof sc.type === 'string') A.s.schemas[sc.type] = sc; });
      A.s.history = lib.historyCreate(100);
      A.s.dirty = false; A.s.conflict = false; A.s.offline = false;
      A.s.issues = null; A.s.domains = null; A.s.versions = null; A.s.published = false;
      A.s.sel = null; A.s.pageSlug = 'home'; A.s.leftTab = 'pages';
      A.setSaveState(A.canEdit() ? 'saved' : 'readonly');
      A.showScreen('editor');
      A.render();
      A.refreshPreview();
      A.loadSideData();
      A.loadCatalog();
      try { win.sessionStorage.setItem('yw-studio-store', storeId); } catch (e) { /* storage blocked */ }
      return true;
    });
  };
  /** Lint, domains and versions feed the checklist; failures are non-fatal. */
  A.loadSideData = function (): void {
    if (!A.s.store) return;
    var sid = A.s.store.storeId;
    A.api('GET', A.storePath('/versions')).then(function (r: any) {
      if (!A.s.store || A.s.store.storeId !== sid || r.status !== 200 || !r.data) return;
      A.s.versions = Array.isArray(r.data.versions) ? r.data.versions : [];
      A.s.live = typeof r.data.live === 'number' ? r.data.live : null;
      A.s.published = A.s.versions.length > 0;
      A.renderChecklist();
    });
    if (A.isOwner()) {
      A.api('GET', A.storePath('/domains')).then(function (r: any) {
        if (!A.s.store || A.s.store.storeId !== sid || r.status !== 200 || !r.data) return;
        A.s.domains = Array.isArray(r.data.domains) ? r.data.domains : [];
        A.renderChecklist();
      });
    }
    A.runLint();
  };
  A.runLint = function (): Promise<any> {
    if (!A.s.store) return Promise.resolve(null);
    var sid = A.s.store.storeId;
    return A.saveNow().then(function () {
      return A.api('POST', A.storePath('/lint'), {});
    }).then(function (r: any) {
      if (!A.s.store || A.s.store.storeId !== sid) return null;
      if (r.status !== 200 || !r.data || !Array.isArray(r.data.issues)) return r;
      A.s.issues = r.data.issues;
      A.renderChecklist();
      return r;
    });
  };
}
