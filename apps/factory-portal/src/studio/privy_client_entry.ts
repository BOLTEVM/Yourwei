/**
 * Browser entry for the studio's "Continue with email" onboarding, bundled by
 * privy_bundle.ts into one same-origin script (/assets/privy-login.js). The
 * studio CSP allows no third-party scripts, so Privy's SDK ships from us.
 *
 * Exposes window.YourweiPrivy:
 *   init(appId, clientId?)        idempotent; mounts Privy's hidden embedded-wallet iframe
 *   sendCode(email)
 *   loginWithCode(email, code)
 *   ensureEthereumWallet()        returns the user's embedded wallet address, creating one if needed
 *   getAccessToken()              short-lived ES256 JWT for POST /auth/privy
 *   logout()
 *
 * Nothing here signs transactions: the embedded wallet is the merchant's
 * account identity for store ownership. The app secret never reaches the browser.
 */
import Privy, { LocalStorage, getUserEmbeddedEthereumWallet } from '@privy-io/js-sdk-core';

type PrivyClient = InstanceType<typeof Privy>;

let client: PrivyClient | null = null;
let ready: Promise<PrivyClient> | null = null;

function mountProxy(p: PrivyClient): Promise<void> {
  return new Promise((resolve, reject) => {
    const iframe = document.createElement('iframe');
    iframe.src = p.embeddedWallet.getURL();
    iframe.title = 'Privy secure wallet frame';
    iframe.setAttribute('aria-hidden', 'true');
    iframe.style.cssText = 'display:none;width:0;height:0;border:0';
    const timer = setTimeout(() => reject(new Error('Privy wallet frame did not load')), 20_000);
    iframe.onload = () => { clearTimeout(timer); resolve(); };
    document.body.appendChild(iframe);
    const win = iframe.contentWindow;
    if (!win) { clearTimeout(timer); reject(new Error('Privy wallet frame unavailable')); return; }
    p.setMessagePoster(win as unknown as Parameters<PrivyClient['setMessagePoster']>[0]);
    window.addEventListener('message', (e) => {
      if (e.source !== iframe.contentWindow) return;
      let data: unknown = e.data;
      if (typeof data === 'string') {
        try { data = JSON.parse(data); } catch { return; }
      }
      p.embeddedWallet.onMessage(data as Parameters<PrivyClient['embeddedWallet']['onMessage']>[0]);
    });
  });
}

async function init(appId: string, clientId?: string): Promise<void> {
  if (!/^[a-z0-9]{10,64}$/i.test(appId)) throw new Error('Invalid Privy app id');
  if (ready) { await ready; return; }
  ready = (async () => {
    const p = new Privy({ appId, ...(clientId ? { clientId } : {}), storage: new LocalStorage() });
    await p.initialize();
    await mountProxy(p);
    client = p;
    return p;
  })();
  try {
    await ready;
  } catch (e) {
    ready = null;
    throw e;
  }
}

function need(): PrivyClient {
  if (!client) throw new Error('Privy is not initialised');
  return client;
}

async function sendCode(email: string): Promise<void> {
  await need().auth.email.sendCode(email.trim());
}

async function loginWithCode(email: string, code: string): Promise<void> {
  await need().auth.email.loginWithCode(email.trim(), code.trim());
}

async function ensureEthereumWallet(): Promise<string> {
  const p = need();
  const { user } = await p.user.get();
  const existing = user ? getUserEmbeddedEthereumWallet(user) : null;
  if (existing?.address) return existing.address;
  const created = await p.embeddedWallet.create({});
  const wallet = getUserEmbeddedEthereumWallet(created.user);
  if (!wallet?.address) throw new Error('Privy did not return an embedded wallet');
  return wallet.address;
}

async function getAccessToken(): Promise<string> {
  const token = await need().getAccessToken();
  if (!token) throw new Error('No Privy session');
  return token;
}

async function logout(): Promise<void> {
  if (client) await client.auth.logout();
}

(window as unknown as { YourweiPrivy: unknown }).YourweiPrivy = Object.freeze({
  init, sendCode, loginWithCode, ensureEthereumWallet, getAccessToken, logout,
});
