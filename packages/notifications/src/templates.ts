import { z } from 'zod';
import { TemplateDataError, type NotificationTemplate, type RenderedEmail } from './types.js';

/**
 * Merchant/buyer email templates. Every interpolated value is HTML-escaped in
 * the HTML part and stripped of control characters in the subject and text
 * part (no header injection through a subject). Links are only rendered when
 * they are https URLs on the store's own domain (or its www form) or on the
 * platform domain yourwei.store; anything else is a TemplateDataError.
 */

export const PLATFORM_DOMAIN = 'yourwei.store';

const HOST_RE = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/i;
const domain = z.string().trim().toLowerCase().regex(HOST_RE, 'must be a hostname');
const text = (max: number) => z.string().trim().min(1).max(max);
const cents = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

const schemas = {
  domain_live: z.object({ storeName: text(200), domain }),
  domain_broken: z.object({
    storeName: text(200), domain, reason: z.string().max(2000).optional(), dashboardUrl: z.string().max(2000).optional(),
  }),
  cert_renewal_failed: z.object({
    storeName: text(200), domain, reason: z.string().max(2000).optional(),
    /** Current certificate expiry, epoch ms, when known. */
    expiresAt: z.number().int().positive().optional(),
    dashboardUrl: z.string().max(2000).optional(),
  }),
  order_paid: z.object({
    storeName: text(200), storeDomain: domain, orderId: text(200),
    totalCents: cents, currency: z.literal('USD'),
    lines: z.array(z.object({ title: text(300), qty: z.number().int().positive(), lineCents: cents })).max(200).optional(),
    orderUrl: z.string().max(2000).optional(),
  }),
  booking_confirmed: z.object({
    storeName: text(200), storeDomain: domain, bookingId: text(200), serviceTitle: text(300),
    /** Start time, epoch ms. */
    start: z.number().int().positive(),
    timezone: text(100),
    durationMinutes: z.number().int().positive().max(24 * 60).optional(),
    bookingUrl: z.string().max(2000).optional(),
  }),
} satisfies Record<NotificationTemplate, z.ZodTypeAny>;

export type TemplateData = { [K in NotificationTemplate]: z.infer<(typeof schemas)[K]> };

/** HTML-escapes text for element and attribute contexts. */
export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** Removes control characters (incl. CR/LF and bidi overrides); for subjects and single-line values. */
export function singleLine(s: string): string {
  return s.replace(/[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Keeps newlines, strips other control characters; for multi-line text bodies. */
function plain(s: string): string {
  return s.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f‪-‮⁦-⁩]/g, '');
}

/**
 * Returns the normalized https URL, or throws when it is not https on an
 * allowed host. Allowed: the store domain, www.<store domain>, yourwei.store
 * and its subdomains. No userinfo, no non-default port.
 */
export function assertSafeLink(raw: string, storeDomain: string): string {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new TemplateDataError(`Link is not a valid URL: ${singleLine(raw).slice(0, 100)}`);
  }
  if (u.protocol !== 'https:') throw new TemplateDataError('Links must use https');
  if (u.username || u.password) throw new TemplateDataError('Links must not carry credentials');
  if (u.port) throw new TemplateDataError('Links must use the default https port');
  const host = u.hostname.toLowerCase();
  const store = storeDomain.toLowerCase();
  const ok = host === store || host === `www.${store}` || host === PLATFORM_DOMAIN || host.endsWith(`.${PLATFORM_DOMAIN}`);
  if (!ok) throw new TemplateDataError(`Link host ${host} is neither the store domain nor ${PLATFORM_DOMAIN}`);
  return u.toString();
}

/** Integer cents -> "12.34" without floating point. */
export function formatCents(c: number): string {
  const whole = Math.floor(c / 100);
  const frac = c % 100;
  return `${whole.toLocaleString('en-US')}.${String(frac).padStart(2, '0')}`;
}

function formatWhen(ms: number, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-US', { dateStyle: 'full', timeStyle: 'short', timeZone }).format(new Date(ms));
  } catch {
    throw new TemplateDataError(`Unknown timezone ${timeZone}`);
  }
}

/** Template body: paragraphs of plain text plus at most one call-to-action link. */
interface Body {
  subject: string;
  heading: string;
  paragraphs: string[];
  /** Pre-formatted rows ("label", "value"). */
  rows?: Array<[string, string]>;
  link?: { label: string; url: string };
}

