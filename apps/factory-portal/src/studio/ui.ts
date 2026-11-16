/**
 * Builder Studio shell (docs/SWARM_CONTRACTS.md section 9, UI half).
 *
 * Fully self-contained: no CDN, font, analytics or tracker loads. The only
 * dynamic value interpolated server-side is the CSP nonce. Every merchant- or
 * server-supplied string is written client-side with textContent / value,
 * never innerHTML.
 *
 * The client code lives in ./ui/*.ts as TypeScript (unit-tested) and is
 * serialised into ONE nonce'd inline script with Function.prototype.toString()
 * (same technique as site-builder's client_runtime.ts):
 *   - ui/logic.ts       pure helpers shipped as `lib.*`
 *   - ui/app_*.ts       DOM installers sharing one app object `A`
 */
import { STUDIO_CSS } from './ui/styles.js';
import { STUDIO_BODY } from './ui/markup.js';
import { buildUiLibSource } from './ui/logic.js';
import { installCore } from './ui/app_core.js';
import { installAuth } from './ui/app_auth.js';
import { installEmailAuth } from './ui/app_email_auth.js';
import { installEditor } from './ui/app_editor.js';
import { installInspector } from './ui/app_inspector.js';
import { installSettings } from './ui/app_settings.js';
import { installPublish } from './ui/app_publish.js';

/** Installers in dependency order; each only defines functions on `A`. */
export const STUDIO_INSTALLERS = [installCore, installAuth, installEmailAuth, installEditor, installInspector, installSettings, installPublish] as const;

let cachedScript: string | null = null;

/** The studio's inline script body (without the <script> tag). Deterministic, so cached. */
export function buildStudioScript(): string {
  if (cachedScript) return cachedScript;
  const src =
    '(function(){"use strict";\n' +
    buildUiLibSource() +
    '\nvar installers=[' + STUDIO_INSTALLERS.map((f) => '(' + f.toString() + ')').join(',\n') + '];\n' +
    'function start(){var A={};for(var i=0;i<installers.length;i++){installers[i](A,lib,window);}A.boot();}\n' +
    'if(document.readyState==="loading"){document.addEventListener("DOMContentLoaded",start);}else{start();}\n})();';
  if (/<\/script/i.test(src) || src.indexOf('<!--') >= 0) {
    throw new Error('studio script contains a sequence that would break out of <script>');
  }
  cachedScript = src;
  return src;
}

export function renderStudioPage(nonce: string): string {
  if (!/^[A-Za-z0-9+/=]+$/.test(nonce)) throw new Error('Invalid nonce');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta name="color-scheme" content="light dark">
<title>Yourwei Studio</title>
<style nonce="${nonce}">${STUDIO_CSS}</style>
</head>
<body>
${STUDIO_BODY}
<script nonce="${nonce}">${buildStudioScript()}</script>
</body>
</html>`;
}
