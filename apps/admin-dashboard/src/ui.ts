/**
 * Operator console shell. Self-contained (no CDN/fonts/trackers), one nonce'd
 * <style> and one nonce'd <script>, no inline handlers. The shell carries no
 * data: the operator signs in with an allowlisted wallet (SIWE) and every
 * value is written with textContent.
 */
export function renderAdminPage(nonce: string): string {
  if (!/^[A-Za-z0-9+/=]+$/.test(nonce)) throw new Error('Invalid nonce');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Yourwei Operator Console</title>
<style nonce="${nonce}">${ADMIN_CSS}</style>
</head>
<body>
<header class="bar">
  <strong class="brand">Operator Console</strong>
  <div class="tabs" role="tablist" aria-label="Sections">
    <button type="button" role="tab" id="tab-domains" aria-controls="panel-domains" aria-selected="true" tabindex="0">Domains</button>
    <button type="button" role="tab" id="tab-notifications" aria-controls="panel-notifications" aria-selected="false" tabindex="-1">Notifications</button>
    <button type="button" role="tab" id="tab-ops" aria-controls="panel-ops" aria-selected="false" tabindex="-1">Ops</button>
  </div>
  <span class="spacer"></span>
  <span id="who" class="who"></span>
  <button id="signIn" type="button" class="primary">Sign in with wallet</button>
  <button id="signOut" type="button" hidden>Sign out</button>
</header>
<p id="status" class="status" role="status" aria-live="polite">Sign in with an operator wallet.</p>
<main>
  <section id="panel-domains" role="tabpanel" aria-labelledby="tab-domains" tabindex="0">
    <div class="toolbar">
      <label>Store ID <input id="storeId" maxlength="64" autocomplete="off" placeholder="all stores"></label>
      <label>Show <select id="domainFilter">
        <option value="all">All</option>
        <option value="problem">Misconfigured or error</option>
        <option value="misconfigured">Misconfigured</option>
        <option value="error">Error</option>
        <option value="active">Active</option>
        <option value="pending_dns">DNS pending</option>
        <option value="dns_verified">DNS verified</option>
        <option value="issuing_cert">Issuing certificate</option>
      </select></label>
      <button id="loadDomains" type="button" class="primary">Load domains</button>
    </div>
    <div class="table-wrap">
      <table id="domains" hidden>
        <caption class="sr">Custom domains</caption>
        <thead><tr><th scope="col">Domain</th><th scope="col">Store</th><th scope="col">Status</th><th scope="col">Last check</th><th scope="col">SSL</th><th scope="col">Primary</th><th scope="col">Canonical</th><th scope="col">Actions</th></tr></thead>
        <tbody></tbody>
      </table>
    </div>
    <p id="domainsEmpty" class="hint" hidden>No domains match.</p>
    <section id="detail" class="detail" hidden aria-live="polite">
      <h2 id="detailTitle"></h2>
      <ul id="diagnostics" class="diag"></ul>
    </section>
  </section>

  <section id="panel-notifications" role="tabpanel" aria-labelledby="tab-notifications" tabindex="0" hidden>
    <div class="toolbar">
      <label>Status <select id="outboxStatus">
        <option value="all">All</option>
        <option value="pending">Pending</option>
        <option value="sending">Sending</option>
        <option value="sent">Sent</option>
        <option value="dead">Dead letters</option>
      </select></label>
      <button id="loadOutbox" type="button" class="primary">Load notifications</button>
    </div>
    <p id="outboxCounts" class="counts"></p>
    <div class="table-wrap">
      <table id="outbox" hidden>
        <caption class="sr">Notification outbox</caption>
        <thead><tr><th scope="col">ID</th><th scope="col">Template</th><th scope="col">Recipient</th><th scope="col">Status</th><th scope="col">Attempts</th><th scope="col">Created</th><th scope="col">Next / sent</th><th scope="col">Last error</th><th scope="col">Action</th></tr></thead>
        <tbody></tbody>
      </table>
    </div>
    <p id="outboxEmpty" class="hint" hidden>No notifications match.</p>
  </section>

  <section id="panel-ops" role="tabpanel" aria-labelledby="tab-ops" tabindex="0" hidden>
    <div class="toolbar"><button id="loadOps" type="button" class="primary">Refresh ops status</button></div>
    <div id="opsCards" class="cards"></div>
    <div class="table-wrap">
      <table id="opsJobs" hidden>
        <caption class="sr">Ops-worker jobs</caption>
        <thead><tr><th scope="col">Job</th><th scope="col">Every</th><th scope="col">Last success</th><th scope="col">Last outcome</th><th scope="col">Freshness</th></tr></thead>
        <tbody></tbody>
      </table>
    </div>
    <ul id="opsErrors" class="diag"></ul>
  </section>
</main>
<script nonce="${nonce}">${ADMIN_JS}</script>
</body>
</html>`;
}

const ADMIN_CSS = `
:root{--bg:#f6f7f9;--panel:#fff;--text:#1b1f24;--muted:#5b6470;--line:#d9dde3;--accent:#2f5bea;--ok:#0f7b3f;--warn:#a15c00;--info:#1d5fa8;--bad:#b42318;color-scheme:light dark}
@media (prefers-color-scheme:dark){:root{--bg:#111418;--panel:#1a1e24;--text:#e8ebef;--muted:#9aa3ad;--line:#2c323a;--accent:#7f9cff;--ok:#5fd08e;--warn:#f0b35a;--info:#7fb6ff;--bad:#ff7b72}}
*{box-sizing:border-box}
body{margin:0;font:14px/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:var(--bg);color:var(--text)}
.bar{display:flex;flex-wrap:wrap;gap:10px;align-items:center;padding:10px 16px;background:var(--panel);border-bottom:1px solid var(--line)}
.tabs{display:flex;gap:4px;flex-wrap:wrap}
.tabs [role=tab]{border-color:transparent}
.tabs [role=tab][aria-selected=true]{background:var(--accent);border-color:var(--accent);color:#fff}
.spacer{flex:1}
.who{color:var(--muted);font-family:ui-monospace,Consolas,monospace;font-size:12px;overflow-wrap:anywhere}
label{display:inline-flex;gap:6px;align-items:center;color:var(--muted)}
input,select{font:inherit;color:var(--text);background:var(--bg);border:1px solid var(--line);border-radius:6px;padding:5px 8px;max-width:100%}
button{font:inherit;cursor:pointer;border:1px solid var(--line);background:var(--panel);color:var(--text);border-radius:6px;padding:4px 10px;min-height:32px}
button:disabled{opacity:.5;cursor:not-allowed}
button.primary{background:var(--accent);border-color:var(--accent);color:#fff}
button.danger{color:var(--bad);border-color:var(--bad)}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.status{margin:0;padding:6px 16px;color:var(--muted)}
.status.err{color:var(--bad)}
main{padding:0 16px 16px}
.toolbar{display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin:8px 0}
.table-wrap{overflow-x:auto;background:var(--panel);border:1px solid var(--line);border-radius:8px}
table{border-collapse:collapse;width:100%}
th,td{padding:8px;border-bottom:1px solid var(--line);text-align:left;vertical-align:middle}
td .sub{display:block;color:var(--muted);font-size:12px;overflow-wrap:anywhere}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.badge{display:inline-block;border-radius:10px;padding:1px 9px;font-size:12px;border:1px solid currentColor;white-space:nowrap}
.b-active,.b-sent,.b-fresh{color:var(--ok)}
.b-dns-pending,.b-pending{color:var(--muted)}
.b-ssl-provisioning,.b-sending{color:var(--info)}
.b-misconfigured{color:var(--warn)}
.b-error,.b-dead,.b-stale{color:var(--bad)}
.ssl-warn{color:var(--warn)}
.ssl-bad,.bad{color:var(--bad)}
.actions{display:flex;gap:6px;flex-wrap:wrap}
.hint{color:var(--muted)}
.counts{color:var(--muted);margin:4px 0 8px}
.detail{margin-top:12px;background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:12px}
.detail h2{font-size:15px;margin:0 0 8px}
.diag{margin:8px 0 0;padding-left:18px}
.diag li.ok{color:var(--ok)}
.diag li.bad{color:var(--bad)}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px;margin-bottom:12px}
.card{background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:10px}
.card .k{display:block;color:var(--muted);font-size:12px}
.card .v{display:block;font-size:18px;font-weight:600}
.card.bad{border-color:var(--bad)}
.card.bad .v{color:var(--bad)}
@media (max-width:600px){
  .bar{padding:8px 12px}
  main{padding:0 12px 12px}
  .status{padding:6px 12px}
  .toolbar label{flex:1 1 100%;justify-content:space-between}
  .toolbar label input,.toolbar label select{flex:1;min-width:0}
  th,td{padding:6px;font-size:13px}
}
`;

const ADMIN_JS = `
(function () {
  'use strict';
  function $(id) { return document.getElementById(id); }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = String(text);
    return e;
  }
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); }
  function setStatus(msg, isErr) { var s = $('status'); s.textContent = msg; s.className = isErr ? 'status err' : 'status'; }
  function slug(s) { return String(s).toLowerCase().replace(/[^a-z]+/g, '-'); }
  function iso(ms) { return ms ? new Date(ms).toISOString().replace('T', ' ').slice(0, 16) + ' UTC' : '-'; }
  function ago(ms) {
    if (!ms) return 'never';
    var s = Math.round((Date.now() - ms) / 1000);
    if (s < 0) return 'in ' + dur(-s * 1000);
    return dur(s * 1000) + ' ago';
  }
  function dur(ms) {
    var s = Math.round(ms / 1000);
    if (s < 90) return s + 's';
    var m = Math.round(s / 60); if (m < 90) return m + ' min';
    var h = Math.round(m / 60); if (h < 48) return h + ' h';
    return Math.round(h / 24) + ' d';
  }
  function button(label, cls, onClick) {
    var b = el('button', cls || '', label);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  }

  function api(method, path, body) {
    var init = { method: method, headers: {}, credentials: 'same-origin' };
    if (body !== undefined) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); }
    return fetch(path, init).then(function (res) {
      return res.json().catch(function () { return null; }).then(function (data) {
        if (res.status === 401) showSignedOut();
        if (!res.ok) throw new Error((data && (data.message || data.error)) || ('HTTP ' + res.status));
        return data;
      });
    });
  }

  // ---- auth -------------------------------------------------------------
  function showSignedIn(address) {
    $('who').textContent = address;
    $('signIn').hidden = true; $('signOut').hidden = false;
  }
  function showSignedOut() {
    $('who').textContent = '';
    $('signIn').hidden = false; $('signOut').hidden = true;
  }
  function utf8Hex(s) {
    var bytes = new TextEncoder().encode(s), out = '0x';
    for (var i = 0; i < bytes.length; i++) out += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
    return out;
  }
  function signIn() {
    var eth = window.ethereum;
    if (!eth || typeof eth.request !== 'function') { setStatus('No browser wallet found (EIP-1193 window.ethereum).', true); return; }
    var address, message;
    setStatus('Waiting for the wallet...');
    eth.request({ method: 'eth_requestAccounts' }).then(function (accts) {
      if (!accts || !accts[0]) throw new Error('The wallet returned no account.');
      address = String(accts[0]);
      return eth.request({ method: 'eth_chainId' });
    }).then(function (cid) {
      return api('POST', '/auth/nonce', { address: address, chainId: parseInt(String(cid), 16) });
    }).then(function (d) {
      message = d.message;
      return eth.request({ method: 'personal_sign', params: [utf8Hex(message), address] });
    }).then(function (sig) {
      return api('POST', '/auth/verify', { message: message, signature: sig });
    }).then(function (d) {
      showSignedIn(d.address); setStatus('Signed in as operator ' + d.address + '.');
      loadActive();
    }).catch(function (e) { setStatus('Sign-in failed: ' + (e && e.message ? e.message : String(e)), true); });
  }
  $('signIn').addEventListener('click', signIn);
  $('signOut').addEventListener('click', function () {
    api('POST', '/auth/logout', {}).then(function () { showSignedOut(); setStatus('Signed out.'); })
      .catch(function (e) { setStatus(e.message, true); });
  });
  fetch('/auth/me', { credentials: 'same-origin' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
    if (d && d.operator) { showSignedIn(d.address); setStatus('Signed in as operator ' + d.address + '.'); loadActive(); }
    else if (d) { setStatus(d.address + ' is not an operator.', true); }
  }).catch(function () {});

  // ---- tabs (WAI-ARIA tabs pattern, automatic activation) ------------------
  var tabs = Array.prototype.slice.call(document.querySelectorAll('[role=tab]'));
  var active = 'domains';
  function selectTab(tab, focus) {
    tabs.forEach(function (t) {
      var on = t === tab;
      t.setAttribute('aria-selected', on ? 'true' : 'false');
      t.tabIndex = on ? 0 : -1;
      $(t.getAttribute('aria-controls')).hidden = !on;
    });
    if (focus) tab.focus();
    active = tab.id.replace('tab-', '');
    try { sessionStorage.setItem('yw-admin-tab', active); } catch (e) {}
    if (!$('signOut').hidden) loadActive();
  }
  tabs.forEach(function (t, i) {
    t.addEventListener('click', function () { selectTab(t, false); });
    t.addEventListener('keydown', function (ev) {
      var n = null;
      if (ev.key === 'ArrowRight') n = tabs[(i + 1) % tabs.length];
      else if (ev.key === 'ArrowLeft') n = tabs[(i - 1 + tabs.length) % tabs.length];
      else if (ev.key === 'Home') n = tabs[0];
      else if (ev.key === 'End') n = tabs[tabs.length - 1];
      if (n) { ev.preventDefault(); selectTab(n, true); }
    });
  });
  try {
    var saved = sessionStorage.getItem('yw-admin-tab');
    var st = saved && $('tab-' + saved);
    if (st) { tabs.forEach(function (t) { var on = t === st; t.setAttribute('aria-selected', on ? 'true' : 'false'); t.tabIndex = on ? 0 : -1; $(t.getAttribute('aria-controls')).hidden = !on; }); active = saved; }
  } catch (e) {}
  function loadActive() {
    if (active === 'domains') loadDomains();
    else if (active === 'notifications') loadOutbox();
    else loadOps();
  }

  // ---- domains ------------------------------------------------------------
  function dpath(r) { return '/api/stores/' + encodeURIComponent(r.storeId) + '/domains/' + encodeURIComponent(r.domain); }
  function sslCell(row) {
    var td = el('td');
    if (row.sslDaysRemaining === null) { td.appendChild(el('span', 'hint', 'No certificate')); return td; }
    var d = row.sslDaysRemaining;
    td.appendChild(el('span', d < 0 ? 'ssl-bad' : d <= 14 ? 'ssl-warn' : '', d < 0 ? ('Expired ' + (-d) + ' days ago') : (d + ' days left')));
    if (row.certificateExpiresAt) td.appendChild(el('span', 'sub', 'Expires ' + new Date(row.certificateExpiresAt).toISOString().slice(0, 10)));
    return td;
  }
  function renderDomains(rows) {
    var table = $('domains'); var tb = table.querySelector('tbody'); clear(tb);
    table.hidden = rows.length === 0;
    $('domainsEmpty').hidden = rows.length !== 0;
    rows.forEach(function (r) {
      var tr = el('tr');
      var dom = el('td'); dom.appendChild(el('strong', '', r.domain));
      if (r.lastError) dom.appendChild(el('span', 'sub bad', r.lastError));
      tr.appendChild(dom);
      tr.appendChild(el('td', '', r.storeId));
      var st = el('td'); st.appendChild(el('span', 'badge b-' + slug(r.badge), r.badge)); tr.appendChild(st);
      var chk = el('td', '', ago(r.lastCheckedAt));
      if (r.lastCheckedAt) chk.appendChild(el('span', 'sub', iso(r.lastCheckedAt)));
      tr.appendChild(chk);
      tr.appendChild(sslCell(r));
      var pr = el('td');
      if (r.primary) pr.appendChild(el('span', 'badge b-active', 'Primary'));
      else pr.appendChild(button('Make primary', '', function () { act('POST', dpath(r) + '/primary', undefined, r.domain + ' is now primary.'); }));
      tr.appendChild(pr);
      var can = el('td');
      can.appendChild(el('span', '', r.canonicalHost));
      can.appendChild(el('span', 'sub', r.canonicalWww ? 'www preferred' : 'bare preferred'));
      can.appendChild(button(r.canonicalWww ? 'Use bare' : 'Use www', '', function () {
        act('PUT', dpath(r) + '/canonical', { www: !r.canonicalWww }, 'Canonical host updated.');
      }));
      tr.appendChild(can);
      var actions = el('td'); var wrap = el('div', 'actions');
      wrap.appendChild(button('Re-verify', '', function () { verify(r); }));
      wrap.appendChild(button('Remove', 'danger', function () {
        if (window.confirm('Remove ' + r.domain + ' from store ' + r.storeId + '? Traffic to it stops immediately.')) {
          act('DELETE', dpath(r), undefined, r.domain + ' removed.');
        }
      }));
      actions.appendChild(wrap); tr.appendChild(actions);
      tb.appendChild(tr);
    });
  }
  function loadDomains() {
    var storeId = $('storeId').value.trim();
    var f = encodeURIComponent($('domainFilter').value);
    var path = storeId ? '/api/stores/' + encodeURIComponent(storeId) + '/domains?status=' + f : '/api/domains?status=' + f;
    return api('GET', path).then(function (d) {
      renderDomains(d.domains);
      setStatus('Loaded ' + d.domains.length + ' domain(s)' + (d.truncated ? ' (first ' + d.domains.length + ' of ' + d.total + ')' : '') + '.');
    }).catch(function (e) { setStatus(e.message, true); });
  }
  function act(method, path, body, okMsg) {
    api(method, path, body).then(function () { return loadDomains(); }).then(function () { setStatus(okMsg); })
      .catch(function (e) { setStatus(e.message, true); });
  }
  function verify(r) {
    setStatus('Checking DNS for ' + r.domain + '...');
    api('POST', dpath(r) + '/verify').then(function (d) {
      $('detail').hidden = false;
      $('detailTitle').textContent = r.domain + ': ' + d.domain.badge;
      var ul = $('diagnostics'); clear(ul);
      d.records.forEach(function (rec) {
        ul.appendChild(el('li', rec.state === 'detected' ? 'ok' : '', rec.type + ' ' + rec.host + ' -> ' + rec.state));
      });
      d.diagnostics.forEach(function (m) { ul.appendChild(el('li', '', m)); });
      return loadDomains().then(function () { setStatus(d.verified ? r.domain + ' DNS verified.' : r.domain + ' DNS not verified yet.', !d.verified); });
    }).catch(function (e) { setStatus(e.message, true); });
  }
  $('loadDomains').addEventListener('click', function () { $('detail').hidden = true; loadDomains(); });
  $('storeId').addEventListener('keydown', function (ev) { if (ev.key === 'Enter') loadDomains(); });

  // ---- notifications ------------------------------------------------------
  function loadOutbox() {
    var s = encodeURIComponent($('outboxStatus').value);
    return api('GET', '/api/notifications?status=' + s + '&limit=200').then(function (d) {
      var c = d.counts;
      $('outboxCounts').textContent = 'Pending ' + c.pending + ' · Sending ' + c.sending + ' · Sent ' + c.sent + ' · Dead ' + c.dead + ' · max attempts ' + d.maxAttempts;
      var table = $('outbox'); var tb = table.querySelector('tbody'); clear(tb);
      table.hidden = d.rows.length === 0; $('outboxEmpty').hidden = d.rows.length !== 0;
      d.rows.forEach(function (r) {
        var tr = el('tr');
        tr.appendChild(el('td', '', r.id));
        tr.appendChild(el('td', '', r.template));
        tr.appendChild(el('td', '', r.recipient));
        var st = el('td'); st.appendChild(el('span', 'badge b-' + slug(r.status), r.status)); tr.appendChild(st);
        tr.appendChild(el('td', '', r.attempts));
        tr.appendChild(el('td', '', iso(r.createdAt)));
        tr.appendChild(el('td', '', r.status === 'sent' ? iso(r.sentAt) : r.status === 'dead' ? '-' : ago(r.nextAttemptAt)));
        tr.appendChild(el('td', r.lastError ? 'bad' : '', r.lastError || ''));
        var a = el('td');
        if (r.status === 'dead') a.appendChild(button('Requeue', '', function () {
          api('POST', '/api/notifications/' + encodeURIComponent(r.id) + '/requeue', {}).then(function () { return loadOutbox(); })
            .then(function () { setStatus('Notification ' + r.id + ' requeued.'); }).catch(function (e) { setStatus(e.message, true); });
        }));
        tr.appendChild(a);
        tb.appendChild(tr);
      });
      setStatus('Loaded ' + d.rows.length + ' notification(s).');
    }).catch(function (e) { setStatus(e.message, true); });
  }
  $('loadOutbox').addEventListener('click', loadOutbox);

  // ---- ops ----------------------------------------------------------------
  function card(k, v, bad) {
    var c = el('div', bad ? 'card bad' : 'card');
    c.appendChild(el('span', 'k', k)); c.appendChild(el('span', 'v', v));
    return c;
  }
  function loadOps() {
    return api('GET', '/api/ops/status').then(function (d) {
      var cards = $('opsCards'); clear(cards);
      var errs = $('opsErrors'); clear(errs);
      (d.errors || []).forEach(function (m) { errs.appendChild(el('li', 'bad', m)); });
      var table = $('opsJobs'); var tb = table.querySelector('tbody'); clear(tb);
      if (!d.configured) { table.hidden = true; cards.appendChild(card('Ops worker', 'Not configured', true)); setStatus('Ops worker is not configured.', true); return; }
      cards.appendChild(card('Ops worker', d.reachable ? (d.health ? d.health.status : 'metrics only') : 'Unreachable', !d.reachable || !d.health || d.health.httpStatus !== 200));
      cards.appendChild(card('Cert min days left', d.certMinDaysRemaining === null ? 'unknown' : d.certMinDaysRemaining, d.certMinDaysRemaining === null || d.certWarn));
      cards.appendChild(card('Last backup', ago(d.backup.lastSuccessAt), d.backup.stale));
      cards.appendChild(card('Dead letters', d.deadLetters === null ? 'unknown' : d.deadLetters, d.deadLetters === null || d.deadLetters > 0));
      table.hidden = d.jobs.length === 0;
      d.jobs.forEach(function (j) {
        var tr = el('tr');
        tr.appendChild(el('td', '', j.name));
        tr.appendChild(el('td', '', dur(j.intervalMs)));
        var ls = el('td', '', ago(j.lastSuccessAt)); if (j.lastSuccessAt) ls.appendChild(el('span', 'sub', iso(j.lastSuccessAt))); tr.appendChild(ls);
        var oc = el('td', '', (j.running ? 'running · ' : '') + (j.lastOutcome || '-'));
        if (j.lastError) oc.appendChild(el('span', 'sub bad', j.lastError));
        tr.appendChild(oc);
        var fr = el('td'); fr.appendChild(el('span', 'badge ' + (j.stale ? 'b-stale' : 'b-fresh'), j.stale ? 'Stale' : 'Fresh')); tr.appendChild(fr);
        tb.appendChild(tr);
      });
      setStatus('Ops status checked ' + iso(d.checkedAt) + '.');
    }).catch(function (e) { setStatus(e.message, true); });
  }
  $('loadOps').addEventListener('click', loadOps);
})();
`;