function layout(b: Body, storeName: string): RenderedEmail {
  const subject = singleLine(b.subject).slice(0, 200);
  const textParts = [plain(b.heading), '', ...b.paragraphs.map(plain)];
  if (b.rows?.length) textParts.push('', ...b.rows.map(([k, v]) => `${singleLine(k)}: ${singleLine(v)}`));
  if (b.link) textParts.push('', `${singleLine(b.link.label)}: ${b.link.url}`);
  textParts.push('', '--', `${singleLine(storeName)} on Yourwei (${PLATFORM_DOMAIN})`);

  const rows = b.rows?.length
    ? `<table role="presentation" cellpadding="4" style="border-collapse:collapse">${b.rows
        .map(([k, v]) => `<tr><td style="color:#555">${escapeHtml(singleLine(k))}</td><td>${escapeHtml(singleLine(v))}</td></tr>`)
        .join('')}</table>`
    : '';
  const link = b.link
    ? `<p><a href="${escapeHtml(b.link.url)}" style="color:#0b57d0">${escapeHtml(singleLine(b.link.label))}</a></p>`
    : '';
  const html = [
    '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">',
    `<title>${escapeHtml(subject)}</title></head>`,
    '<body style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;line-height:1.5;color:#111;max-width:560px;margin:0 auto;padding:16px">',
    `<h1 style="font-size:20px">${escapeHtml(singleLine(b.heading))}</h1>`,
    ...b.paragraphs.map((p) => `<p>${escapeHtml(plain(p)).replace(/\n/g, '<br>')}</p>`),
    rows,
    link,
    `<hr><p style="color:#777;font-size:12px">${escapeHtml(singleLine(storeName))} on Yourwei (${PLATFORM_DOMAIN})</p>`,
    '</body></html>',
  ].join('');
  return { subject, text: textParts.join('\n'), html };
}

function parse<T extends NotificationTemplate>(template: T, data: unknown): TemplateData[T] {
  const schema = schemas[template] as z.ZodTypeAny | undefined;
  if (!schema) throw new TemplateDataError(`Unknown template ${String(template)}`);
  const r = schema.safeParse(data);
  if (!r.success) {
    throw new TemplateDataError(`Invalid data for ${template}: ${r.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`);
  }
  return r.data as TemplateData[T];
}

export function renderNotification(template: NotificationTemplate, data: unknown): RenderedEmail {
  switch (template) {
    case 'domain_live': {
      const d = parse('domain_live', data);
      return layout({
        subject: `${d.domain} is live`,
        heading: `Your domain ${d.domain} is live`,
        paragraphs: [
          `The DNS records for ${d.domain} are verified and ${d.storeName} is now served on it.`,
          'A TLS certificate is issued automatically the first time the site is visited over https and renewed before it expires.',
        ],
        link: { label: `Visit ${d.domain}`, url: assertSafeLink(`https://${d.domain}/`, d.domain) },
      }, d.storeName);
    }
    case 'domain_broken': {
      const d = parse('domain_broken', data);
      return layout({
        subject: `Action needed: DNS for ${d.domain} changed`,
        heading: `${d.domain} stopped pointing at your store`,
        paragraphs: [
          `Our periodic check found that the DNS records for ${d.domain} no longer match what ${d.storeName} needs, so the domain is not being served.`,
          ...(d.reason ? [`What we saw: ${d.reason}`] : []),
          'Restore the records shown in your domain settings. We re-check every 15 minutes and will email you when the domain is live again.',
        ],
        ...(d.dashboardUrl ? { link: { label: 'Open domain settings', url: assertSafeLink(d.dashboardUrl, d.domain) } } : {}),
      }, d.storeName);
    }
    case 'cert_renewal_failed': {
      const d = parse('cert_renewal_failed', data);
      return layout({
        subject: `Certificate renewal failed for ${d.domain}`,
        heading: `We could not renew the certificate for ${d.domain}`,
        paragraphs: [
          `Automatic TLS certificate renewal for ${d.domain} failed. We retry every hour; no action is needed if your DNS records are unchanged.`,
          ...(d.reason ? [`Error: ${d.reason}`] : []),
        ],
        ...(d.expiresAt ? { rows: [['Current certificate expires', new Date(d.expiresAt).toUTCString()] as [string, string]] } : {}),
        ...(d.dashboardUrl ? { link: { label: 'Open domain settings', url: assertSafeLink(d.dashboardUrl, d.domain) } } : {}),
      }, d.storeName);
    }
    case 'order_paid': {
      const d = parse('order_paid', data);
      const rows: Array<[string, string]> = (d.lines ?? []).map((l) => [`${l.title} x${l.qty}`, `$${formatCents(l.lineCents)}`]);
      rows.push(['Total', `$${formatCents(d.totalCents)} ${d.currency}`]);
      return layout({
        subject: `Order ${d.orderId} paid - ${d.storeName}`,
        heading: `Payment received for order ${d.orderId}`,
        paragraphs: [`Thank you. ${d.storeName} has received payment for order ${d.orderId}.`],
        rows,
        ...(d.orderUrl ? { link: { label: 'View order', url: assertSafeLink(d.orderUrl, d.storeDomain) } } : {}),
      }, d.storeName);
    }
    case 'booking_confirmed': {
      const d = parse('booking_confirmed', data);
      const rows: Array<[string, string]> = [
        ['Service', d.serviceTitle],
        ['When', `${formatWhen(d.start, d.timezone)} (${d.timezone})`],
      ];
      if (d.durationMinutes) rows.push(['Duration', `${d.durationMinutes} minutes`]);
      rows.push(['Booking', d.bookingId]);
      return layout({
        subject: `Booking confirmed: ${d.serviceTitle} - ${d.storeName}`,
        heading: 'Your booking is confirmed',
        paragraphs: [`${d.storeName} has confirmed your booking.`],
        rows,
        ...(d.bookingUrl ? { link: { label: 'View booking', url: assertSafeLink(d.bookingUrl, d.storeDomain) } } : {}),
      }, d.storeName);
    }
    default: {
      const never: never = template;
      throw new TemplateDataError(`Unknown template ${String(never)}`);
    }
  }
}
