/**
 * Publish dialog (lint, publish, version history, rollback), the media
 * library dialog and the add-section catalogue loader. Serialised into the
 * page: SELF-CONTAINED.
 */
import type { UiLib } from './logic.js';

export function installPublish(A: any, lib: UiLib, win: Window): void {
  var XHR = (win as any).XMLHttpRequest;
  /* ---------------- block catalogue (GET /api/catalog) ---------------- */
  A.catalog = [];
  A.typeNames = {};
  A.loadCatalog = function (): void {
    if (A.catalog.length) return;
    A.api('GET', '/api/catalog').then(function (r: any) {
      if (r.status !== 200 || !r.data || !Array.isArray(r.data.blocks)) return;
      r.data.blocks.forEach(function (b: any) {
        if (!b || typeof b.type !== 'string') return;
        A.typeNames[b.type] = b.name;
        if (b.addable === false || b.type === 'HEADER' || b.type === 'FOOTER') return;
        A.catalog.push({
          type: b.type, name: String(b.name || b.type), description: String(b.description || ''),
          block: {
            id: '', type: b.type, order: 0, visible: true,
            visibility: { desktop: true, tablet: true, mobile: true }, styles: {},
            props: b.defaultProps && typeof b.defaultProps === 'object' ? b.defaultProps : {},
          },
        });
      });
      if (A.s.draft) A.renderLeft(true);
    });
  };

  /* ---------------- publish ---------------- */
  function issueList(ul: any, issues: any[]): void {
    A.clear(ul);
    issues.forEach(function (iss: any) {
      var li = A.el('li');
      li.appendChild(A.el('span', { class: 'msg' }, iss.message));
      var target = lib.lintTarget(iss, A.s.draft);
      li.appendChild(A.button('Fix', { cls: 'icon', aria: 'Fix: ' + iss.message }, function () {
        A.closeDialog(A.$('dlgPublish'));
        A.navigate(target);
      }));
      ul.appendChild(li);
    });
  }
  function renderIssues(issues: any): void {
    var g = lib.groupIssues(issues);
    issueList(A.$('lintErrors'), g.errors);
    issueList(A.$('lintWarnings'), g.warnings);
    A.$('lintErrorsWrap').hidden = g.errors.length === 0;
    A.$('lintWarningsWrap').hidden = g.warnings.length === 0;
    var st = A.$('lintStatus');
    if (g.errors.length) {
      st.className = 'notice bad';
      st.textContent = g.errors.length + (g.errors.length === 1 ? ' problem needs' : ' problems need') + ' fixing before you can publish.';
    } else {
      st.className = 'notice ok';
      st.textContent = 'Ready to publish.' + (g.warnings.length ? ' ' + g.warnings.length + ' suggestion' + (g.warnings.length === 1 ? '' : 's') + ' below.' : '');
    }
    A.$('btnDoPublish').disabled = g.errors.length > 0 || !lib.roleCan(A.s.store && A.s.store.role, 'publish');
  }
  function lint(): void {
    var st = A.$('lintStatus');
    st.className = 'muted';
    st.textContent = A.s.dirty ? 'Saving your changes, then checking your site...' : 'Checking your site...';
    A.$('btnDoPublish').disabled = true;
    A.runLint().then(function (r: any) {
      if (!r || r.status !== 200) {
        st.className = 'notice bad';
        st.textContent = A.s.dirty ? 'Your latest changes are not saved yet, so the site cannot be checked. ' + (A.s.saveState === 'offline' ? 'You are offline.' : '') : A.errText(r || { status: 0, data: null }, "Couldn't check your site.");
        return;
      }
      renderIssues(A.s.issues);
    });
  }
  A.openPublish = function (): void {
    if (!A.s.store) return;
    A.$('publishResult').hidden = true;
    A.$('publishNote').value = '';
    A.$('lintErrorsWrap').hidden = true;
    A.$('lintWarningsWrap').hidden = true;
    A.openDialog(A.$('dlgPublish'), A.$('dlgPublish').querySelector('[data-action="close-dialog"]'));
    lint();
    loadVersions();
  };
  A.on('open-publish', function () { A.openPublish(); });
  A.on('relint', function () { lint(); });
  A.on('publish', function () {
    var btn = A.$('btnDoPublish');
    btn.disabled = true;
    btn.textContent = 'Publishing...';
    var note = A.$('publishNote').value.trim();
    A.saveNow().then(function (saved: boolean) {
      if (!saved) throw { studio: 'Your latest changes could not be saved, so nothing was published.' };
      return A.api('POST', A.storePath('/publish'), note ? { note: note } : {});
    }).then(function (r: any) {
      btn.textContent = 'Publish now';
      if (r.status === 422 && r.data && Array.isArray(r.data.issues)) {
        A.s.issues = r.data.issues;
        renderIssues(r.data.issues);
        A.toast('Publishing is blocked until the problems listed are fixed.', 'bad');
        return;
      }
      if (r.status !== 200 || !r.data || r.data.ok !== true) {
        btn.disabled = false;
        A.toast(A.errText(r, 'Publishing failed. Try again.'), 'bad');
        return;
      }
      A.s.published = true;
      btn.disabled = false;
      var res = A.$('publishResult');
      A.clear(res);
      res.appendChild(A.el('p', null, 'Published version ' + r.data.version + '.'));
      var urls = lib.liveUrls(A.s.domains);
      if (urls.length) {
        res.appendChild(A.el('p', null, 'Live at:'));
        var ul = A.el('ul');
        urls.forEach(function (u: string) {
          var li = A.el('li');
          li.appendChild(A.el('a', { href: u, target: '_blank', rel: 'noopener noreferrer' }, u));
          ul.appendChild(li);
        });
        res.appendChild(ul);
      } else {
        res.appendChild(A.el('p', null, 'Connect a domain in Settings > Domains so customers can visit it.'));
      }
      res.hidden = false;
      A.announce('Published version ' + r.data.version + '.');
      A.renderChecklist();
      loadVersions();
    }).catch(function (e: any) {
      btn.textContent = 'Publish now';
      btn.disabled = false;
      A.toast(e && e.studio ? e.studio : 'Publishing failed. Try again.', 'bad');
    });
  });

  function fmt(ms: unknown): string {
    if (typeof ms !== 'number') return '';
    try { return new Date(ms).toLocaleString(); } catch (e) { return String(ms); }
  }
  function loadVersions(): void {
    var st = A.$('versionsStatus');
    var ul = A.$('versionList');
    st.textContent = 'Loading...';
    A.api('GET', A.storePath('/versions')).then(function (r: any) {
      A.clear(ul);
      if (r.status !== 200 || !r.data || !Array.isArray(r.data.versions)) { st.textContent = A.errText(r, "Couldn't load the version history."); return; }
      A.s.versions = r.data.versions;
      A.s.live = typeof r.data.live === 'number' ? r.data.live : (r.data.versions[0] ? r.data.versions[0].version : null);
      A.s.published = r.data.versions.length > 0;
      st.textContent = r.data.versions.length ? '' : 'Nothing published yet.';
      r.data.versions.forEach(function (v: any) {
        var li = A.el('li');
        li.appendChild(A.el('strong', null, 'Version ' + v.version));
        if (v.version === A.s.live) li.appendChild(A.el('span', { class: 'badge ok' }, 'Live'));
        li.appendChild(A.el('span', { class: 'muted' }, fmt(v.publishedAt) + (v.publishedBy ? ' by ' + lib.shortAddress(v.publishedBy) : '')));
        if (v.note) li.appendChild(A.el('span', null, '"' + v.note + '"'));
        if (v.version !== A.s.live) {
          li.appendChild(A.button('Roll back', { aria: 'Roll back to version ' + v.version, disabled: !lib.roleCan(A.s.store.role, 'publish') }, function () { rollback(v.version); }));
        }
        ul.appendChild(li);
      });
    });
  }
  function rollback(version: number): void {
    A.confirm('Make version ' + version + ' live again? Your current draft is replaced by that version, and unpublished edits are lost (undo history is cleared).', 'Roll back', true).then(function (ok: boolean) {
      if (!ok) return;
      A.api('POST', A.storePath('/rollback'), { version: version }).then(function (r: any) {
        if (r.status !== 200 || !r.data) { A.toast(A.errText(r, 'Rollback failed.'), 'bad'); return; }
        if (r.data.draft && typeof r.data.revision === 'number') {
          A.s.draft = r.data.draft;
          A.s.revision = r.data.revision;
          A.s.dirty = false;
          A.s.history = lib.historyCreate(100);
          A.s.sel = null;
          A.s.pageSlug = 'home';
          A.setSaveState('saved');
          A.render();
          A.refreshPreview();
        }
        A.announce('Version ' + version + ' is live again as version ' + r.data.version + '.');
        A.toast('Rolled back: version ' + version + ' is live again.');
        loadVersions();
        lint();
      });
    });
  }

  /* ---------------- media library ---------------- */
  var pickCb: any = null;
  var mediaItems: any[] = [];
  A.openMedia = function (onPick?: (m: any) => void): void {
    pickCb = onPick || null;
    A.$('dlgMediaTitle').textContent = onPick ? 'Choose an image' : 'Media library';
    A.$('mediaError').hidden = true;
    A.$('mediaProgress').hidden = true;
    A.$('dlgMedia').onCloseHook = function () { pickCb = null; };
    A.openDialog(A.$('dlgMedia'), A.$('mediaFile'));
    loadMedia();
  };
  function loadMedia(): void {
    var st = A.$('mediaStatus');
    st.textContent = 'Loading your images...';
    A.api('GET', A.storePath('/media')).then(function (r: any) {
      if (r.status !== 200 || !r.data || !Array.isArray(r.data.media)) { st.textContent = lib.mediaErrorMessage(r.data && r.data.code, A.errText(r, "Couldn't load your images.")); return; }
      mediaItems = r.data.media;
      drawMedia();
    });
  }
  function drawMedia(): void {
    var ul = A.$('mediaGrid');
    A.clear(ul);
    A.$('mediaStatus').textContent = mediaItems.length ? mediaItems.length + ' image' + (mediaItems.length === 1 ? '' : 's') : 'No images yet. Upload your first one above.';
    mediaItems.forEach(function (m: any) {
      var li = A.el('li');
      li.appendChild(A.thumb(m.url, m.alt));
      li.appendChild(A.el('span', { class: 'alt' }, m.alt || '(no description)'));
      var meta = [m.width && m.height ? m.width + ' x ' + m.height : '', lib.formatBytes(m.bytes)].filter(Boolean).join(' · ');
      if (meta) li.appendChild(A.el('span', { class: 'alt' }, meta));
      var row = A.el('div', { class: 'row' });
      if (pickCb) {
        row.appendChild(A.button('Use this', { cls: 'primary', aria: 'Use image: ' + (m.alt || m.id) }, function () {
          var cb = pickCb;
          pickCb = null;
          A.closeDialog(A.$('dlgMedia'));
          if (cb) cb(m);
        }));
      }
      row.appendChild(A.button('Delete', { cls: 'danger', aria: 'Delete image: ' + (m.alt || m.id), disabled: !A.canEdit() }, function () {
        A.confirm('Delete this image? Pages and products that use it will show a broken image until you choose another. This cannot be undone.', 'Delete image', true).then(function (ok: boolean) {
          if (!ok) return;
          A.api('DELETE', A.storePath('/media/' + encodeURIComponent(m.id))).then(function (r: any) {
            if (r.status !== 204 && r.status !== 200) { A.toast(lib.mediaErrorMessage(r.data && r.data.code, A.errText(r, "Couldn't delete that image.")), 'bad'); return; }
            mediaItems = mediaItems.filter(function (x: any) { return x.id !== m.id; });
            drawMedia();
            A.announce('Image deleted.');
          });
        });
      }));
      li.appendChild(row);
      ul.appendChild(li);
    });
  }
  function mediaErr(msg: string | null): void {
    var e = A.$('mediaError');
    e.textContent = msg || '';
    e.hidden = !msg;
  }
  var dropped: File | null = null;
  var zone = A.$('dropZone');
  zone.addEventListener('dragover', function (ev: any) { ev.preventDefault(); zone.classList.add('over'); });
  zone.addEventListener('dragleave', function () { zone.classList.remove('over'); });
  zone.addEventListener('drop', function (ev: any) {
    ev.preventDefault();
    zone.classList.remove('over');
    var f = ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files[0];
    if (!f) return;
    dropped = f;
    A.$('mediaFile').value = '';
    A.announce('Selected ' + f.name + '. Describe it, then press Upload.');
    A.$('mediaStatus').textContent = 'Selected: ' + f.name + ' (' + lib.formatBytes(f.size) + ')';
    A.$('mediaAlt').focus();
  });
  A.$('mediaFile').addEventListener('change', function () { dropped = null; mediaErr(null); });
  A.on('media-upload', function () {
    var input = A.$('mediaFile');
    var file = dropped || (input.files && input.files[0]);
    var alt = A.$('mediaAlt').value.trim();
    if (!file) { mediaErr('Choose an image file first.'); input.focus(); return; }
    if (!alt) { mediaErr(lib.mediaErrorMessage('alt_required')); A.$('mediaAlt').setAttribute('aria-invalid', 'true'); A.$('mediaAlt').focus(); return; }
    A.$('mediaAlt').setAttribute('aria-invalid', 'false');
    if (file.size > 10 * 1024 * 1024) { mediaErr(lib.mediaErrorMessage('too_large')); return; }
    mediaErr(null);
    var fd = new FormData();
    fd.append('file', file, file.name);
    fd.append('alt', alt);
    var prog = A.$('mediaProgress');
    prog.value = 0;
    prog.hidden = false;
    var btn = A.$('btnUpload');
    btn.disabled = true;
    var xhr = new XHR();
    xhr.open('POST', A.storePath('/media'));
    xhr.withCredentials = true;
    xhr.setRequestHeader('Accept', 'application/json');
    xhr.upload.addEventListener('progress', function (ev: any) {
      if (ev.lengthComputable) prog.value = Math.round((ev.loaded / ev.total) * 100);
    });
    xhr.addEventListener('load', function () {
      btn.disabled = false;
      prog.hidden = true;
      var data: any = null;
      try { data = JSON.parse(xhr.responseText); } catch (e) { data = null; }
      if (xhr.status === 401) { A.sessionEnded(); return; }
      if (xhr.status !== 201 && xhr.status !== 200 || !data || !data.media) {
        mediaErr(lib.mediaErrorMessage(data && data.code, data && typeof data.error === 'string' ? data.error : undefined));
        return;
      }
      mediaItems = [data.media].concat(mediaItems.filter(function (x: any) { return x.id !== data.media.id; }));
      dropped = null;
      input.value = '';
      A.$('mediaAlt').value = '';
      drawMedia();
      A.announce('Image uploaded.');
      if (pickCb) {
        var cb = pickCb;
        pickCb = null;
        A.closeDialog(A.$('dlgMedia'));
        cb(data.media);
      }
    });
    xhr.addEventListener('error', function () {
      btn.disabled = false;
      prog.hidden = true;
      mediaErr('The upload failed because the connection dropped. Check your connection and try again.');
    });
    xhr.send(fd);
  });
}
