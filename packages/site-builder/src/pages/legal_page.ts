/**
 * Generated legal pages (privacy, terms, returns) built from @yourwei/core
 * StorePolicies and rendered as one RICH_TEXT block, so every merchant value
 * is escaped text, never HTML.
 *
 * The copy is a plain-language TEMPLATE. Every page opens with a notice that
 * the merchant must review it with a lawyer; it names no jurisdiction and
 * makes no claim about which laws apply. Escrow wording mirrors
 * YourweiEscrow.sol: funds are released by the buyer confirming receipt or,
 * for carrier-tracked orders, by the delivery oracle with proof of delivery;
 * if nothing releases them before the escrow timeout, the buyer can claim a
 * full refund from the contract.
 */
import type { StorePolicies } from '@yourwei/core';
import { PageLayoutTreeSchema, type PageLayoutTree } from '../types.js';
import type { ThemeConfig } from '../theme/types.js';
import type { RichTextNode } from '../blocks/rich_text.js';
import { formatUsdCents } from '../blocks/product_detail.js';
import {
  LEGAL_PAGE_TITLES,
  legalPageSlug,
  minimalFooter,
  minimalHeader,
  truncate,
  type LegalPageKind,
} from './routes.js';

export interface LegalPageInput {
  storeName: string;
  policies: StorePolicies;
  contactEmail: string;
  theme: ThemeConfig;
}

const EMAIL_RE = /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/;

