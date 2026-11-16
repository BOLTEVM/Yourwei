/**
 * Settings tab: store basics, legal pages + policies, payments (owner),
 * domains (owner), members (owner) and backup. Serialised into the page:
 * SELF-CONTAINED.
 */
import type { UiLib } from './logic.js';

export function installSettings(A: any, lib: UiLib, win: Window): void {
  function section(body: any, id: string, title: string): any {
    var sec = A.el('section', { class: 'card', id: 'set-' + id, 'aria-labelledby': 'set-' + id + '-h', tabindex: '-1' });
    sec.appendChild(A.el('h3', { id: 'set-' + id + '-h' }, title));
    body.appendChild(sec);
    return sec;
  }
  function checkbox(parent: any, label: string, checked: boolean, disabled: boolean, fk: string, onChange: (v: boolean) => void): any {
    var id = A.uid('cb');
    var lab = A.el('label', { class: 'check', for: id });
    var cb = A.el('input', { type: 'checkbox', id: id, checked: checked, disabled: disabled, 'data-fk': fk, 'data-setting': fk });
    lab.appendChild(cb);
    lab.appendChild(A.el('span', null, label));
    cb.addEventListener('change', function () { onChange(cb.checked); });
    parent.appendChild(lab);
    return cb;
  }

  A.focusSettings = function (): void {
    var f = A.s.settingsFocus;
    A.s.settingsFocus = null;
    if (!f) return;
    var body = A.$('leftBody');
    var target = f.field ? body.querySelector('[data-setting="' + String(f.field).replace(/["\\]/g, '') + '"]') : null;
    if (!target) target = A.$('set-' + f.section);
    if (target) {
      if (target.scrollIntoView) target.scrollIntoView({ block: 'start' });
      target.focus();
    }
  };

  A.renderSettings = function (body: any): void {
    var d = A.s.draft;
    var ro = !A.canEdit();

    /* -- general -- */
    var gen = section(body, 'general', 'Store basics');
    A.textField(gen, { label: 'Store name', id: 'storeName', fk: 'storeName', value: d.storeName, max: 120, required: true, disabled: ro,
      help: 'Your real business name. It also updates the header and footer if they showed the old name.',
      onValue: function (v: string) {
        if (!v.trim()) return 'Enter your store name.';
        A.mutate({ type: 'store.set', field: 'storeName', value: v }, { key: 'storeName', render: 'none' });
        A.renderTopbar(); A.renderChecklist();
        return null;
      } });
    var favWrap = A.el('div', { class: 'field' });
    var favLabel = A.uid('fav');
    favWrap.appendChild(A.el('span', { class: 'flabel', id: favLabel }, 'Favicon (browser tab icon)'));
    var favRow = A.el('div', { class: 'img-pick', role: 'group', 'aria-labelledby': favLabel });
    favRow.appendChild(A.thumb(d.faviconUrl, 'Favicon'));
    var favBtn = A.button(d.faviconUrl ? 'Change icon' : 'Choose icon', { disabled: ro }, function () {
      A.openMedia(function (m: any) {
        if (A.mutate({ type: 'store.set', field: 'faviconUrl', value: m.url }, { render: 'none' })) { A.renderLeft(false); A.renderChecklist(); A.focusSettings(); }
      });
    });
    favBtn.setAttribute('data-setting', 'faviconUrl');
    favRow.appendChild(favBtn);
    if (d.faviconUrl) favRow.appendChild(A.button('Remove', { cls: 'danger', disabled: ro, aria: 'Remove favicon' }, function () {
      if (A.mutate({ type: 'store.set', field: 'faviconUrl', value: '' }, { render: 'none' })) A.renderLeft(false);
    }));
    favWrap.appendChild(favRow);
    favWrap.appendChild(A.el('p', { class: 'help' }, 'A small square image, ideally 512 x 512 pixels.'));
    gen.appendChild(favWrap);

    /* -- legal -- */
    var legal = section(body, 'legal', 'Contact and policies');
    A.textField(legal, { label: 'Contact email', id: 'contactEmail', fk: 'contactEmail', type: 'email', autocomplete: 'email', value: d.contactEmail || '', max: 254, disabled: ro,
      help: 'Shown on your policy pages so customers can reach you.',
      onValue: function (v: string) {
        if (v.trim() && !lib.isEmail(v)) return 'Enter an email address like you@example.com.';
        A.mutate({ type: 'store.set', field: 'contactEmail', value: v }, { key: 'contactEmail', render: 'none' });
        A.renderChecklist();
        return null;
      } });
    legal.appendChild(A.el('p', { class: 'flabel' }, 'Policy pages to publish'));
    var kinds: Array<[string, string]> = [['privacy', 'Privacy policy'], ['terms', 'Terms of service'], ['returns', 'Returns and refunds']];
    kinds.forEach(function (k) {
      var row = A.el('div', { class: 'row' });
      checkbox(row, k[1], d.legal[k[0]] === true, ro, 'legal.' + k[0], function (v: boolean) {
        A.mutate({ type: 'legal.set', kind: k[0], on: v }, { render: 'none' });
        A.renderChecklist();
      });
      row.appendChild(A.button('Preview', { aria: 'Preview ' + k[1], disabled: !d.policies || !d.contactEmail }, function () { A.previewLegal(k[0]); }));
      legal.appendChild(row);
    });
    if (!d.policies || !d.contactEmail) legal.appendChild(A.el('p', { class: 'help' }, 'Add a contact email and fill in your policies below to preview the pages.'));
    renderPolicies(legal, d, ro);

    /* -- payments (owner) -- */
    var pay = section(body, 'payments', 'Payments');
    if (!A.isOwner()) {
      pay.appendChild(A.el('p', { class: 'notice' }, 'Only a store owner can change payment settings.'));
    }
    var pd = !A.isOwner() || ro;
    var p = d.payments || {};
    checkbox(pay, 'Accept card payments', !!p.fiat, pd, 'fiat', function (v: boolean) {
      A.mutate({ type: 'payments.set', patch: { fiat: v } }, { render: 'none' }); A.renderChecklist();
    });
    checkbox(pay, 'Accept crypto payments', !!p.crypto, pd, 'crypto', function (v: boolean) {
      A.mutate({ type: 'payments.set', patch: { crypto: v } }, { render: 'none' }); A.renderChecklist();
    });
    var addrInput = A.textField(pay, { label: 'Payout wallet address', id: 'merchantAddress', fk: 'merchantAddress', value: p.merchantAddress || '', max: 42, disabled: pd,
      help: 'The wallet that receives your crypto payments. Double-check it: payments sent to a wrong address cannot be recovered.',
      onValue: function (v: string) {
        var t = v.trim();
        if (t && !lib.isAddress(t)) return 'Wallet addresses start with 0x followed by 40 letters and numbers.';
        A.mutate({ type: 'payments.set', patch: { merchantAddress: t } }, { key: 'pay.addr', render: 'none' });
        A.renderChecklist();
        return null;
      } });
    if (!pd && A.s.session) {
      pay.appendChild(A.button('Use my signed-in wallet', null, function () {
        addrInput.value = A.s.session.address;
        addrInput.dispatchEvent(new Event('input'));
        addrInput.focus();
      }));
    }
    var chainInput = A.textField(pay, { label: 'Network (chain ID)', fk: 'chainId', type: 'number', inputmode: 'numeric', value: p.chainId || '', disabled: pd,
      help: 'The network your wallet receives payments on, for example 1 for Ethereum mainnet.',
      onValue: function (v: string) {
        if (v.trim() === '') { A.mutate({ type: 'payments.set', patch: { chainId: '' } }, { key: 'pay.chain', render: 'none' }); return null; }
        var n = Number(v);
        if (!(n > 0) || Math.floor(n) !== n) return 'Enter a whole number.';
        A.mutate({ type: 'payments.set', patch: { chainId: n } }, { key: 'pay.chain', render: 'none' });
        return null;
      } });
    var eth = (win as any).ethereum;
    if (!pd && eth && typeof eth.request === 'function') {
      pay.appendChild(A.button("Use my wallet's network", null, function () {
        eth.request({ method: 'eth_chainId' }).then(function (hex: any) {
          var n = parseInt(String(hex), 16);
          if (n > 0) { chainInput.value = String(n); chainInput.dispatchEvent(new Event('input')); chainInput.focus(); }
        }, function () { A.toast("Couldn't read your wallet's network.", 'bad'); });
      }));
    }
    A.textField(pay, { label: 'Escrow contract address', fk: 'escrowAddress', value: p.escrowAddress || '', max: 42, disabled: pd,
      help: 'The escrow contract that holds crypto payments until orders complete. Required for crypto payments.',
      onValue: function (v: string) {
        var t = v.trim();
        if (t && !lib.isAddress(t)) return 'Contract addresses start with 0x followed by 40 letters and numbers.';
        A.mutate({ type: 'payments.set', patch: { escrowAddress: t } }, { key: 'pay.escrow', render: 'none' });
        return null;
      } });

    /* -- domains + members (owner) -- */
    var dom = section(body, 'domains', 'Domains');
    var mem = section(body, 'members', 'Team members');
    if (A.isOwner()) { A.renderDomains(dom); A.renderMembers(mem); }
    else {
      dom.appendChild(A.el('p', { class: 'notice' }, 'Only a store owner can manage domains.'));
      mem.appendChild(A.el('p', { class: 'notice' }, 'Only a store owner can manage team members.'));
    }

    /* -- backup -- */
    var bk = section(body, 'backup', 'Backup');
    bk.appendChild(A.el('p', null, 'Download everything in your site (pages, products, services, settings) as a file you keep.'));
    var a = A.el('a', { href: A.storePath('/export'), download: '' }, 'Download site backup');
    bk.appendChild(a);
    A.focusSettings();
  };

  A.previewLegal = function (kind: string): void {
    A.saveNow().then(function () {
      return A.api('POST', A.storePath('/preview-token'), { legalKind: kind });
    }).then(function (r: any) {
      var url = r && r.data && r.data.url;
      if (!r || r.status !== 200 || typeof url !== 'string' || url.charAt(0) !== '/' || url.charAt(1) === '/') {
        A.toast(A.errText(r || { status: 0, data: null }, "Couldn't preview that page."), 'bad');
        return;
      }
      A.$('preview').src = url;
      A.$('previewLabel').textContent = 'Preview: ' + kind + ' policy';
      A.setMobileView('preview');
    });
  };

  function renderPolicies(parent: any, d: any, ro: boolean): void {
    var det = A.el('details', { class: 'mt', open: !d.policies ? null : null });
    det.appendChild(A.el('summary', null, d.policies ? 'Your policies' : 'Fill in your policies'));
    var pol = d.policies || null;
    var get = function (path: string, dflt: any): any { var v = pol ? lib.getPath(pol, path) : undefined; return v === undefined ? dflt : v; };
    var set = function (path: string, value: unknown, key?: string): void {
      A.mutate({ type: 'policies.set', path: path, value: value, now: Date.now() }, { key: key || null, render: 'none' });
      A.renderChecklist();
    };
    det.appendChild(A.el('h4', null, 'Returns'));
    checkbox(det, 'Accept returns', get('returnPolicy.acceptsReturns', true), ro, 'pol.accepts', function (v: boolean) { set('returnPolicy.acceptsReturns', v); });
    A.textField(det, { label: 'Return window (days)', type: 'number', inputmode: 'numeric', value: get('returnPolicy.returnWindowDays', 14), disabled: ro, onValue: function (v: string) {
      var n = Number(v); if (!(n >= 0) || Math.floor(n) !== n) return 'Enter a whole number of days.'; set('returnPolicy.returnWindowDays', n, 'pol.window'); return null;
    } });
    checkbox(det, 'Buyer pays return shipping', get('returnPolicy.buyerPaysReturnShipping', true), ro, 'pol.buyerPays', function (v: boolean) { set('returnPolicy.buyerPaysReturnShipping', v); });
    A.textField(det, { label: 'Restocking fee (%)', type: 'number', inputmode: 'decimal', value: get('returnPolicy.restockingFeePercentage', 0), disabled: ro, onValue: function (v: string) {
      var n = Number(v); if (!(n >= 0 && n <= 100)) return 'Enter 0 to 100.'; set('returnPolicy.restockingFeePercentage', n, 'pol.restock'); return null;
    } });
    A.textField(det, { label: 'Condition for returns', multiline: true, max: 1000, value: get('returnPolicy.conditionRequirements', 'Items must be unworn and in original packaging.'), disabled: ro, onValue: function (v: string) {
      set('returnPolicy.conditionRequirements', v, 'pol.cond'); return null;
    } });
    det.appendChild(A.el('h4', null, 'Shipping'));
    A.textField(det, { label: 'Days to ship (at most)', type: 'number', inputmode: 'numeric', value: get('shippingPolicy.handlingDaysMax', 2), disabled: ro, onValue: function (v: string) {
      var n = Number(v); if (!(n >= 1) || Math.floor(n) !== n) return 'Enter a whole number of days (1 or more).'; set('shippingPolicy.handlingDaysMax', n, 'pol.handling'); return null;
    } });
    checkbox(det, 'Ship within my country', get('shippingPolicy.shipsDomestically', true), ro, 'pol.dom', function (v: boolean) { set('shippingPolicy.shipsDomestically', v); });
    checkbox(det, 'Ship internationally', get('shippingPolicy.shipsInternationally', false), ro, 'pol.intl', function (v: boolean) { set('shippingPolicy.shipsInternationally', v); });
    A.textField(det, { label: 'Usual carrier', max: 100, value: get('shippingPolicy.defaultCarrier', 'USPS'), disabled: ro, onValue: function (v: string) {
      set('shippingPolicy.defaultCarrier', v, 'pol.carrier'); return null;
    } });
    A.textField(det, { label: 'Domestic shipping (flat rate)', prefix: '$', inputmode: 'decimal', value: lib.centsToDollars(get('shippingPolicy.domesticFlatRateCents', 500)), disabled: ro, onValue: function (v: string) {
      var c = lib.dollarsToCents(v); if (c === null) return 'Enter an amount like 5.00.'; set('shippingPolicy.domesticFlatRateCents', c, 'pol.rate'); return null;
    } });
    det.appendChild(A.el('h4', null, 'Privacy'));
    det.appendChild(A.el('p', { class: 'help' }, 'Your store never uses trackers or third-party analytics; that promise is always on.'));
    A.textField(det, { label: 'Keep customer data for (days)', type: 'number', inputmode: 'numeric', value: get('privacyPolicy.dataRetentionDays', 30), disabled: ro, onValue: function (v: string) {
      var n = Number(v); if (!(n >= 1) || Math.floor(n) !== n) return 'Enter a whole number of days (1 or more).'; set('privacyPolicy.dataRetentionDays', n, 'pol.retain'); return null;
    } });
    det.appendChild(A.el('h4', null, 'Extra terms'));
    A.textField(det, { label: 'Additional terms (optional)', multiline: true, max: 10000, value: get('customTerms', ''), disabled: ro, onValue: function (v: string) {
      set('customTerms', v, 'pol.terms'); return null;
    } });
    parent.appendChild(det);
    det.open = !d.policies || !!(A.s.settingsFocus && A.s.settingsFocus.section === 'legal');
  }

  /* ---------------- domains ---------------- */
  function statusBadge(st: string): any {
    var map: Record<string, [string, string]> = {
      active: ['ok', 'Live'], dns_verified: ['ok', 'DNS verified'], issuing_cert: ['warn', 'Getting certificate'],
      pending_dns: ['warn', 'Waiting for DNS'], misconfigured: ['bad', 'DNS wrong'], error: ['bad', 'Error'],
    };
    var m = map[st] || ['muted', st];
    return A.el('span', { class: 'badge ' + m[0] }, m[1]);
  }
  function copyButton(value: string, what: string): any {
    var b = A.button('Copy', { cls: 'icon', aria: 'Copy ' + what }, function () {
      var done = function (ok: boolean) { b.textContent = ok ? 'Copied' : 'Copy failed'; A.announce(ok ? what + ' copied.' : 'Copy failed. Select the text and copy it yourself.'); };
      if (win.navigator.clipboard && win.navigator.clipboard.writeText) win.navigator.clipboard.writeText(value).then(function () { done(true); }, function () { done(false); });
      else done(false);
    });
    return b;
  }
  function fmtTime(ms: unknown): string {
    if (typeof ms !== 'number' || !(ms > 0)) return 'never';
    try { return new Date(ms).toLocaleString(); } catch (e) { return String(ms); }
  }
  A.renderDomains = function (sec: any): void {
    var box = A.el('div');
    sec.appendChild(box);
    var form = A.el('form', { novalidate: true });
    var did = A.uid('dom');
    form.appendChild(A.el('label', { for: did }, 'Add a domain you own'));
    var input = A.el('input', { id: did, maxlength: 253, autocomplete: 'off', spellcheck: 'false', placeholder: 'shop.example.com', 'aria-describedby': did + '_e' });
    form.appendChild(input);
    var err = A.el('p', { class: 'err', id: did + '_e', hidden: true, role: 'alert' });
    form.appendChild(err);
    var row = A.el('div', { class: 'row mt' });
    row.appendChild(A.el('button', { type: 'submit', class: 'primary' }, 'Add domain'));
    form.appendChild(row);
    form.addEventListener('submit', function (ev: any) {
      ev.preventDefault();
      var v = input.value.trim().toLowerCase();
      if (!/^[a-z0-9.-]{3,253}$/.test(v) || v.indexOf('.') < 0) { err.textContent = 'Enter a domain like shop.example.com (no https://).'; err.hidden = false; return; }
      err.hidden = true;
      A.api('POST', A.storePath('/domains'), { domain: v }).then(function (r: any) {
        if (r.status !== 201 && r.status !== 200) { err.textContent = A.errText(r, "Couldn't add that domain."); err.hidden = false; return; }
        input.value = '';
        var entry = Object.assign({}, r.data.domain, { records: r.data.records });
        A.s.domains = (A.s.domains || []).filter(function (x: any) { return x.domain !== entry.domain; }).concat([entry]);
        drawList();
        A.renderChecklist();
        A.announce('Domain added. Add the DNS records shown, then press Verify.');
      });
    });
    sec.appendChild(form);
    function drawList(): void {
      A.clear(box);
      var list = A.s.domains;
      if (!list) { box.appendChild(A.el('p', { class: 'muted' }, 'Loading domains...')); return; }
      if (!list.length) { box.appendChild(A.el('p', { class: 'muted' }, 'No domains yet.')); return; }
      list.forEach(function (dm: any) {
        var card = A.el('div', { class: 'list-item' });
        var head = A.el('div', { class: 'row' });
        head.appendChild(A.el('strong', null, dm.domain));
        head.appendChild(statusBadge(dm.status));
        card.appendChild(head);
        card.appendChild(A.el('p', { class: 'help' }, 'Last checked: ' + fmtTime(dm.lastCheckedAt)));
        if (dm.lastError) card.appendChild(A.el('p', { class: 'error' }, dm.lastError));
        if (Array.isArray(dm.records) && dm.records.length && dm.status !== 'active') {
          card.appendChild(A.el('p', null, 'Add these records at the company where you bought the domain:'));
          var wrap = A.el('div', { class: 'table-wrap' });
          var t = A.el('table');
          var thead = A.el('thead');
          var hr = A.el('tr');
          ['Type', 'Name', 'Value', 'Status'].forEach(function (h) { hr.appendChild(A.el('th', { scope: 'col' }, h)); });
          thead.appendChild(hr);
          t.appendChild(thead);
          var tb = A.el('tbody');
          dm.records.forEach(function (rec: any) {
            var tr = A.el('tr');
            tr.appendChild(A.el('td', null, rec.type));
            var host = A.el('td');
            host.appendChild(A.el('code', null, rec.registrarHost || rec.host));
            host.appendChild(copyButton(String(rec.registrarHost || rec.host), 'record name'));
            tr.appendChild(host);
            var val = A.el('td');
            val.appendChild(A.el('code', null, rec.value));
            val.appendChild(copyButton(String(rec.value), 'record value'));
            tr.appendChild(val);
            var st = A.el('td');
            var sv = rec.state === 'detected' ? ['ok', 'Found'] : rec.state === 'mismatched' ? ['bad', 'Wrong value'] : ['muted', 'Not found yet'];
            st.appendChild(A.el('span', { class: 'badge ' + sv[0] }, sv[1]));
            tr.appendChild(st);
            tb.appendChild(tr);
          });
          t.appendChild(tb);
          wrap.appendChild(t);
          card.appendChild(wrap);
        }
        if (Array.isArray(dm.diagnostics) && dm.diagnostics.length) {
          var ul = A.el('ul');
          dm.diagnostics.forEach(function (m: string) { ul.appendChild(A.el('li', null, m)); });
          card.appendChild(ul);
        }
        if (dm.resolverFailure) card.appendChild(A.el('p', { class: 'notice warn' }, 'The DNS checkers did not answer. This is not a problem with your settings; try again in a minute.'));
        var vb = A.button('Verify', { aria: 'Verify ' + dm.domain }, function () {
          vb.disabled = true;
          vb.textContent = 'Checking...';
          A.api('POST', A.storePath('/domains/' + encodeURIComponent(dm.domain) + '/verify'), {}).then(function (r: any) {
            vb.disabled = false;
            vb.textContent = 'Verify';
            if (r.status !== 200 || !r.data) { A.toast(A.errText(r, "Couldn't check that domain."), 'bad'); return; }
            var next = Object.assign({}, r.data.domain, { records: r.data.records, diagnostics: r.data.diagnostics, resolverFailure: r.data.resolverFailure });
            A.s.domains = A.s.domains.map(function (x: any) { return x.domain === dm.domain ? next : x; });
            drawList();
            A.renderChecklist();
            A.announce(r.data.verified ? dm.domain + ': all records found.' : dm.domain + ': some records are not found yet.');
          });
        });
        card.appendChild(vb);
        box.appendChild(card);
      });
    }
    drawList();
    if (!A.s.domains) {
      A.api('GET', A.storePath('/domains')).then(function (r: any) {
        if (r.status === 200 && r.data && Array.isArray(r.data.domains)) { A.s.domains = r.data.domains; drawList(); A.renderChecklist(); }
        else { A.clear(box); box.appendChild(A.el('p', { class: 'error' }, A.errText(r, "Couldn't load domains."))); }
      });
    }
  };

  /* ---------------- members ---------------- */
  A.renderMembers = function (sec: any): void {
    var box = A.el('div');
    sec.appendChild(box);
    var members: any[] | null = null;
    function draw(): void {
      A.clear(box);
      if (!members) { box.appendChild(A.el('p', { class: 'muted' }, 'Loading team...')); return; }
      var ul = A.el('ul', { class: 'list', 'aria-label': 'Team members' });
      members.forEach(function (m: any) {
        var li = A.el('li');
        var me = A.s.session && String(m.address).toLowerCase() === String(A.s.session.address).toLowerCase();
        var txt = A.el('span', { class: 'pick' });
        txt.appendChild(A.el('span', { title: m.address }, lib.shortAddress(m.address) + (me ? ' (you)' : '')));
        txt.appendChild(A.el('span', { class: 'sub' }, m.role));
        li.appendChild(txt);
        if (!me) li.appendChild(A.button('Remove', { cls: 'danger', aria: 'Remove ' + m.address }, function () {
          A.confirm('Remove ' + lib.shortAddress(m.address) + ' from this store? They lose access right away.', 'Remove', true).then(function (ok: boolean) {
            if (!ok) return;
            A.api('DELETE', A.storePath('/members/' + encodeURIComponent(m.address))).then(function (r: any) {
              if (r.status !== 200) { A.toast(A.errText(r, "Couldn't remove that member."), 'bad'); return; }
              members = Array.isArray(r.data && r.data.members) ? r.data.members : members;
              draw();
              A.announce('Member removed.');
            });
          });
        }));
        ul.appendChild(li);
      });
      box.appendChild(ul);
    }
    var form = A.el('form', { novalidate: true, class: 'mt' });
    var aid = A.uid('mem');
    form.appendChild(A.el('label', { for: aid }, 'Wallet address of the person to add'));
    var addr = A.el('input', { id: aid, maxlength: 42, autocomplete: 'off', spellcheck: 'false', placeholder: '0x...', 'aria-describedby': aid + '_e' });
    form.appendChild(addr);
    var rid = A.uid('role');
    form.appendChild(A.el('label', { for: rid, class: 'mt' }, 'Role'));
    var role = A.el('select', { id: rid });
    role.appendChild(A.el('option', { value: 'editor' }, 'Editor: can edit and publish'));
    role.appendChild(A.el('option', { value: 'viewer' }, 'Viewer: can only look'));
    role.appendChild(A.el('option', { value: 'owner' }, 'Owner: full control, including payments'));
    form.appendChild(role);
    var err = A.el('p', { class: 'err', id: aid + '_e', hidden: true, role: 'alert' });
    form.appendChild(err);
    var row = A.el('div', { class: 'row mt' });
    row.appendChild(A.el('button', { type: 'submit', class: 'primary' }, 'Add member'));
    form.appendChild(row);
    form.addEventListener('submit', function (ev: any) {
      ev.preventDefault();
      var a = addr.value.trim();
      if (!lib.isAddress(a)) { err.textContent = 'Enter a wallet address: 0x followed by 40 letters and numbers.'; err.hidden = false; addr.setAttribute('aria-invalid', 'true'); return; }
      err.hidden = true;
      addr.setAttribute('aria-invalid', 'false');
      A.api('POST', A.storePath('/members'), { address: a, role: role.value }).then(function (r: any) {
        if (r.status !== 200 && r.status !== 201) { err.textContent = A.errText(r, "Couldn't add that member."); err.hidden = false; return; }
        members = Array.isArray(r.data && r.data.members) ? r.data.members : members;
        addr.value = '';
        draw();
        A.announce('Member added.');
      });
    });
    sec.appendChild(form);
    draw();
    A.api('GET', A.storePath('/members')).then(function (r: any) {
      if (r.status === 200 && r.data && Array.isArray(r.data.members)) { members = r.data.members; draw(); }
      else { A.clear(box); box.appendChild(A.el('p', { class: 'error' }, A.errText(r, "Couldn't load the team."))); }
    });
  };
}
