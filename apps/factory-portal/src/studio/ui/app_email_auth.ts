/**
 * "Continue with email" onboarding through Privy, for merchants without a
 * browser wallet. Serialised into the page: SELF-CONTAINED (no imports used
 * at runtime, ES5-style like the other installers).
 *
 * Flow: GET /auth/config tells us whether Privy is enabled and its PUBLIC app
 * id. The ~800 KB Privy bundle (/assets/privy-login.js, same origin) loads only
 * when the merchant starts the email flow. Email -> one-time code -> Privy
 * session -> embedded wallet (created on first sign-in) -> POST /auth/privy
 * with the Privy access token -> the studio's normal session cookie. The
 * server verifies the token and that the wallet belongs to the Privy user.
 */
import type { UiLib } from './logic.js';

export function installEmailAuth(A: any, lib: UiLib, win: Window): void {
  var doc = win.document;
  var cfg: any = null;
  var loading: Promise<any> | null = null;
  var busy = false;
  var email = '';

  function setMsg(msg: string, kind: string): void {
    var box = A.$('emailState');
    box.className = 'notice ' + kind;
    box.textContent = msg;
    box.hidden = !msg;
    if (msg) A.announce(msg);
  }

  function privyMessage(code: any): string {
    var map: Record<string, string> = {
      privy_token_invalid: 'Your email sign-in expired. Request a new code.',
      privy_user_unknown: "We couldn't find that account. Request a new code.",
      privy_unavailable: 'The email sign-in service is not responding. Try again in a minute.',
      privy_wallet_not_linked: 'That account wallet is not linked to your email login.',
      privy_disabled: 'Email sign-in is not enabled on this studio.',
      rate_limited: 'Too many attempts. Wait a minute and try again.',
    };
    return typeof code === 'string' && Object.prototype.hasOwnProperty.call(map, code) ? map[code] as string : 'Email sign-in failed. Try again.';
  }

  function loadPrivy(): Promise<any> {
    if ((win as any).YourweiPrivy) return Promise.resolve((win as any).YourweiPrivy);
    if (loading) return loading;
    loading = new Promise(function (resolve, reject) {
      var existing = doc.querySelector('script[nonce]') as any;
      var s = doc.createElement('script') as any;
      s.src = '/assets/privy-login.js';
      if (existing && existing.nonce) s.nonce = existing.nonce;
      s.onload = function () {
        var P = (win as any).YourweiPrivy;
        if (!P) { reject(new Error('missing')); return; }
        P.init(cfg.appId, cfg.clientId).then(function () { resolve(P); }, reject);
      };
      s.onerror = function () { reject(new Error('load')); };
      doc.head.appendChild(s);
    });
    loading.catch(function () { loading = null; });
    return loading;
  }

  function showStep(step: 'email' | 'code'): void {
    A.$('emailForm').hidden = step !== 'email';
    A.$('codeForm').hidden = step !== 'code';
    var focus = step === 'email' ? A.$('emailAddr') : A.$('emailCode');
    win.setTimeout(function () { focus.focus(); }, 0);
  }

  function exchange(P: any, address?: string): Promise<any> {
    return P.getAccessToken().then(function (token: string) {
      var body: any = { accessToken: token };
      if (address) body.address = address;
      return A.api('POST', '/auth/privy', body);
    });
  }

  /** Reveal the email option once we know Privy is configured. */
  A.api('GET', '/auth/config').then(function (r: any) {
    if (r.status !== 200 || !r.data || !r.data.privy || typeof r.data.privy.appId !== 'string') return;
    cfg = r.data.privy;
    A.$('emailSignin').hidden = false;
    A.$('signinLead').textContent = 'Sign in with your crypto wallet, or with your email if you do not have one. Signing in is free.';
    A.s.emailSignin = true;
    // Re-render the sign-in notice if that screen is already showing.
    if (!A.$('screenSignin').hidden && !A.s.session) A.showSignin();
  });

  A.$('emailForm').addEventListener('submit', function (ev: any) {
    ev.preventDefault();
    if (busy || !cfg) return;
    var value = String(A.$('emailAddr').value || '').trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value) || value.length > 254) {
      setMsg('Enter a valid email address.', 'bad');
      return;
    }
    busy = true;
    A.$('btnEmailSend').disabled = true;
    setMsg('Sending your code...', '');
    loadPrivy().then(function (P: any) {
      return P.sendCode(value);
    }).then(function () {
      email = value;
      A.$('codeSentTo').textContent = value;
      setMsg('We emailed you a 6-digit code. It expires in a few minutes.', 'ok');
      showStep('code');
    }).catch(function () {
      setMsg("We couldn't send a code. Check the address and try again.", 'bad');
    }).then(function () {
      busy = false;
      A.$('btnEmailSend').disabled = false;
    });
  });

  A.$('codeForm').addEventListener('submit', function (ev: any) {
    ev.preventDefault();
    if (busy || !email) return;
    var code = String(A.$('emailCode').value || '').replace(/\s+/g, '');
    if (!/^\d{6}$/.test(code)) { setMsg('Enter the 6-digit code from the email.', 'bad'); return; }
    busy = true;
    A.$('btnEmailVerify').disabled = true;
    setMsg('Signing you in...', '');
    var P: any;
    loadPrivy().then(function (p: any) {
      P = p;
      return P.loginWithCode(email, code);
    }).then(function () {
      return exchange(P);
    }).then(function (r: any) {
      if (r.status === 409 && r.data && r.data.error === 'privy_no_wallet') {
        setMsg('Setting up your secure account wallet (first sign-in only)...', '');
        return P.ensureEthereumWallet().then(function (address: string) { return exchange(P, address); });
      }
      return r;
    }).then(function (r: any) {
      if (r.status !== 200 || !r.data || !lib.isAddress(r.data.address)) {
        throw { studio: r.status === 0 ? 'You appear to be offline.' : privyMessage(r.data && r.data.error) };
      }
      A.s.session = { address: r.data.address, expiresAt: r.data.expiresAt, via: 'email' };
      A.$('emailCode').value = '';
      setMsg('', '');
      showStep('email');
      A.afterSignin();
    }).catch(function (err: any) {
      if (err && err.studio) { setMsg(err.studio, 'bad'); return; }
      var m = err && typeof err.message === 'string' ? err.message.toLowerCase() : '';
      if (m.indexOf('code') >= 0 || m.indexOf('otp') >= 0 || m.indexOf('invalid') >= 0) setMsg('That code did not work. Check it, or request a new one.', 'bad');
      else setMsg('Email sign-in failed. Try again.', 'bad');
    }).then(function () {
      busy = false;
      A.$('btnEmailVerify').disabled = false;
    });
  });

  A.on('email-restart', function () {
    email = '';
    A.$('emailCode').value = '';
    setMsg('', '');
    showStep('email');
  });

  /** Called by sign-out so the Privy session ends with the studio session. */
  A.privyLogout = function (): void {
    var P = (win as any).YourweiPrivy;
    if (P && typeof P.logout === 'function') P.logout().catch(function () { /* already gone */ });
  };
}
