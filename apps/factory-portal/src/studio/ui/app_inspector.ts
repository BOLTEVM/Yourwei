/**
 * Right column: the setup checklist and the inspector, a form generated from
 * the block's BlockFormSchema (contract section 9) plus hand-made forms for
 * pages, products and services. Serialised into the page: SELF-CONTAINED.
 */
import type { UiLib } from './logic.js';

export function installInspector(A: any, lib: UiLib, win: Window): void {
  var doc = win.document;

  /* ---------------- checklist ---------------- */
  A.renderChecklist = function (): void {
    if (!A.s.draft) return;
    var items = lib.computeChecklist(A.s.draft, { issues: A.s.issues, domains: A.s.domains, published: A.s.published });
    var ol = A.$('checkList');
    A.clear(ol);
    var done = 0;
    items.forEach(function (it: any) {
      if (it.done) done++;
      var li = A.el('li', { class: it.done ? 'done' : '' });
      li.appendChild(A.el('span', { class: 'mark', 'aria-hidden': 'true' }, it.done ? '\u2713' : ''));
      var wrap = A.el('span');
      var b = A.button(it.label, { cls: 'link', aria: it.label + (it.done ? ' (done)' : ' (to do)') }, function () { A.navigate(it.target); });
      wrap.appendChild(b);
      if (!it.done) wrap.appendChild(A.el('span', { class: 'hint' }, it.hint));
      li.appendChild(wrap);
      ol.appendChild(li);
    });
    A.$('checkCount').textContent = done + ' of ' + items.length + ' done';
  };

  /* ---------------- helpers ---------------- */
  function fieldWrap(label: string, id: string): any {
    var w = A.el('div', { class: 'field' });
    w.appendChild(A.el('label', { for: id }, label));
    return w;
  }
  function addHelpAndError(w: any, input: any, id: string, help?: string | null): any {
    var ids: string[] = [];
    if (help) { w.appendChild(A.el('p', { class: 'help', id: id + '_h' }, help)); ids.push(id + '_h'); }
    var err = A.el('p', { class: 'err', id: id + '_e', hidden: true });
    w.appendChild(err);
    ids.push(id + '_e');
    input.setAttribute('aria-describedby', ids.join(' '));
    return err;
  }
  function showErr(input: any, err: any, msg: string | null): void {
    err.textContent = msg || '';
    err.hidden = !msg;
    input.setAttribute('aria-invalid', msg ? 'true' : 'false');
  }
  function heading(text: string): void {
    var h = A.$('inspTitle');
    h.textContent = text;
  }
  function ro(): boolean { return !A.canEdit(); }

  /* ---------------- dispatcher ---------------- */
  A.renderInspector = function (): void {
    var body = A.$('inspBody');
    var active = doc.activeElement;
    var fk = active && body.contains(active) ? active.getAttribute('data-fk') : null;
    A.clear(body);
    var sel = A.s.sel;
    if (!A.s.draft || !sel) {
      heading('Details');
      body.appendChild(A.el('p', { class: 'muted' }, 'Select a section, product or service to edit it, or click text in the preview.'));
      return;
    }
    if (sel.kind === 'block') renderBlock(body, sel);
    else if (sel.kind === 'page') renderPage(body, sel.slug);
    else if (sel.kind === 'product') renderProduct(body, sel.productId);
    else if (sel.kind === 'service') renderService(body, sel.serviceId);
    if (fk) {
      var again = body.querySelector('[data-fk="' + fk.replace(/["\\]/g, '') + '"]');
      if (again) again.focus();
    }
  };
  A.focusInspector = function (path?: string): void {
    var body = A.$('inspBody');
    var target = path ? body.querySelector('[data-path="' + String(path).replace(/["\\]/g, '') + '"]') : null;
    if (target) { target.focus(); if (target.scrollIntoView) target.scrollIntoView({ block: 'center' }); }
    else A.$('inspTitle').focus();
  };

  /* ---------------- block form ---------------- */
  function renderBlock(body: any, sel: any): void {
    var pgSlug = A.s.pageSlug;
    var pg = A.page(pgSlug);
    var block = A.findBlock(pg, sel.blockId);
    if (!block) { A.s.sel = null; A.renderInspector(); return; }
    var name = A.typeName(block.type);
    heading(name);
    var schema = A.s.schemas[block.type];
    if (!schema) {
      body.appendChild(A.el('p', { class: 'notice warn' }, 'This section type has no editing form. Its content is kept as it is.'));
      return;
    }
    var getBlock = function (): any { return A.findBlock(A.page(pgSlug), sel.blockId); };
    if (block.type === 'PRODUCT_GRID') {
      var fill = A.el('div', { class: 'notice' });
      fill.appendChild(A.el('p', null, 'Show the products from your catalog in this grid (products with photos only).'));
      fill.appendChild(A.button('Fill from my products', { disabled: ro() }, function () {
        if (A.mutate({ type: 'grid.fill', pageSlug: pgSlug, blockId: sel.blockId })) A.announce('Grid filled from your products.');
      }));
      body.appendChild(fill);
    }
    var main = schema.fields.filter(function (f: any) { return String(f.path).indexOf('styles.') !== 0; });
    var styles = schema.fields.filter(function (f: any) { return String(f.path).indexOf('styles.') === 0; });
    var ctx = {
      prefix: '',
      get: function (path: string) { return lib.getPath(getBlock(), path); },
      set: function (path: string, value: unknown, opts: any) {
        return A.mutate({ type: 'block.set', pageSlug: pgSlug, blockId: sel.blockId, path: path, value: value }, opts);
      },
      siblings: main,
    };
    main.forEach(function (f: any) { renderField(body, f, ctx, f.path); });
    if (styles.length) {
      var det = A.el('details', { class: 'mt' });
      det.appendChild(A.el('summary', null, 'Style options'));
      styles.forEach(function (f: any) { renderField(det, f, { prefix: '', get: ctx.get, set: ctx.set, siblings: styles }, f.path); });
      body.appendChild(det);
    }
  }

  /**
   * Renders one schema field. `path` is the concrete value path relative to
   * the block (list item paths include the index).
   */
  function renderField(parent: any, f: any, ctx: any, path: string): void {
    var c = lib.fieldControl(f);
    var id = A.uid('fld');
    var label = f.label + (f.required ? '' : ' (optional)');
    var value = ctx.get(path);
    var key = 'field:' + path;
    var help = f.kind === 'money_cents' ? 'In dollars, for example 19.99.' : f.kind === 'richtext' ? null : f.help || null;

    if (c.control === 'checkbox') {
      var wrapC = A.el('div', { class: 'field' });
      var lab = A.el('label', { class: 'check', for: id });
      var cb = A.el('input', { type: 'checkbox', id: id, checked: !!value, disabled: ro(), 'data-path': path, 'data-fk': 'f:' + path });
      lab.appendChild(cb);
      lab.appendChild(A.el('span', null, f.label));
      wrapC.appendChild(lab);
      if (help) { wrapC.appendChild(A.el('p', { class: 'help', id: id + '_h' }, help)); cb.setAttribute('aria-describedby', id + '_h'); }
      cb.addEventListener('change', function () { ctx.set(path, cb.checked, { render: 'lists' }); });
      parent.appendChild(wrapC);
      return;
    }
    if (c.control === 'list') { renderList(parent, f, ctx, path); return; }
    if (c.control === 'richtext') { renderRich(parent, f, ctx, path, id, label); return; }
    if (c.control === 'image') { renderImage(parent, f, ctx, path, id, label); return; }

    var w = fieldWrap(label, id);
    var input: any;
    if (c.control === 'textarea') {
      input = A.el('textarea', { id: id, maxlength: c.maxLength || null, required: f.required || null });
      input.value = typeof value === 'string' ? value : '';
    } else if (c.control === 'select') {
      input = A.el('select', { id: id });
      if (!f.required) input.appendChild(A.el('option', { value: '' }, '(none)'));
      (f.options || []).forEach(function (o: string) { input.appendChild(A.el('option', { value: o }, o)); });
      input.value = value === undefined || value === null ? '' : String(value);
    } else if (c.control === 'money') {
      input = A.el('input', { id: id, type: 'text', inputmode: 'decimal', autocomplete: 'off' });
      input.value = typeof value === 'number' ? lib.centsToDollars(value) : '';
    } else if (c.control === 'color') {
      input = A.el('input', { id: id, type: 'color' });
      input.value = typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value) ? value : '#000000';
    } else {
      input = A.el('input', { id: id, type: c.inputType, inputmode: c.inputMode || null, maxlength: c.maxLength || null, autocomplete: 'off', required: f.required || null });
      input.value = value === undefined || value === null ? '' : String(value);
    }
    input.disabled = ro();
    input.setAttribute('data-path', path);
    input.setAttribute('data-fk', 'f:' + path);
    if (c.control === 'money') {
      var m = A.el('div', { class: 'money' });
      m.appendChild(A.el('span', { 'aria-hidden': 'true' }, '$'));
      m.appendChild(input);
      w.appendChild(m);
    } else {
      w.appendChild(input);
    }
    var err = addHelpAndError(w, input, id, help);
    var evName = c.control === 'select' || c.control === 'color' ? 'change' : 'input';
    input.addEventListener(evName, function () {
      var r = lib.coerceFieldValue(f, input.value);
      if (!r.ok) { showErr(input, err, r.error); return; }
      showErr(input, err, null);
      if (r.value === ctx.get(path)) return;
      ctx.set(path, r.value, { key: key, render: 'lists' });
    });
    if (c.control === 'money') {
      input.addEventListener('blur', function () {
        var r = lib.coerceFieldValue(f, input.value);
        if (r.ok && typeof r.value === 'number') input.value = lib.centsToDollars(r.value);
      });
    }
    parent.appendChild(w);
  }

  function renderList(parent: any, f: any, ctx: any, path: string): void {
    var fs = A.el('fieldset', { class: 'list-field' });
    fs.appendChild(A.el('legend', null, f.label + (f.required ? '' : ' (optional)')));
    if (f.help) fs.appendChild(A.el('p', { class: 'help' }, f.help));
    var list = ctx.get(path);
    var items: any[] = Array.isArray(list) ? list : [];
    var max = typeof f.max === 'number' ? f.max : 0;
    var primitive = Array.isArray(f.itemFields) && f.itemFields.length === 1 && !f.itemFields[0].path;
    function setList(next: any[], focusKey: string | null): void {
      if (ctx.set(path, next, { render: 'none' })) {
        A.renderLeft(true);
        A.renderInspector();
        A.renderChecklist();
        if (focusKey) {
          var n = A.$('inspBody').querySelector('[data-fk="' + focusKey.replace(/["\\]/g, '') + '"]');
          if (n) n.focus();
        }
      }
    }
    items.forEach(function (_it: any, i: number) {
      var box = A.el('div', { class: 'list-item', role: 'group', 'aria-label': f.label + ' item ' + (i + 1) });
      box.appendChild(A.el('strong', null, 'Item ' + (i + 1)));
      (f.itemFields || []).forEach(function (sf: any) {
        var sub = sf.path ? path + '.' + i + '.' + sf.path : path + '.' + i;
        var subField = primitive ? Object.assign({}, sf, { label: f.label + ' ' + (i + 1) }) : sf;
        renderField(box, subField, { prefix: path + '.' + i, get: ctx.get, set: ctx.set, siblings: f.itemFields }, sub);
      });
      var row = A.el('div', { class: 'row' });
      var up = A.button('Move up', { aria: 'Move item ' + (i + 1) + ' up', disabled: ro() || i === 0 }, function () {
        var nx = lib.moveListItem(ctx.get(path), i, i - 1);
        if (nx) setList(nx, 'li:' + path + ':' + (i - 1) + ':up');
      });
      up.setAttribute('data-fk', 'li:' + path + ':' + i + ':up');
      var down = A.button('Move down', { aria: 'Move item ' + (i + 1) + ' down', disabled: ro() || i === items.length - 1 }, function () {
        var nx = lib.moveListItem(ctx.get(path), i, i + 1);
        if (nx) setList(nx, 'li:' + path + ':' + (i + 1) + ':down');
      });
      down.setAttribute('data-fk', 'li:' + path + ':' + i + ':down');
      var rm = A.button('Remove', { cls: 'danger', aria: 'Remove item ' + (i + 1) + ' from ' + f.label, disabled: ro() }, function () {
        var cur = ctx.get(path);
        if (!Array.isArray(cur)) return;
        var nx = cur.slice();
        nx.splice(i, 1);
        setList(nx, 'add:' + path);
        A.announce('Item removed.');
      });
      row.appendChild(up);
      row.appendChild(down);
      row.appendChild(rm);
      box.appendChild(row);
      fs.appendChild(box);
    });
    if (!items.length) fs.appendChild(A.el('p', { class: 'muted' }, 'No items yet.'));
    var add = A.button('Add item', { disabled: ro() || (max > 0 && items.length >= max) }, function () {
      var cur = ctx.get(path);
      var nx = Array.isArray(cur) ? cur.slice() : [];
      nx.push(lib.newListItem(f.itemFields));
      setList(nx, null);
      var boxes = A.$('inspBody').querySelectorAll('.list-item');
      var last = boxes.length ? boxes[boxes.length - 1].querySelector('input,textarea,select,[contenteditable]') : null;
      if (last) last.focus();
      A.announce('Item added.');
    });
    add.setAttribute('data-fk', 'add:' + path);
    if (max > 0) add.setAttribute('aria-label', 'Add item to ' + f.label + ' (' + items.length + ' of ' + max + ')');
    fs.appendChild(add);
    parent.appendChild(fs);
  }

  /* ---------------- rich text ---------------- */
  function buildRich(target: any, nodes: any[]): void {
    nodes.forEach(function (n: any) {
      if (n.t === 'text') { target.appendChild(doc.createTextNode(n.v || '')); return; }
      var el = doc.createElement(n.tag);
      if (n.tag === 'a' && n.href) el.setAttribute('href', n.href);
      if (n.c) buildRich(el, n.c);
      target.appendChild(el);
    });
  }
  var linkCallback: any = null;
  A.$('linkForm').addEventListener('submit', function (ev: any) {
    ev.preventDefault();
    var url = A.$('linkUrl').value.trim();
    var err = A.$('linkErr');
    if (!lib.isSafeLink(url) || /^tel:/i.test(url)) {
      err.textContent = 'Use a full address (https://...), a page path like /about, #section, or mailto:.';
      err.hidden = false;
      A.$('linkUrl').setAttribute('aria-invalid', 'true');
      return;
    }
    err.hidden = true;
    A.$('linkUrl').setAttribute('aria-invalid', 'false');
    var cb = linkCallback;
    linkCallback = null;
    A.closeDialog(A.$('dlgLink'));
    if (cb) cb(url);
  });

  function renderRich(parent: any, f: any, ctx: any, path: string, id: string, label: string): void {
    var w = A.el('div', { class: 'field' });
    var lid = id + '_l';
    w.appendChild(A.el('span', { class: 'flabel', id: lid }, label));
    var area = A.el('div', { class: 'rt-area', id: id, role: 'textbox', 'aria-multiline': 'true', 'aria-labelledby': lid, 'data-path': path, 'data-fk': 'f:' + path });
    if (!ro()) area.setAttribute('contenteditable', 'true');
    var v = ctx.get(path);
    buildRich(area, lib.parseRichHtml(typeof v === 'string' ? v : ''));
    var savedRange: any = null;
    function remember(): void {
      var s = win.getSelection();
      if (s && s.rangeCount && area.contains(s.anchorNode)) savedRange = s.getRangeAt(0).cloneRange();
    }
    function restore(): void {
      area.focus();
      if (!savedRange) return;
      var s = win.getSelection();
      if (s) { s.removeAllRanges(); s.addRange(savedRange); }
    }
    function commit(): void {
      var html = lib.serializeRich(lib.richNodesFromDom(area));
      if (typeof f.max === 'number' && f.max > 0 && html.length > f.max) {
        showErr(area, err, 'This text is too long (' + html.length + ' of ' + f.max + ' characters including formatting).');
        return;
      }
      showErr(area, err, null);
      if (html !== ctx.get(path)) ctx.set(path, html, { key: 'field:' + path, render: 'lists' });
    }
    var tools = A.el('div', { class: 'rt-tools', role: 'toolbar', 'aria-label': label + ' formatting', 'aria-controls': id });
    var cmds: Array<[string, string, string]> = [['Bold', 'bold', 'B'], ['Italic', 'italic', 'I'], ['Bulleted list', 'insertUnorderedList', '\u2022 List'], ['Numbered list', 'insertOrderedList', '1. List']];
    cmds.forEach(function (cmd) {
      var b = A.button(cmd[2], { cls: 'icon', aria: cmd[0], disabled: ro() }, function () {
        restore();
        try { doc.execCommand(cmd[1], false); } catch (e) { /* unsupported */ }
        commit();
      });
      b.addEventListener('mousedown', function (ev: any) { ev.preventDefault(); });
      tools.appendChild(b);
    });
    var linkBtn = A.button('Link', { cls: 'icon', aria: 'Add a link to the selected text', disabled: ro() }, function () {
      remember();
      A.$('linkUrl').value = '';
      A.$('linkErr').hidden = true;
      linkCallback = function (url: string) {
        restore();
        var s = win.getSelection();
        if (s && s.isCollapsed) {
          try { doc.execCommand('insertText', false, url); } catch (e) { /* unsupported */ }
          // Select the inserted text so it becomes the link label.
          var r = s.getRangeAt(0);
          if (r && r.startContainer && r.startContainer.nodeType === 3) {
            var end = r.startOffset;
            r.setStart(r.startContainer, Math.max(0, end - url.length));
            s.removeAllRanges();
            s.addRange(r);
          }
        }
        try { doc.execCommand('createLink', false, url); } catch (e) { /* unsupported */ }
        commit();
      };
      A.openDialog(A.$('dlgLink'), A.$('linkUrl'));
    });
    linkBtn.addEventListener('mousedown', function (ev: any) { ev.preventDefault(); });
    tools.appendChild(linkBtn);
    var unlink = A.button('Unlink', { cls: 'icon', aria: 'Remove link', disabled: ro() }, function () {
      restore();
      try { doc.execCommand('unlink', false); } catch (e) { /* unsupported */ }
      commit();
    });
    unlink.addEventListener('mousedown', function (ev: any) { ev.preventDefault(); });
    tools.appendChild(unlink);
    w.appendChild(tools);
    w.appendChild(area);
    var err = addHelpAndError(w, area, id, 'Bold, italic, links and lists only. Other formatting is removed when you save.');
    area.addEventListener('focus', function () { try { doc.execCommand('defaultParagraphSeparator', false, 'p'); } catch (e) { /* unsupported */ } });
    area.addEventListener('input', commit);
    area.addEventListener('keyup', remember);
    area.addEventListener('mouseup', remember);
    area.addEventListener('paste', function (ev: any) {
      // Paste as plain text so foreign markup never enters the draft.
      ev.preventDefault();
      var txt = ev.clipboardData ? ev.clipboardData.getData('text/plain') : '';
      try { doc.execCommand('insertText', false, txt); } catch (e) { /* unsupported */ }
    });
    area.addEventListener('keydown', function (ev: any) {
      if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && (ev.key === 'b' || ev.key === 'i')) {
        ev.preventDefault();
        try { doc.execCommand(ev.key === 'b' ? 'bold' : 'italic', false); } catch (e) { /* unsupported */ }
        commit();
      }
    });
    parent.appendChild(w);
  }

  /* ---------------- image picker ---------------- */
  A.thumb = function (url: unknown, alt: unknown): any {
    if (typeof url === 'string' && /^https:\/\//i.test(url)) {
      var img = A.el('img', { src: url, alt: typeof alt === 'string' ? alt : '', class: 'thumb', loading: 'lazy', referrerpolicy: 'no-referrer' });
      img.addEventListener('error', function () {
        var fb = A.el('span', { class: 'thumb thumb-fallback' }, typeof alt === 'string' && alt ? alt : 'Image');
        if (img.parentNode) img.parentNode.replaceChild(fb, img);
      });
      return img;
    }
    return A.el('span', { class: 'thumb thumb-fallback' }, 'No image');
  };
  function renderImage(parent: any, f: any, ctx: any, path: string, id: string, label: string): void {
    var w = A.el('div', { class: 'field' });
    w.appendChild(A.el('span', { class: 'flabel', id: id + '_l' }, label));
    var v = ctx.get(path);
    var altPath: string | null = null;
    var leafPath = ctx.prefix ? path.slice(ctx.prefix.length + 1) : path;
    var altRel = lib.altFieldFor(ctx.siblings || [], ctx.prefix ? leafPath : path);
    if (altRel) altPath = ctx.prefix ? ctx.prefix + '.' + altRel : altRel;
    var row = A.el('div', { class: 'img-pick', role: 'group', 'aria-labelledby': id + '_l' });
    row.appendChild(A.thumb(v, altPath ? ctx.get(altPath) : ''));
    var choose = A.button(v ? 'Change image' : 'Choose image', { disabled: ro() }, function () {
      A.openMedia(function (media: any) {
        if (!ctx.set(path, media.url, { render: 'none' })) return;
        if (altPath && !String(ctx.get(altPath) || '').trim() && media.alt) ctx.set(altPath, media.alt, { render: 'none' });
        A.renderInspector();
        A.renderLeft(true);
        A.renderChecklist();
        A.focusInspector(path);
      });
    });
    choose.setAttribute('data-path', path);
    choose.setAttribute('data-fk', 'f:' + path);
    row.appendChild(choose);
    if (v && !f.required) {
      row.appendChild(A.button('Remove', { cls: 'danger', disabled: ro(), aria: 'Remove ' + f.label }, function () {
        if (ctx.set(path, undefined, { render: 'none' })) { A.renderInspector(); A.focusInspector(path); }
      }));
    }
    w.appendChild(row);
    if (f.help) w.appendChild(A.el('p', { class: 'help' }, f.help));
    parent.appendChild(w);
  }

  /* ---------------- simple bound inputs for hand-made forms ---------------- */
  /** opts: {label, value, type, max, help, required, multiline, onValue(v)->string|null (error)} */
  A.textField = function (parent: any, o: any): any {
    var id = A.uid('in');
    var w = fieldWrap(o.label, id);
    var input = o.multiline ? A.el('textarea', { id: id }) : A.el('input', { id: id, type: o.type || 'text', inputmode: o.inputmode || null, autocomplete: o.autocomplete || 'off', list: o.list || null });
    if (o.max) input.setAttribute('maxlength', String(o.max));
    if (o.required) input.setAttribute('required', '');
    input.value = o.value === undefined || o.value === null ? '' : String(o.value);
    input.disabled = !!o.disabled;
    if (o.fk) { input.setAttribute('data-fk', o.fk); input.setAttribute('data-path', o.fk); }
    if (o.id) input.setAttribute('data-setting', o.id);
    if (o.prefix) {
      var m = A.el('div', { class: 'money' });
      m.appendChild(A.el('span', { 'aria-hidden': 'true' }, o.prefix));
      m.appendChild(input);
      w.appendChild(m);
    } else {
      w.appendChild(input);
    }
    var err = addHelpAndError(w, input, id, o.help || null);
    input.addEventListener(o.event || 'input', function () {
      var msg = o.onValue(input.value);
      showErr(input, err, msg || null);
    });
    if (o.onBlur) input.addEventListener('blur', function () { o.onBlur(input); });
    parent.appendChild(w);
    return input;
  };

  /* ---------------- page settings ---------------- */
  function renderPage(body: any, slug: string): void {
    var pg = A.page(slug);
    if (!pg) { A.s.sel = null; A.renderInspector(); return; }
    heading('Page: ' + pg.title);
    var d = ro();
    A.textField(body, { label: 'Page name', value: pg.title, max: 120, required: true, disabled: d, fk: 'page.title', onValue: function (v: string) {
      if (!v.trim()) return 'Give the page a name.';
      A.mutate({ type: 'page.rename', slug: slug, title: v }, { key: 'page.title:' + slug, render: 'lists' });
      return null;
    } });
    if (slug === 'home') {
      body.appendChild(A.el('p', { class: 'muted' }, 'This is your home page (/). Its address cannot change.'));
    } else {
      A.textField(body, { label: 'Page address', value: pg.slug, max: 96, disabled: d, event: 'change', fk: 'page.slug',
        help: 'Lowercase letters, numbers and dashes. Shown as /' + pg.slug + '. Changing it breaks links others saved.',
        onValue: function (v: string) {
          var ns = v.trim().toLowerCase();
          if (!/^[a-z0-9][a-z0-9_-]{0,95}$/.test(ns)) return 'Use lowercase letters, numbers and dashes.';
          var cur = A.page(A.s.pageSlug) || pg;
          if (A.mutate({ type: 'page.rename', slug: cur.slug, title: cur.title, newSlug: ns }, { render: 'none' })) {
            A.s.pageSlug = ns;
            A.s.sel = { kind: 'page', slug: ns };
            A.render();
            A.refreshPreview();
          }
          return null;
        } });
    }
    body.appendChild(A.el('h3', null, 'Search engines'));
    var seo = pg.seo || {};
    A.textField(body, { label: 'Search title', value: seo.title || '', max: 70, disabled: d, help: 'Up to 70 characters. Shown as the link in search results.', fk: 'page.seoTitle', onValue: function (v: string) {
      A.mutate({ type: 'page.seo', slug: A.s.pageSlug, title: v }, { key: 'seo.title:' + slug, render: 'lists' });
      return null;
    } });
    A.textField(body, { label: 'Search description', value: seo.description || '', max: 160, multiline: true, disabled: d, help: 'Up to 160 characters. One or two sentences about this page.', fk: 'page.seoDesc', onValue: function (v: string) {
      A.mutate({ type: 'page.seo', slug: A.s.pageSlug, description: v }, { key: 'seo.desc:' + slug, render: 'lists' });
      return null;
    } });
    var row = A.el('div', { class: 'row mt' });
    row.appendChild(A.button('Add a section to this page', { cls: 'primary', disabled: d }, function () { A.openBlockDrawer(); }));
    body.appendChild(row);
  }

  /* ---------------- product form ---------------- */
  function findProduct(id: string): any {
    var ps = A.s.draft.products;
    for (var i = 0; i < ps.length; i++) if (ps[i].productId === id) return ps[i];
    return null;
  }
  function renderProduct(body: any, productId: string): void {
    var p = findProduct(productId);
    if (!p) { A.s.sel = null; A.renderInspector(); return; }
    heading('Product: ' + (p.title || 'Untitled'));
    var d = ro();
    var upd = function (patch: any, key: string, render?: string): boolean {
      return A.mutate({ type: 'product.update', productId: productId, patch: patch }, { key: key, render: render || 'lists' });
    };
    A.textField(body, { label: 'Product name', value: p.title, max: 200, required: true, disabled: d, fk: 'product.title', onValue: function (v: string) {
      if (!v.trim()) return 'Give the product a name.';
      upd({ title: v }, 'p.title:' + productId);
      return null;
    } });
    A.textField(body, { label: 'Description', value: p.description, max: 10000, multiline: true, disabled: d, fk: 'product.description', help: 'What it is, what it is made of, sizes, care.', onValue: function (v: string) {
      upd({ description: v }, 'p.desc:' + productId);
      return null;
    } });
    A.textField(body, { label: 'Price', prefix: '$', inputmode: 'decimal', value: p.priceCents > 0 ? lib.centsToDollars(p.priceCents) : '', required: true, disabled: d, fk: 'product.price',
      help: 'In US dollars, for example 24.00.',
      onValue: function (v: string) {
        var cents = lib.dollarsToCents(v);
        if (cents === null) return 'Enter a price like 24.00.';
        if (cents === 0) return 'Set a price above $0.00.';
        upd({ priceCents: cents }, 'p.price:' + productId);
        return null;
      },
      onBlur: function (input: any) { var c = lib.dollarsToCents(input.value); if (c !== null && c > 0) input.value = lib.centsToDollars(c); } });
    A.textField(body, { label: 'Stock on hand (optional)', type: 'number', inputmode: 'numeric', value: typeof p.inventory === 'number' ? p.inventory : '', disabled: d, fk: 'product.inventory',
      help: 'Leave empty if you do not track stock.',
      onValue: function (v: string) {
        if (v.trim() === '') { upd({ inventory: null }, 'p.inv:' + productId); return null; }
        var n = Number(v);
        if (!(n >= 0) || Math.floor(n) !== n) return 'Enter a whole number, or leave it empty.';
        upd({ inventory: n }, 'p.inv:' + productId);
        return null;
      } });
    var kid = A.uid('kind');
    var kw = fieldWrap('Type', kid);
    var ks = A.el('select', { id: kid, disabled: d, 'data-fk': 'product.kind', 'data-path': 'product.kind' });
    ks.appendChild(A.el('option', { value: 'physical' }, 'Physical (shipped)'));
    ks.appendChild(A.el('option', { value: 'digital' }, 'Digital (download or access)'));
    ks.value = p.kind === 'digital' ? 'digital' : 'physical';
    ks.addEventListener('change', function () { upd({ kind: ks.value }, ''); });
    kw.appendChild(ks);
    body.appendChild(kw);

    // Photo + required description.
    var pw = A.el('div', { class: 'field' });
    var pl = A.uid('ph');
    pw.appendChild(A.el('span', { class: 'flabel', id: pl }, 'Photo'));
    var prow = A.el('div', { class: 'img-pick', role: 'group', 'aria-labelledby': pl });
    prow.appendChild(A.thumb(p.imageUrl, p.imageAlt));
    var pick = A.button(p.imageUrl ? 'Change photo' : 'Choose photo', { disabled: d }, function () {
      A.openMedia(function (media: any) {
        var cur = findProduct(productId);
        var patch: any = { imageUrl: media.url };
        if (cur && !String(cur.imageAlt || '').trim() && media.alt) patch.imageAlt = media.alt;
        if (upd(patch, '', 'none')) { A.renderInspector(); A.renderLeft(true); A.renderChecklist(); A.refreshPreview(); A.focusInspector('product.photo'); }
      });
    });
    pick.setAttribute('data-path', 'product.photo');
    pick.setAttribute('data-fk', 'product.photo');
    prow.appendChild(pick);
    if (p.imageUrl) {
      prow.appendChild(A.button('Remove photo', { cls: 'danger', disabled: d }, function () {
        if (upd({ imageUrl: '', imageAlt: '' }, '', 'none')) { A.renderInspector(); A.renderLeft(true); A.renderChecklist(); }
      }));
    }
    pw.appendChild(prow);
    body.appendChild(pw);
    if (p.imageUrl) {
      A.textField(body, { label: 'Photo description (alt text)', value: p.imageAlt || '', max: 300, required: true, disabled: d, fk: 'product.alt',
        help: 'Required. Describe what the photo shows for people who cannot see it.',
        onValue: function (v: string) {
          if (!v.trim()) return 'Describe the photo.';
          upd({ imageAlt: v }, 'p.alt:' + productId);
          return null;
        } });
    }
    A.textField(body, { label: 'Web address', value: p.slug, max: 96, event: 'change', disabled: d, fk: 'product.slug',
      help: 'Your product page lives at /products/' + p.slug + '.',
      onValue: function (v: string) {
        var s = v.trim().toLowerCase();
        if (!/^[a-z0-9][a-z0-9_-]{0,95}$/.test(s)) return 'Use lowercase letters, numbers and dashes.';
        if (upd({ slug: s }, '', 'none')) { A.renderInspector(); A.refreshPreview(); }
        return null;
      } });
    var row = A.el('div', { class: 'row mt' });
    row.appendChild(A.button('Delete product', { cls: 'danger', disabled: d }, function () {
      A.confirm('Delete "' + (p.title || 'this product') + '"? You can undo this.', 'Delete product', true).then(function (ok: boolean) {
        if (ok && A.mutate({ type: 'product.remove', productId: productId }, { render: 'none' })) {
          A.s.sel = null;
          A.render();
          A.refreshPreview();
          A.announce('Product deleted.');
        }
      });
    }));
    body.appendChild(row);
  }

  /* ---------------- service form ---------------- */
  var zones: string[] | null = null;
  function zoneList(): string[] {
    if (zones) return zones;
    try { zones = (Intl as any).supportedValuesOf('timeZone'); } catch (e) { zones = []; }
    return zones || [];
  }
  function renderService(body: any, serviceId: string): void {
    var s: any = null;
    A.s.draft.services.forEach(function (x: any) { if (x.serviceId === serviceId) s = x; });
    if (!s) { A.s.sel = null; A.renderInspector(); return; }
    heading('Service: ' + s.title);
    var d = ro();
    var upd = function (patch: any, key: string): boolean {
      return A.mutate({ type: 'service.update', serviceId: serviceId, patch: patch }, { key: key, render: 'lists' });
    };
    A.textField(body, { label: 'Service name', value: s.title, max: 200, required: true, disabled: d, fk: 'service.title', onValue: function (v: string) {
      if (!v.trim()) return 'Give the service a name.';
      upd({ title: v }, 's.title:' + serviceId);
      return null;
    } });
    A.textField(body, { label: 'Length (minutes)', type: 'number', inputmode: 'numeric', value: s.durationMinutes, required: true, disabled: d, fk: 'service.duration', onValue: function (v: string) {
      var n = Number(v);
      if (!(n > 0 && n <= 1440) || Math.floor(n) !== n) return 'Enter 1 to 1440 minutes.';
      upd({ durationMinutes: n }, 's.dur:' + serviceId);
      return null;
    } });
    A.textField(body, { label: 'Deposit to book', prefix: '$', inputmode: 'decimal', value: lib.centsToDollars(s.depositCents), required: true, disabled: d, fk: 'service.deposit',
      help: 'Charged when the customer books. Use 0 for no deposit.',
      onValue: function (v: string) {
        var c = lib.dollarsToCents(v);
        if (c === null) return 'Enter an amount like 25.00.';
        upd({ depositCents: c }, 's.dep:' + serviceId);
        return null;
      } });
    var dl = A.uid('tz');
    var datalist = A.el('datalist', { id: dl });
    zoneList().forEach(function (z: string) { datalist.appendChild(A.el('option', { value: z })); });
    body.appendChild(datalist);
    A.textField(body, { label: 'Time zone', value: s.timezone, list: dl, event: 'change', disabled: d, fk: 'service.tz', help: 'The time zone your bookable hours are in, for example America/New_York.',
      onValue: function (v: string) {
        var z = v.trim();
        try { new Intl.DateTimeFormat('en-US', { timeZone: z }); } catch (e) { return 'Pick a time zone from the list.'; }
        if (!z) return 'Pick a time zone from the list.';
        upd({ timezone: z }, '');
        return null;
      } });
    var row = A.el('div', { class: 'row mt' });
    row.appendChild(A.button('Delete service', { cls: 'danger', disabled: d }, function () {
      A.confirm('Delete "' + s.title + '"? You can undo this.', 'Delete service', true).then(function (ok: boolean) {
        if (ok && A.mutate({ type: 'service.remove', serviceId: serviceId }, { render: 'none' })) {
          A.s.sel = null;
          A.render();
          A.announce('Service deleted.');
        }
      });
    }));
    body.appendChild(row);
  }
}
