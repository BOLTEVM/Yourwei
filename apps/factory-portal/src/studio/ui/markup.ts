/**
 * Static studio markup. Contains NO data: every merchant- or server-supplied
 * string is written client-side with textContent / value. Controls are wired
 * with `data-action` (delegated in app_core) and never with inline handlers.
 */
export const STUDIO_BODY = `
<a class="skip" href="#main">Skip to the editor</a>
<header class="topbar">
  <span class="brand">Yourwei Studio</span>
  <button type="button" id="storeSwitch" class="ghost" data-action="open-picker" hidden aria-label="Switch store"><span id="storeSwitchName"></span></button>
  <span id="saveState" class="save" hidden></span>
  <span class="spacer"></span>
  <div id="editTools" class="tools" hidden>
    <button type="button" id="btnUndo" data-action="undo" aria-keyshortcuts="Control+Z Meta+Z" disabled>Undo</button>
    <button type="button" id="btnRedo" data-action="redo" aria-keyshortcuts="Control+Shift+Z Meta+Shift+Z Control+Y" disabled>Redo</button>
    <button type="button" id="btnPublish" class="primary" data-action="open-publish">Publish</button>
  </div>
  <div id="account" class="account" hidden>
    <span id="acctAddr"></span>
    <button type="button" class="ghost" data-action="sign-out">Sign out</button>
  </div>
</header>
<div id="live" class="sr-only" role="status" aria-live="polite" aria-atomic="true"></div>
<div id="alertLive" class="sr-only" role="alert" aria-atomic="true"></div>
<div id="toast" class="toast" aria-hidden="true" hidden></div>
<main id="main" tabindex="-1">
  <section id="screenSignin" class="screen" aria-labelledby="signinTitle" hidden>
    <div class="card narrow">
      <h1 id="signinTitle">Sign in to your store</h1>
      <p id="signinLead">Sign in with your crypto wallet. Signing a message is free and does not send a transaction.</p>
      <div id="signinState" class="notice" hidden></div>
      <div class="row">
        <button type="button" id="btnConnect" class="primary big" data-action="connect-wallet">Connect wallet</button>
      </div>
      <div id="emailSignin" hidden>
        <p class="divider"><span>or continue with email</span></p>
        <div id="emailState" class="notice" role="status" hidden></div>
        <form id="emailForm" novalidate>
          <label for="emailAddr">Email address</label>
          <input id="emailAddr" type="email" autocomplete="email" inputmode="email" maxlength="254" required>
          <div class="row"><button type="submit" id="btnEmailSend" class="big">Email me a code</button></div>
        </form>
        <form id="codeForm" novalidate hidden>
          <p class="muted">Code sent to <strong id="codeSentTo"></strong></p>
          <label for="emailCode">6-digit code</label>
          <input id="emailCode" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]*" maxlength="6" required>
          <div class="row">
            <button type="submit" id="btnEmailVerify" class="primary big">Sign in</button>
            <button type="button" class="ghost" data-action="email-restart">Use a different email</button>
          </div>
        </form>
        <p class="muted small">Email sign-in is provided by Privy. First-time sign-in creates a secure account wallet that identifies you as the store owner; it never spends funds on its own.</p>
      </div>
    </div>
  </section>

  <section id="screenPicker" class="screen" aria-labelledby="pickerTitle" hidden>
    <div class="card">
      <h1 id="pickerTitle">Your stores</h1>
      <p id="storeEmpty" class="muted" hidden>You don't have a store yet. Create your first one below.</p>
      <ul id="storeList" class="store-list"></ul>
    </div>
    <form id="createForm" class="card" novalidate aria-labelledby="createTitle">
      <h2 id="createTitle">Create a new store</h2>
      <div class="field">
        <label for="newName">Store name</label>
        <input id="newName" name="storeName" maxlength="120" autocomplete="organization" required aria-describedby="newNameErr">
        <p id="newNameErr" class="err" hidden></p>
      </div>
      <div class="field">
        <label for="newId">Store ID</label>
        <input id="newId" name="storeId" maxlength="64" autocomplete="off" spellcheck="false" required aria-describedby="newIdHelp newIdErr">
        <p id="newIdHelp" class="help">Letters, numbers, dashes and underscores. It can't be changed later.</p>
        <p id="newIdErr" class="err" hidden></p>
      </div>
      <fieldset>
        <legend>Pick a starting design</legend>
        <p id="templateLoading" class="muted">Loading designs...</p>
        <div id="templateList" class="tpl-grid"></div>
      </fieldset>
      <p id="createError" class="error" role="alert" hidden></p>
      <div class="row"><button type="submit" id="btnCreate" class="primary">Create store</button></div>
    </form>
  </section>

  <section id="screenEditor" class="editor" data-view="edit" aria-label="Store editor" hidden>
    <div class="mtabs" role="group" aria-label="Editor view">
      <button type="button" data-action="mobile-view" data-view="edit" aria-pressed="true">Edit</button>
      <button type="button" data-action="mobile-view" data-view="preview" aria-pressed="false">Preview</button>
      <button type="button" data-action="mobile-view" data-view="inspect" aria-pressed="false">Details</button>
    </div>
    <div class="col left" id="colLeft">
      <div class="ltabs" role="tablist" aria-label="What to edit">
        <button type="button" role="tab" id="tab-pages" aria-controls="leftBody" aria-selected="true" data-action="left-tab" data-tab="pages">Pages</button>
        <button type="button" role="tab" id="tab-products" aria-controls="leftBody" aria-selected="false" tabindex="-1" data-action="left-tab" data-tab="products">Products</button>
        <button type="button" role="tab" id="tab-services" aria-controls="leftBody" aria-selected="false" tabindex="-1" data-action="left-tab" data-tab="services">Services</button>
        <button type="button" role="tab" id="tab-settings" aria-controls="leftBody" aria-selected="false" tabindex="-1" data-action="left-tab" data-tab="settings">Settings</button>
      </div>
      <div id="roBanner" class="notice warn ro-banner" hidden>You have view-only access to this store.</div>
      <div id="leftBody" class="lbody" role="tabpanel" aria-labelledby="tab-pages" tabindex="-1"></div>
    </div>
    <div class="col center" id="colCenter">
      <div class="ptools">
        <strong id="previewLabel">Preview</strong>
        <span class="spacer"></span>
        <div class="seg" role="group" aria-label="Preview width">
          <button type="button" data-action="device" data-device="desktop" aria-pressed="true">Desktop</button>
          <button type="button" data-action="device" data-device="tablet" aria-pressed="false">Tablet</button>
          <button type="button" data-action="device" data-device="mobile" aria-pressed="false">Phone</button>
        </div>
        <button type="button" data-action="refresh-preview">Refresh</button>
      </div>
      <p id="previewMsg" class="notice" hidden></p>
      <div class="frame-wrap">
        <iframe id="preview" title="Store preview (click text to edit it)" sandbox="allow-scripts" referrerpolicy="no-referrer"></iframe>
      </div>
    </div>
    <div class="col right" id="colRight">
      <section class="card" aria-labelledby="checkTitle">
        <details id="checkDetails" open>
          <summary><span id="checkTitle">Setup checklist</span> <span id="checkCount" class="muted"></span></summary>
          <ol id="checkList" class="checklist"></ol>
        </details>
      </section>
      <section id="inspector" aria-labelledby="inspTitle">
        <h2 id="inspTitle" tabindex="-1">Details</h2>
        <div id="inspBody"><p class="muted">Select a section, product or service to edit it.</p></div>
      </section>
    </div>
  </section>
</main>

<dialog id="dlgBlocks" aria-labelledby="dlgBlocksTitle">
  <div class="dlg">
    <div class="dlg-head"><h2 id="dlgBlocksTitle">Add a section</h2><button type="button" class="ghost" data-action="close-dialog">Close</button></div>
    <div class="dlg-body">
      <label for="blockSearch">Search sections</label>
      <input id="blockSearch" type="search" autocomplete="off">
      <ul id="catalogList" class="catalog" aria-label="Sections you can add"></ul>
    </div>
  </div>
</dialog>

<dialog id="dlgMedia" class="wide" aria-labelledby="dlgMediaTitle">
  <div class="dlg">
    <div class="dlg-head"><h2 id="dlgMediaTitle">Media library</h2><button type="button" class="ghost" data-action="close-dialog">Close</button></div>
    <div class="dlg-body">
      <div id="dropZone" class="drop">
        <p>Drag an image here, or choose one.</p>
        <div class="field"><label for="mediaFile">Image file</label><input id="mediaFile" type="file" accept="image/jpeg,image/png,image/webp,image/gif"></div>
        <div class="field">
          <label for="mediaAlt">Describe the image (alt text)</label>
          <input id="mediaAlt" maxlength="300" autocomplete="off" aria-describedby="mediaAltHelp">
          <p id="mediaAltHelp" class="help">Required. Screen readers read this to people who can't see the image.</p>
        </div>
        <div class="row"><button type="button" class="primary" data-action="media-upload" id="btnUpload">Upload</button></div>
        <progress id="mediaProgress" max="100" value="0" hidden aria-label="Upload progress"></progress>
        <p id="mediaError" class="error" role="alert" hidden></p>
      </div>
      <p id="mediaStatus" class="muted"></p>
      <ul id="mediaGrid" class="media-grid" aria-label="Your images"></ul>
    </div>
  </div>
</dialog>

<dialog id="dlgPublish" class="wide" aria-labelledby="dlgPublishTitle">
  <div class="dlg">
    <div class="dlg-head"><h2 id="dlgPublishTitle">Publish</h2><button type="button" class="ghost" data-action="close-dialog">Close</button></div>
    <div class="dlg-body">
      <p id="lintStatus" class="muted">Checking your site...</p>
      <div id="lintErrorsWrap" hidden><h3>Fix before publishing</h3><ul id="lintErrors" class="issues err"></ul></div>
      <div id="lintWarningsWrap" hidden><h3>Worth checking</h3><ul id="lintWarnings" class="issues warn"></ul></div>
      <div class="field"><label for="publishNote">Note for this version (optional)</label><input id="publishNote" maxlength="200" autocomplete="off"></div>
      <div id="publishResult" class="notice ok" hidden></div>
      <div class="row"><button type="button" id="btnDoPublish" class="primary" data-action="publish" disabled>Publish now</button><button type="button" data-action="relint">Check again</button></div>
      <h3>Version history</h3>
      <p id="versionsStatus" class="muted"></p>
      <ul id="versionList" class="versions"></ul>
    </div>
  </div>
</dialog>

<dialog id="dlgConfirm" aria-labelledby="confirmTitle" aria-describedby="confirmText">
  <div class="dlg">
    <div class="dlg-head"><h2 id="confirmTitle">Are you sure?</h2></div>
    <div class="dlg-body"><p id="confirmText"></p></div>
    <div class="dlg-foot"><button type="button" data-action="confirm-no">Cancel</button><button type="button" id="confirmYes" class="primary" data-action="confirm-yes">Confirm</button></div>
  </div>
</dialog>

<dialog id="dlgConflict" aria-labelledby="conflictTitle" aria-describedby="conflictText">
  <div class="dlg">
    <div class="dlg-head"><h2 id="conflictTitle">Someone else changed this site</h2></div>
    <div class="dlg-body"><p id="conflictText">While you were editing, this site was saved from somewhere else (another person or another tab). Choose which version to keep.</p></div>
    <div class="dlg-foot"><button type="button" data-action="conflict-reload">Load their version (discard mine)</button><button type="button" class="primary" data-action="conflict-overwrite">Keep my version (overwrite theirs)</button></div>
  </div>
</dialog>

<dialog id="dlgLink" aria-labelledby="linkTitle">
  <form class="dlg" id="linkForm" novalidate>
    <div class="dlg-head"><h2 id="linkTitle">Add a link</h2></div>
    <div class="dlg-body">
      <div class="field"><label for="linkUrl">Link address</label><input id="linkUrl" type="url" maxlength="2048" autocomplete="off" aria-describedby="linkHelp linkErr"><p id="linkHelp" class="help">A full address (https://...), a page path like /about, or an email (mailto:you@example.com).</p><p id="linkErr" class="err" hidden></p></div>
    </div>
    <div class="dlg-foot"><button type="button" data-action="close-dialog">Cancel</button><button type="submit" class="primary">Add link</button></div>
  </form>
</dialog>
`;