/** YYYY-MM-DD in UTC, so the effective date never depends on server locale. */
export function effectiveDateOf(policies: StorePolicies): string {
  const d = policies.updatedAt instanceof Date ? policies.updatedAt : new Date(policies.updatedAt as unknown as string);
  return Number.isNaN(d.getTime()) ? new Date().toISOString().slice(0, 10) : d.toISOString().slice(0, 10);
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

function templateNotice(storeName: string): RichTextNode {
  return {
    kind: 'note',
    text:
      `Template notice: this page was generated from a template using ${storeName}'s store settings. ` +
      `${storeName} must review it with a lawyer before relying on it. It is not legal advice and may not ` +
      'reflect the laws that apply where you or the store are located.',
  };
}

function contactNodes(contactEmail: string): RichTextNode[] {
  return [
    { kind: 'heading', level: 2, text: 'Contact' },
    { kind: 'link', prefix: 'Questions about this policy? Email', text: contactEmail, href: `mailto:${contactEmail}` },
  ];
}

function escrowNodes(timeoutDays: number): RichTextNode[] {
  return [
    { kind: 'heading', level: 2, text: 'Paying with cryptocurrency (escrow)' },
    {
      kind: 'paragraph',
      text:
        'If you pay with cryptocurrency, your wallet sends the payment to an escrow smart contract, not directly to the store. ' +
        'The store cannot withdraw it until it is released.',
    },
    {
      kind: 'list',
      ordered: false,
      items: [
        'You release the funds to the store by confirming in your wallet that you received your order.',
        'For orders shipped with carrier tracking, a delivery oracle can release the funds when the carrier reports the order as delivered.',
        `If the funds have not been released when the escrow timeout ends, you can claim a full refund of the escrowed amount from the contract with your wallet. The timeout is fixed when the escrow is created and shown at checkout; this store's policy is ${plural(timeoutDays, 'day')}.`,
        'The escrow contract charges no platform fee. Network (gas) fees for your own transactions are paid by you and are not refundable.',
        'Blockchain transactions are public and cannot be reversed by the store or by Yourwei once confirmed.',
      ],
    },
  ];
}

function privacyNodes(input: LegalPageInput): RichTextNode[] {
  const { storeName, policies } = input;
  const pp = policies.privacyPolicy;
  return [
    {
      kind: 'paragraph',
      text: `This policy explains what information ${storeName} collects when you visit this store or place an order, why, and what you can ask us to do with it.`,
    },
    { kind: 'heading', level: 2, text: 'What we collect' },
    {
      kind: 'list',
      ordered: false,
      items: [
        'Order details you give us at checkout, such as your email address, shipping address and the items you buy.',
        'If you pay with cryptocurrency: your wallet address and the transaction details, which are also recorded publicly on the blockchain.',
        'If you pay by card: the payment provider processes your card. We receive confirmation of payment, not your full card number.',
        'Your shopping cart is stored in your own browser (local storage) until you check out or clear it.',
      ],
    },
    { kind: 'heading', level: 2, text: 'What we do not do' },
    {
      kind: 'list',
      ordered: false,
      items: [
        'This store does not load third-party analytics, advertising or tracking scripts.',
        'We do not sell your personal information.',
      ],
    },
    { kind: 'heading', level: 2, text: 'How we use it' },
    {
      kind: 'paragraph',
      text: 'We use your information to process and deliver your order, handle returns, refunds and disputes, and reply when you contact us.',
    },
    { kind: 'heading', level: 2, text: 'How long we keep it' },
    {
      kind: 'paragraph',
      text:
        `We aim to delete order information ${plural(pp.dataRetentionDays, 'day')} after it is no longer needed to complete your order, ` +
        'a return or a dispute, unless we must keep it longer for legal, tax or accounting reasons. ' +
        'Information written to a public blockchain (wallet addresses and transactions) is permanent and cannot be deleted by us.',
    },
    { kind: 'heading', level: 2, text: 'Your choices' },
    {
      kind: 'paragraph',
      text: 'You can ask us for a copy of the information we hold about you, or ask us to correct or delete it, by emailing us. We will reply to every request.',
    },
  ];
}

function returnsNodes(input: LegalPageInput): RichTextNode[] {
  const { storeName, policies } = input;
  const rp = policies.returnPolicy;
  const nodes: RichTextNode[] = [];
  if (!rp.acceptsReturns) {
    nodes.push({
      kind: 'paragraph',
      text: `${storeName} does not accept returns of items you have changed your mind about. If an item arrives damaged, faulty or not as described, contact us and we will work with you to put it right.`,
    });
  } else {
    nodes.push(
      { kind: 'heading', level: 2, text: 'Returning an item' },
      {
        kind: 'list',
        ordered: false,
        items: [
          `You can return eligible items within ${plural(rp.returnWindowDays, 'day')} of delivery.`,
          `Condition: ${rp.conditionRequirements}`,
          rp.buyerPaysReturnShipping
            ? 'You pay the cost of shipping the item back, unless it arrived damaged, faulty or not as described.'
            : 'We cover the cost of return shipping.',
          rp.restockingFeePercentage > 0
            ? `A restocking fee of ${rp.restockingFeePercentage}% of the item price is deducted from the refund.`
            : 'There is no restocking fee.',
          'Email us before sending anything back so we can confirm the return and give you the return address.',
        ],
      },
    );
  }
  nodes.push(
    { kind: 'heading', level: 2, text: 'How refunds are paid' },
    {
      kind: 'list',
      ordered: false,
      items: [
        'Card payments are refunded to the original card through the payment provider.',
        'Cryptocurrency payments that are still in escrow can be refunded by the store, or claimed back by you from the escrow contract after the escrow timeout if they were never released.',
        'Cryptocurrency payments already released to the store are refunded by the store sending funds back to your wallet.',
      ],
    },
    ...escrowNodes(policies.disputeResolution.merchantTimeoutDays),
    { kind: 'heading', level: 2, text: 'Problems with an order' },
    {
      kind: 'paragraph',
      text: `If something is wrong with your order, email us. We aim to respond and resolve it within ${plural(policies.disputeResolution.arbitrationPeriodDays, 'day')}.`,
    },
  );
  return nodes;
}

function termsNodes(input: LegalPageInput): RichTextNode[] {
  const { storeName, policies } = input;
  const sp = policies.shippingPolicy;
  const shippingItems = [
    `Orders are usually prepared for shipping within ${plural(sp.handlingDaysMax, 'business day')}.`,
    sp.shipsDomestically && sp.shipsInternationally
      ? 'We ship domestically and internationally.'
      : sp.shipsInternationally
        ? 'We ship internationally.'
        : 'We ship domestically only.',
    `Domestic shipping is a flat ${formatUsdCents(sp.domesticFlatRateCents)}${sp.freeShippingThresholdCents !== undefined ? `, free on orders of ${formatUsdCents(sp.freeShippingThresholdCents)} or more` : ''}.`,
  ];
  if (sp.shipsInternationally && sp.internationalFlatRateCents !== undefined) {
    shippingItems.push(`International shipping is a flat ${formatUsdCents(sp.internationalFlatRateCents)}.`);
  }
  shippingItems.push('Digital items are delivered electronically after payment and do not ship.');

  const nodes: RichTextNode[] = [
    { kind: 'paragraph', text: `These terms apply when you buy from ${storeName} through this website.` },
    { kind: 'heading', level: 2, text: 'Orders and prices' },
    {
      kind: 'list',
      ordered: false,
      items: [
        'Prices are shown in US dollars. The total you pay is calculated from the store\'s current prices when you check out.',
        'Your order is accepted when payment is confirmed. If we cannot fulfil an order, we will tell you and refund it.',
      ],
    },
    { kind: 'heading', level: 2, text: 'Shipping' },
    { kind: 'list', ordered: false, items: shippingItems },
    ...escrowNodes(policies.disputeResolution.merchantTimeoutDays),
    { kind: 'heading', level: 2, text: 'Returns and refunds' },
    { kind: 'link', prefix: 'See our', text: 'Returns & Refunds policy', href: '/legal/returns' },
    { kind: 'heading', level: 2, text: 'Problems with an order' },
    {
      kind: 'paragraph',
      text: `If something goes wrong, email us first. We aim to respond and resolve it within ${plural(policies.disputeResolution.arbitrationPeriodDays, 'day')}.`,
    },
  ];
  const custom = policies.customTerms?.trim();
  if (custom) {
    nodes.push({ kind: 'heading', level: 2, text: 'Additional terms from the store' });
    for (const para of custom.split(/\r?\n\s*\r?\n/).map((s) => s.trim()).filter(Boolean)) {
      nodes.push({ kind: 'paragraph', text: para.slice(0, 5000) });
    }
  }
  nodes.push(
    { kind: 'heading', level: 2, text: 'Changes to these terms' },
    { kind: 'paragraph', text: 'We may update these terms. The version that applies to your order is the one shown when you placed it.' },
  );
  return nodes;
}

/** Builds the RICH_TEXT nodes for one legal page (exposed for the data export). */
export function buildLegalNodes(kind: LegalPageKind, input: LegalPageInput): RichTextNode[] {
  const storeName = input.storeName.trim();
  const contactEmail = input.contactEmail.trim();
  if (!storeName) throw new Error('storeName must not be empty');
  if (!EMAIL_RE.test(contactEmail)) throw new Error('contactEmail must be a valid email address');
  const clean = { ...input, storeName, contactEmail };
  const body = kind === 'privacy' ? privacyNodes(clean) : kind === 'terms' ? termsNodes(clean) : returnsNodes(clean);
  return [
    templateNotice(storeName),
    { kind: 'paragraph', text: `Effective date: ${effectiveDateOf(input.policies)}` },
    ...body,
    ...contactNodes(contactEmail),
  ];
}

export function generateLegalPage(kind: LegalPageKind, input: LegalPageInput): PageLayoutTree {
  const nodes = buildLegalNodes(kind, input);
  const storeName = input.storeName.trim();
  const slug = legalPageSlug(kind);
  const title = LEGAL_PAGE_TITLES[kind];
  const ts = input.policies.updatedAt instanceof Date && !Number.isNaN(input.policies.updatedAt.getTime())
    ? Math.max(1, input.policies.updatedAt.getTime())
    : Date.now();

  return PageLayoutTreeSchema.parse({
    version: '1.0.0',
    pageId: `page_${slug}`,
    storeId: input.policies.storeId,
    slug,
    title,
    seo: {
      title: truncate(`${title} | ${storeName}`, 70),
      description: truncate(`${title} for ${storeName}: how orders, payments, refunds and your information are handled.`, 160),
      keywords: [],
      robots: 'index, follow',
    },
    themeConfig: structuredClone(input.theme),
    header: minimalHeader(storeName, slug),
    blocks: [
      {
        id: `${slug}_body`,
        type: 'RICH_TEXT',
        order: 1,
        visible: true,
        props: { heading: title, headingTag: 'h1', nodes, maxWidth: 'narrow' },
      },
    ],
    footer: minimalFooter(storeName, slug),
    createdAt: ts,
    updatedAt: ts,
  });
}

/** Renders RICH_TEXT nodes as plain text (Markdown-flavoured) for exports. */
export function richTextToPlainText(heading: string | undefined, nodes: readonly RichTextNode[]): string {
  const out: string[] = [];
  if (heading) out.push(`# ${heading}`);
  for (const n of nodes) {
    switch (n.kind) {
      case 'heading': out.push(`${n.level === 3 ? '###' : '##'} ${n.text}`); break;
      case 'paragraph': out.push(n.text); break;
      case 'note': out.push(`> ${n.text}`); break;
      case 'list': out.push(n.items.map((it, i) => `${n.ordered ? `${i + 1}.` : '-'} ${it}`).join('\n')); break;
      case 'link': out.push(`${n.prefix ? `${n.prefix} ` : ''}${n.text} <${n.href.replace(/^mailto:/, '')}>`); break;
    }
  }
  return out.join('\n\n') + '\n';
}
