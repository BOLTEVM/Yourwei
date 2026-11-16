/**
 * Wallet sign-in (EIP-1193 + SIWE via /auth/*), the store picker and
 * "create from template". Serialised into the page: SELF-CONTAINED.
 */
import type { UiLib } from './logic.js';

export function installAuth(A: any, lib: UiLib, win: Window): void {
  var busy = false;

  function provider(): any {
    var eth = (win as any).ethereum;
    return eth && typeof eth.request === 'function' ? eth : null;
  }

  A.showSignin = function (msg?: string, kind?: string): void {
    A.showScreen('signin');
    var box = A.$('signinState');
    if (!provider()) {
      A.$('btnConnect').disabled = true;
      if (A.s.emailSignin) {
        box.className = 'notice';
        box.textContent = msg || 'No browser wallet found. That is fine: continue with your email below and we will create a secure account wallet for you.';
      } else {
        box.className = 'notice warn';
        box.textContent = 'No browser wallet was found. Install a wallet extension (for example MetaMask or Rabby) or open this page in your wallet app\'s browser, then reload.';
      }
      box.hidden = false;
      return;
    }
    A.$('btnConnect').disabled = false;
    if (msg) {
      box.className = 'notice' + (kind ? ' ' + kind : '');
      box.textContent = msg;
      box.hidden = false;
    } else {
      box.hidden = true;
    }
  };

  function setSigninMsg(msg: string, kind: string): void {
    var box = A.$('signinState');
    box.className = 'notice ' + kind;
    box.textContent = msg;
    box.hidden = false;
    if (kind === 'bad') { var al = A.$('alertLive'); al.textContent = ''; win.setTimeout(function () { al.textContent = msg; }, 30); }
    else A.announce(msg);
  }

  A.on('connect-wallet', function () {
    var eth = provider();
    if (!eth) { A.showSignin(); return; }
    if (busy) return;
    busy = true;
    var btn = A.$('btnConnect');
    btn.disabled = true;
    var address = '';
    var chainId = 0;
    setSigninMsg('Waiting for your wallet...', '');
    eth.request({ method: 'eth_requestAccounts' }).then(function (accounts: any) {
      if (!Array.isArray(accounts) || !lib.isAddress(accounts[0])) throw { studio: 'Your wallet did not share an account. Unlock it and try again.' };
      address = accounts[0];
      return eth.request({ method: 'eth_chainId' });
    }).then(function (hex: any) {
      chainId = typeof hex === 'string' ? parseInt(hex, 16) : Number(hex);
      if (!(chainId > 0)) throw { studio: "Couldn't read your wallet's network." };
      return A.api('POST', '/auth/nonce', { address: address, chainId: chainId });
    }).then(function (r: any) {
      if (r.status !== 200 || !r.data || typeof r.data.message !== 'string') {
        var code = r.data && r.data.error;
        if (code === 'chain_not_allowed') throw { studio: 'Your wallet is on network ' + chainId + ', which this studio does not accept. Switch to a supported network in your wallet, then press Connect wallet again.', kind: 'warn' };
        throw { studio: r.status === 0 ? 'You appear to be offline.' : lib.authErrorMessage(code, r.data && r.data.message) };
      }
      setSigninMsg('Check your wallet and sign the message to prove you own this address.', '');
      var message = r.data.message;
      return eth.request({ method: 'personal_sign', params: [lib.utf8ToHex(message), address] }).then(function (sig: any) {
        if (typeof sig !== 'string' || !/^0x[0-9a-fA-F]+$/.test(sig)) throw { studio: 'Your wallet returned an unusable signature.' };
        return A.api('POST', '/auth/verify', { message: message, signature: sig });
      });
    }).then(function (r: any) {
      if (r.status !== 200 || !r.data) throw { studio: lib.authErrorMessage(r.data && r.data.error, r.data && r.data.message) };
      A.s.session = { address: r.data.address || address, expiresAt: r.data.expiresAt };
      A.$('signinState').hidden = true;
      A.afterSignin();
    }).catch(function (err: any) {
      if (err && err.studio) { setSigninMsg(err.studio, err.kind || 'bad'); return; }
      var kind = lib.walletErrorKind(err);
      if (kind === 'rejected') setSigninMsg('You cancelled the request in your wallet. Press Connect wallet to try again.', 'warn');
      else if (kind === 'pending') setSigninMsg('Your wallet already has a request open. Open your wallet to finish or cancel it.', 'warn');
      else setSigninMsg('Your wallet reported an error. Try again, or reload the page.', 'bad');
    }).then(function () {
      busy = false;
      btn.disabled = false;
    });
  });

  A.on('sign-out', function () {
    var go = function () {
      if (typeof A.privyLogout === 'function') A.privyLogout();
      A.api('POST', '/auth/logout', {}).then(function () {
        A.s.session = null; A.s.store = null; A.s.draft = null; A.s.dirty = false;
        A.$('account').hidden = true;
        try { win.sessionStorage.removeItem('yw-studio-store'); } catch (e) { /* storage blocked */ }
        A.showSignin('You signed out.', 'ok');
      });
    };
    if (A.s.dirty) {
      A.confirm('You have changes that are not saved yet. Sign out anyway and lose them?', 'Sign out', true).then(function (ok: boolean) { if (ok) { A.s.dirty = false; go(); } });
    } else {
      A.saveNow().then(go);
    }
  });

  A.afterSignin = function (): void {
    A.$('acctAddr').textContent = lib.shortAddress(A.s.session.address);
    A.$('acctAddr').title = A.s.session.address;
    A.$('account').hidden = false;
    // A re-sign-in mid-edit keeps the open draft and retries the save.
    if (A.s.draft && A.s.store) {
      A.showScreen('editor');
      if (A.s.dirty) A.saveNow();
      return;
    }
    A.loadStores().then(function () {
      var last: string | null = null;
      try { last = win.sessionStorage.getItem('yw-studio-store'); } catch (e) { last = null; }
      var match = last && A.s.stores.some(function (s: any) { return s.storeId === last; });
      if (match) A.loadStore(last);
      else A.showPicker();
    });
  };

  A.loadStores = function (): Promise<void> {
    return A.api('GET', '/api/me/stores').then(function (r: any) {
      A.s.stores = r.status === 200 && r.data && Array.isArray(r.data.stores) ? r.data.stores : [];
      if (r.status !== 200 && r.status !== 401) A.toast(A.errText(r, "Couldn't load your stores."), 'bad');
    });
  };

  A.showPicker = function (): void {
    A.showScreen('picker');
    var ul = A.$('storeList');
    A.clear(ul);
    A.$('storeEmpty').hidden = A.s.stores.length > 0;
    A.s.stores.forEach(function (s: any) {
      var li = A.el('li');
      var name = A.el('span', { class: 'name' }, s.storeName || s.storeId);
      li.appendChild(name);
      li.appendChild(A.el('span', { class: 'badge muted' }, s.role));
      li.appendChild(A.button('Open', { cls: 'primary', aria: 'Open ' + (s.storeName || s.storeId) }, function () { A.loadStore(s.storeId); }));
      ul.appendChild(li);
    });
    A.loadTemplates();
    var h = A.$('pickerTitle');
    h.setAttribute('tabindex', '-1');
    h.focus();
  };

  A.on('open-picker', function () {
    A.saveNow().then(function (ok: boolean) {
      var go = function () { A.loadStores().then(A.showPicker); };
      if (ok || !A.s.dirty) { go(); return; }
      A.confirm('Some changes could not be saved yet. Leave this store anyway?', 'Leave', true).then(function (yes: boolean) {
        if (yes) { A.s.dirty = false; go(); }
      });
    });
  });

  A.loadTemplates = function (): void {
    if (A.s.templates) { renderTemplates(); return; }
    A.api('GET', '/api/templates').then(function (r: any) {
      if (r.status !== 200 || !r.data || !Array.isArray(r.data.templates)) {
        A.$('templateLoading').textContent = A.errText(r, "Couldn't load the designs. Reload to try again.");
        return;
      }
      A.s.templates = r.data.templates;
      renderTemplates();
    });
  };

  function renderTemplates(): void {
    var box = A.$('templateList');
    A.clear(box);
    A.$('templateLoading').hidden = true;
    var cats: Record<string, string> = { physical: 'Products', service: 'Services', mixed: 'Products + services' };
    A.s.templates.forEach(function (t: any, i: number) {
      var id = 'tpl_' + i;
      var label = A.el('label', { class: 'tpl', for: id });
      var top = A.el('span', { class: 'tname' });
      var radio = A.el('input', { type: 'radio', name: 'templateId', id: id, value: t.id, checked: i === 0, 'aria-describedby': id + '_d' });
      top.appendChild(radio);
      top.appendChild(A.el('span', null, t.name));
      label.appendChild(top);
      if (t.category) label.appendChild(A.el('span', { class: 'badge muted' }, cats[t.category] || t.category));
      label.appendChild(A.el('p', { class: 'tdesc', id: id + '_d' }, t.description));
      box.appendChild(label);
    });
  }

  var idTouched = false;
  A.$('newName').addEventListener('input', function () {
    if (!idTouched) A.$('newId').value = lib.storeIdFromName(A.$('newName').value);
  });
  A.$('newId').addEventListener('input', function () { idTouched = A.$('newId').value !== ''; });

  function fieldErr(inputId: string, errId: string, msg: string | null): void {
    var e = A.$(errId);
    e.textContent = msg || '';
    e.hidden = !msg;
    A.$(inputId).setAttribute('aria-invalid', msg ? 'true' : 'false');
  }

  A.$('createForm').addEventListener('submit', function (ev: any) {
    ev.preventDefault();
    var name = A.$('newName').value.trim();
    var sid = A.$('newId').value.trim();
    var picked = A.$('createForm').querySelector('input[name=templateId]:checked');
    var bad = false;
    fieldErr('newName', 'newNameErr', name ? null : 'Enter your store name.');
    if (!name) bad = true;
    var idOk = lib.isValidStoreId(sid);
    fieldErr('newId', 'newIdErr', idOk ? null : 'Use 1 to 64 letters, numbers, dashes or underscores.');
    if (!idOk) bad = true;
    var ce = A.$('createError');
    ce.hidden = true;
    if (!picked) { ce.textContent = 'Pick a starting design.'; ce.hidden = false; bad = true; }
    if (bad) { var first = A.$('createForm').querySelector('[aria-invalid=true]'); if (first) first.focus(); return; }
    var btn = A.$('btnCreate');
    btn.disabled = true;
    btn.textContent = 'Creating...';
    A.api('POST', '/api/stores', { storeId: sid, storeName: name, templateId: picked.value }).then(function (r: any) {
      btn.disabled = false;
      btn.textContent = 'Create store';
      if (r.status !== 200 && r.status !== 201) {
        ce.textContent = r.status === 409 ? 'That store ID is already taken. Pick another.' : A.errText(r, "Couldn't create the store.");
        ce.hidden = false;
        return;
      }
      A.s.stores.push({ storeId: sid, storeName: name, role: 'owner' });
      A.$('newName').value = '';
      A.$('newId').value = '';
      idTouched = false;
      A.loadStore(sid).then(function (ok: boolean) { if (ok) A.toast('Your store is ready. Work through the setup checklist to launch it.'); });
    });
  });

  /** Entry point: restore the session cookie, else show the sign-in screen. */
  A.boot = function (): void {
    var eth = provider();
    if (eth && typeof eth.on === 'function') {
      eth.on('accountsChanged', function (accts: any) {
        if (!A.s.session) return;
        var a = Array.isArray(accts) ? String(accts[0] || '').toLowerCase() : '';
        if (a && a !== String(A.s.session.address).toLowerCase()) {
          A.toast('Your wallet switched accounts. You are still signed in as ' + lib.shortAddress(A.s.session.address) + '; sign out to switch.', 'bad');
        }
      });
    }
    A.api('GET', '/auth/me').then(function (r: any) {
      if (r.status === 200 && r.data && lib.isAddress(r.data.address)) {
        A.s.session = { address: r.data.address, expiresAt: r.data.expiresAt };
        A.afterSignin();
      } else {
        A.showSignin(r.status === 0 ? 'You appear to be offline. Check your connection and reload.' : '', r.status === 0 ? 'bad' : '');
      }
    });
  };
}
