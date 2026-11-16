/**
 * Starter store templates.
 *
 * Each template produces a complete, schema-validated PageLayoutTree (header,
 * body blocks, footer) for a merchant to customise in the studio. Copy is
 * realistic placeholder text; testimonials are clearly marked as sample
 * content and are never presented as verified purchases.
 *
 * The merchant-supplied storeName is only placed in fields the compiler
 * HTML-escapes (title, SEO title, header logo text, footer store name) and is
 * never interpolated into raw-HTML fields such as narrativeHtml or answerHtml.
 */
import type { ThemeArchetype } from './theme/types.js';
import { THEME_ARCHETYPES } from './theme/archetypes/index.js';
import {
  PageLayoutTreeSchema,
  type AnyBlockInstance,
  type FooterBlock,
  type HeaderBlock,
  type PageLayoutTree,
} from './types.js';
import { blockAnchor } from './pages/routes.js';

export type SiteTemplateId =
  | 'artisan_atelier'
  | 'minimalist_boutique'
  | 'tech_service_agency'
  | 'independent_creator';

export interface SiteTemplate {
  id: SiteTemplateId;
  name: string;
  description: string;
  category: 'physical' | 'service' | 'mixed';
  themeArchetype: ThemeArchetype;
}

export interface CreateSiteFromTemplateInput {
  storeId: string;
  storeName: string;
  pageId?: string;
  now?: number;
}

export const SITE_TEMPLATES: readonly SiteTemplate[] = Object.freeze([
  Object.freeze({
    id: 'artisan_atelier',
    name: 'Artisan Atelier',
    description: 'Warm, earthy storefront for handmade physical goods: a product catalog, maker story, sample reviews and shipping FAQ.',
    category: 'physical',
    themeArchetype: 'ATELIER_EARTH',
  }),
  Object.freeze({
    id: 'minimalist_boutique',
    name: 'Minimalist Boutique',
    description: 'Clean, editorial layout for a small curated collection of physical products with plenty of whitespace.',
    category: 'physical',
    themeArchetype: 'CLEAN_MINIMAL',
  }),
  Object.freeze({
    id: 'tech_service_agency',
    name: 'High-Tech Service / Agency',
    description: 'Bold, technical site for studios and consultancies that sell bookable engagements with milestone-based escrow.',
    category: 'service',
    themeArchetype: 'SOVEREIGN_CYBER',
  }),
  Object.freeze({
    id: 'independent_creator',
    name: 'Independent Creator',
    description: 'Personal storefront for creators selling digital downloads and prints alongside bookable commissions.',
    category: 'mixed',
    themeArchetype: 'ARTISAN_WOODCRAFT',
  }),
] as const satisfies readonly SiteTemplate[]);

const TEMPLATE_IDS = new Set<string>(SITE_TEMPLATES.map((t) => t.id));

const CDN = 'https://cdn.yourwei.store/templates';

const VISIBILITY = { desktop: true, tablet: true, mobile: true } as const;

type BodyBlockDraft = Omit<AnyBlockInstance, 'id' | 'order' | 'visible' | 'visibility' | 'styles'> & {
  key: string;
};

interface TemplateContent {
  slugBase: string;
  seoDescription: string;
  keywords: string[];
  navLinks: Array<{ label: string; url: string }>;
  cartIcon: 'bag' | 'cart' | 'basket';
  body: BodyBlockDraft[];
  footerCopyright: string;
  footerColumns: Array<{ title: string; links: Array<{ label: string; url: string }> }>;
  newsletterHeading?: string;
}

function sampleTestimonial(id: string, reviewText: string, rating: number, productPurchasedTitle?: string) {
  return {
    id,
    authorName: 'Sample review',
    authorHandle: 'Placeholder: replace with real customer feedback',
    rating,
    reviewText,
    date: '',
    ...(productPurchasedTitle ? { productPurchasedTitle } : {}),
    verification: {
      isVerifiedBuyer: false,
      network: 'Boltevm Mainnet',
      buyerAddressMasked: 'sample',
      verificationBadgeLabel: 'Sample content',
    },
  };
}

const SAMPLE_TESTIMONIAL_SUBTITLE =
  'Sample reviews shown for layout only. Replace them with feedback from your own customers.';

function artisanAtelier(): TemplateContent {
  return {
    slugBase: 'home',
    seoDescription: 'Small-batch handmade goods, made to order and shipped directly from the studio.',
    keywords: ['handmade', 'small batch', 'ceramics', 'studio'],
    navLinks: [
      { label: 'Shop', url: '#catalog' },
      { label: 'Our Story', url: '#story' },
      { label: 'Reviews', url: '#reviews' },
      { label: 'Shipping & FAQ', url: '#faq' },
    ],
    cartIcon: 'basket',
    body: [
      {
        key: 'hero',
        type: 'HERO',
        props: {
          badgeText: 'Made by hand, in small batches',
          heading: 'Objects made slowly, to be used every day.',
          headingTag: 'h1',
          subtitle: 'Stoneware, linen and wood pieces shaped in our studio and shipped directly to you, with no marketplace in between.',
          alignment: 'center',
          primaryCta: { label: 'Shop the collection', href: '#catalog', target: '_self', actionType: 'scroll_to', variant: 'primary' },
          secondaryCta: { label: 'Meet the maker', href: '#story', target: '_self', actionType: 'scroll_to', variant: 'outline' },
          background: {
            mediaType: 'image',
            url: `${CDN}/artisan_atelier/hero.jpg`,
            videoMimeType: 'video/mp4',
            overlayOpacity: 0.45,
            autoplay: true,
            loop: true,
            muted: true,
          },
          heightPreset: 'large_75vh',
        },
      },
      {
        key: 'catalog',
        type: 'PRODUCT_GRID',
        props: {
          heading: 'The Current Batch',
          subtitle: 'Each piece is made by hand, so glaze, grain and size vary slightly from the photos.',
          source: 'manual',
          products: [
            {
              productId: 'sample_stoneware_mug',
              title: 'Speckled Stoneware Mug',
              slug: 'speckled-stoneware-mug',
              basePriceCents: 3800,
              currency: 'USD',
              mediaUrl: `${CDN}/artisan_atelier/mug.jpg`,
              altText: 'Wheel-thrown stoneware mug with a speckled oatmeal glaze',
              badges: ['Dishwasher safe'],
              inventoryQuantity: 12,
              requiresShipping: true,
              variantsCount: 2,
            },
            {
              productId: 'sample_serving_bowl',
              title: 'Ash-Glazed Serving Bowl',
              slug: 'ash-glazed-serving-bowl',
              basePriceCents: 9200,
              currency: 'USD',
              mediaUrl: `${CDN}/artisan_atelier/bowl.jpg`,
              altText: 'Wide serving bowl with a runny green ash glaze',
              badges: ['Small batch'],
              inventoryQuantity: 4,
              requiresShipping: true,
              variantsCount: 1,
            },
            {
              productId: 'sample_linen_napkins',
              title: 'Stonewashed Linen Napkins, Set of 4',
              slug: 'stonewashed-linen-napkins',
              basePriceCents: 4600,
              currency: 'USD',
              mediaUrl: `${CDN}/artisan_atelier/napkins.jpg`,
              altText: 'Four folded linen napkins in natural, rust and charcoal',
              badges: [],
              inventoryQuantity: 20,
              requiresShipping: true,
              variantsCount: 3,
            },
            {
              productId: 'sample_walnut_board',
              title: 'Oiled Walnut Serving Board',
              slug: 'oiled-walnut-serving-board',
              basePriceCents: 7400,
              currency: 'USD',
              mediaUrl: `${CDN}/artisan_atelier/board.jpg`,
              altText: 'Hand-shaped walnut serving board with a leather loop',
              badges: ['Made to order'],
              inventoryQuantity: 6,
              requiresShipping: true,
              variantsCount: 1,
            },
          ],
          columnsDesktop: 4,
          columnsTablet: 2,
          columnsMobile: 1,
          displayCurrencies: ['USD', 'BOLT', 'USDC'],
          showStockBadges: true,
          lowStockThreshold: 5,
          cardStyle: 'standard',
          aspectRatio: '1:1',
          enableCanvasCloaking: false,
          oneClickCartEnabled: true,
          quickViewEnabled: true,
        },
      },
      {
        key: 'story',
        type: 'STORY',
        props: {
          headline: 'From raw material to your table',
          leadParagraph: 'Tell customers who makes your work, where it is made and why you make it this way.',
          narrativeHtml:
            '<p>Every piece starts as raw clay, linen or rough-sawn timber in our studio. We work in small batches so each object gets the time it needs: throwing and trimming, drying slowly, and firing twice.</p>' +
            '<p>Selling directly means you pay for the craft, not a marketplace commission, and we can tell you exactly how and where each piece was made.</p>',
          gallery: [
            {
              id: 'gallery_workbench',
              url: `${CDN}/artisan_atelier/workbench.jpg`,
              caption: 'The studio workbench mid-batch',
              aspectRatio: '4:3',
              isHero: true,
            },
            {
              id: 'gallery_kiln',
              url: `${CDN}/artisan_atelier/kiln.jpg`,
              caption: 'Pieces loaded for the glaze firing',
              aspectRatio: '4:3',
              isHero: false,
            },
          ],
          galleryLayout: 'split_duo',
        },
      },
      {
        key: 'reviews',
        type: 'TESTIMONIAL',
        props: {
          headline: 'What Customers Say',
          subtitle: SAMPLE_TESTIMONIAL_SUBTITLE,
          testimonials: [
            sampleTestimonial('sample_review_1', 'The mug is heavier and more balanced than anything I have bought in a shop. It arrived wrapped in so much paper I almost lost it.', 5, 'Speckled Stoneware Mug'),
            sampleTestimonial('sample_review_2', 'The bowl is even nicer in person. The glaze pools beautifully around the rim.', 5, 'Ash-Glazed Serving Bowl'),
          ],
          layout: 'grid',
          filterVerifiedOnly: false,
          averageRating: 5,
          totalReviewsCount: 0,
        },
      },
      {
        key: 'faq',
        type: 'FAQ',
        props: {
          headline: 'Shipping, Care & Returns',
          subtitle: 'The questions customers ask most often about handmade orders.',
          categories: [
            { id: 'faq_cat_orders', label: 'Orders' },
            { id: 'faq_cat_care', label: 'Care' },
          ],
          items: [
            {
              id: 'faq_ship_time',
              question: 'How long until my order ships?',
              answerHtml: '<p>In-stock pieces ship within 3 business days. Made-to-order pieces ship within 2 to 3 weeks; the product page shows which is which.</p>',
              category: 'Orders',
              defaultOpen: true,
            },
            {
              id: 'faq_breakage',
              question: 'What happens if something arrives broken?',
              answerHtml: '<p>Send a photo of the damage within 7 days of delivery and we will send a replacement or a full refund.</p>',
              category: 'Orders',
              defaultOpen: false,
            },
            {
              id: 'faq_care',
              question: 'How should I care for stoneware and wood?',
              answerHtml: '<p>Stoneware is dishwasher and microwave safe. Wash wooden boards by hand and re-oil them with food-safe oil every few months.</p>',
              category: 'Care',
              defaultOpen: false,
            },
          ],
          accordionBehavior: 'single_open',
          emitSchemaOrgJsonLd: true,
          linkedPolicies: {},
        },
      },
    ],
    footerCopyright: 'Handmade in small batches. All rights reserved.',
    footerColumns: [
      { title: 'Shop', links: [{ label: 'Current batch', url: '#catalog' }, { label: 'Reviews', url: '#reviews' }] },
      { title: 'Studio', links: [{ label: 'Our story', url: '#story' }, { label: 'Shipping & care', url: '#faq' }] },
    ],
    newsletterHeading: 'Studio Notes',
  };
}

function minimalistBoutique(): TemplateContent {
  return {
    slugBase: 'home',
    seoDescription: 'A small, carefully edited collection of everyday essentials.',
    keywords: ['boutique', 'essentials', 'minimal', 'curated'],
    navLinks: [
      { label: 'Collection', url: '#catalog' },
      { label: 'About', url: '#story' },
      { label: 'Help', url: '#faq' },
    ],
    cartIcon: 'bag',
    body: [
      {
        key: 'hero',
        type: 'HERO',
        props: {
          heading: 'Fewer things, chosen well.',
          headingTag: 'h1',
          subtitle: 'A short, considered collection of everyday essentials. New pieces arrive a few times a season.',
          alignment: 'left',
          primaryCta: { label: 'View the collection', href: '#catalog', target: '_self', actionType: 'scroll_to', variant: 'primary' },
          background: {
            mediaType: 'image',
            url: `${CDN}/minimalist_boutique/hero.jpg`,
            videoMimeType: 'video/mp4',
            overlayOpacity: 0.2,
            autoplay: true,
            loop: true,
            muted: true,
          },
          heightPreset: 'medium_50vh',
        },
      },
      {
        key: 'catalog',
        type: 'PRODUCT_GRID',
        props: {
          heading: 'The Collection',
          subtitle: 'Each item is in stock and ships from our own shelves.',
          source: 'manual',
          products: [
            {
              productId: 'sample_canvas_tote',
              title: 'Heavy Canvas Tote',
              slug: 'heavy-canvas-tote',
              basePriceCents: 6500,
              currency: 'USD',
              mediaUrl: `${CDN}/minimalist_boutique/tote.jpg`,
              altText: 'Undyed heavy canvas tote bag on a white background',
              badges: [],
              inventoryQuantity: 25,
              requiresShipping: true,
              variantsCount: 2,
            },
            {
              productId: 'sample_merino_crew',
              title: 'Merino Crew Sweater',
              slug: 'merino-crew-sweater',
              basePriceCents: 14800,
              currency: 'USD',
              mediaUrl: `${CDN}/minimalist_boutique/sweater.jpg`,
              altText: 'Folded charcoal merino crew-neck sweater',
              badges: ['New'],
              inventoryQuantity: 10,
              requiresShipping: true,
              variantsCount: 5,
            },
            {
              productId: 'sample_glass_carafe',
              title: 'Hand-Blown Glass Carafe',
              slug: 'hand-blown-glass-carafe',
              basePriceCents: 5400,
              compareAtPriceCents: 6200,
              currency: 'USD',
              mediaUrl: `${CDN}/minimalist_boutique/carafe.jpg`,
              altText: 'Clear glass water carafe with a tumbler lid',
              badges: [],
              inventoryQuantity: 3,
              requiresShipping: true,
              variantsCount: 1,
            },
          ],
          columnsDesktop: 3,
          columnsTablet: 2,
          columnsMobile: 1,
          displayCurrencies: ['USD', 'EUR', 'USDC'],
          showStockBadges: true,
          lowStockThreshold: 3,
          cardStyle: 'minimal',
          aspectRatio: '3:4',
          enableCanvasCloaking: false,
          oneClickCartEnabled: true,
          quickViewEnabled: false,
        },
      },
      {
        key: 'story',
        type: 'STORY',
        props: {
          headline: 'How we choose',
          leadParagraph: 'Use this space to explain what makes an item earn a place in your collection.',
          narrativeHtml:
            '<p>We stock a deliberately short list. Every item is something we use ourselves, made from durable materials by suppliers we know by name.</p>' +
            '<p>When something sells out, we restock it or replace it with something better. We never pad the shelves.</p>',
          gallery: [
            {
              id: 'gallery_shelf',
              url: `${CDN}/minimalist_boutique/shelf.jpg`,
              caption: 'The full collection on one shelf',
              aspectRatio: '16:9',
              isHero: true,
            },
          ],
          galleryLayout: 'grid',
        },
      },
      {
        key: 'reviews',
        type: 'TESTIMONIAL',
        props: {
          headline: 'Notes from Customers',
          subtitle: SAMPLE_TESTIMONIAL_SUBTITLE,
          testimonials: [
            sampleTestimonial('sample_review_1', 'Simple, well made, and it arrived in two days with no plastic packaging.', 5, 'Heavy Canvas Tote'),
          ],
          layout: 'single_featured',
          filterVerifiedOnly: false,
          averageRating: 5,
          totalReviewsCount: 0,
        },
      },
      {
        key: 'faq',
        type: 'FAQ',
        props: {
          headline: 'Help',
          subtitle: 'Shipping, sizing and returns.',
          categories: [],
          items: [
            {
              id: 'faq_shipping',
              question: 'How much is shipping?',
              answerHtml: '<p>Domestic shipping is a flat rate shown at checkout, and free on orders over $100.</p>',
              category: 'General',
              defaultOpen: true,
            },
            {
              id: 'faq_returns',
              question: 'Can I return an item?',
              answerHtml: '<p>Unworn, unused items can be returned within 30 days of delivery for a full refund.</p>',
              category: 'General',
              defaultOpen: false,
            },
            {
              id: 'faq_sizing',
              question: 'How do your clothes fit?',
              answerHtml: '<p>Our clothing runs true to size. Each product page lists flat measurements for every size.</p>',
              category: 'General',
              defaultOpen: false,
            },
          ],
          accordionBehavior: 'single_open',
          emitSchemaOrgJsonLd: true,
          linkedPolicies: {},
        },
      },
    ],
    footerCopyright: 'All rights reserved.',
    footerColumns: [
      { title: 'Shop', links: [{ label: 'Collection', url: '#catalog' }, { label: 'Help', url: '#faq' }] },
    ],
  };
}

function techServiceAgency(): TemplateContent {
  return {
    slugBase: 'home',
    seoDescription: 'Engineering and product studio. Book a scoped engagement with milestone-based escrow payments.',
    keywords: ['agency', 'engineering', 'consulting', 'smart contracts'],
    navLinks: [
      { label: 'Services', url: '#booking' },
      { label: 'Approach', url: '#story' },
      { label: 'Clients', url: '#reviews' },
      { label: 'FAQ', url: '#faq' },
    ],
    cartIcon: 'cart',
    body: [
      {
        key: 'hero',
        type: 'HERO',
        props: {
          badgeText: 'Now booking new engagements',
          heading: 'We design, build and ship production software.',
          headingTag: 'h1',
          subtitle: 'A senior engineering studio for web apps, APIs and smart contracts. Fixed-scope engagements paid by milestone through escrow.',
          alignment: 'left',
          primaryCta: { label: 'Book a discovery call', href: '#booking', target: '_self', actionType: 'book_service', variant: 'glow' },
          secondaryCta: { label: 'How we work', href: '#story', target: '_self', actionType: 'scroll_to', variant: 'outline' },
          background: { mediaType: 'none', videoMimeType: 'video/mp4', overlayOpacity: 0.4, autoplay: true, loop: true, muted: true },
          heightPreset: 'large_75vh',
        },
      },
      {
        key: 'booking',
        type: 'SERVICE_BOOKING',
        props: {
          serviceId: 'sample_technical_audit',
          title: 'Architecture & Security Review',
          description: 'A two-week review of your codebase, infrastructure and contracts, ending in a written report and a prioritised fix list.',
          durationMinutes: 60,
          bufferMinutesBefore: 15,
          bufferMinutesAfter: 15,
          minNoticeHours: 48,
          maxNoticeDays: 45,
          baseFeeCents: 600000,
          currency: 'USD',
          milestoneDepositBps: 2500,
          milestones: [
            { index: 0, title: 'Kickoff & Access', percentageOfFee: 25, description: 'Scope sign-off, repository and environment access' },
            { index: 1, title: 'Findings Walkthrough', percentageOfFee: 50, description: 'Live review of findings with your team' },
            { index: 2, title: 'Final Report', percentageOfFee: 25, description: 'Written report and remediation plan delivered' },
          ],
          timezoneDropdown: true,
          defaultTimezone: 'UTC',
          availableDaysOfWeek: [1, 2, 3, 4],
          dailyStartHour: 9,
          dailyEndHour: 17,
          intakeQuestionsCount: 4,
          directEscrowDeposit: true,
          mountPointId: 'yourwei-booking-scheduler',
        },
      },
      {
        key: 'story',
        type: 'STORY',
        props: {
          headline: 'How an engagement works',
          leadParagraph: 'Describe your process so clients know exactly what they are paying for at each milestone.',
          narrativeHtml:
            '<p><strong>1. Discovery.</strong> A one-hour call to understand the problem, constraints and success criteria.</p>' +
            '<p><strong>2. Fixed scope.</strong> A written proposal with deliverables, timeline and price per milestone.</p>' +
            '<p><strong>3. Delivery.</strong> Each milestone is released from escrow only when you accept the work.</p>',
          gallery: [],
          galleryLayout: 'grid',
        },
      },
      {
        key: 'reviews',
        type: 'TESTIMONIAL',
        props: {
          headline: 'Client Feedback',
          subtitle: SAMPLE_TESTIMONIAL_SUBTITLE,
          testimonials: [
            sampleTestimonial('sample_review_1', 'Clear scope, weekly updates and a report our engineers could act on immediately.', 5, 'Architecture & Security Review'),
            sampleTestimonial('sample_review_2', 'Milestone payments through escrow made it easy to get sign-off from our finance team.', 4),
          ],
          layout: 'grid',
          filterVerifiedOnly: false,
          averageRating: 5,
          totalReviewsCount: 0,
        },
      },
      {
        key: 'faq',
        type: 'FAQ',
        props: {
          headline: 'Engagement FAQ',
          subtitle: 'Scope, payment and confidentiality.',
          categories: [
            { id: 'faq_cat_payment', label: 'Payment' },
            { id: 'faq_cat_process', label: 'Process' },
          ],
          items: [
            {
              id: 'faq_payment',
              question: 'How does milestone payment work?',
              answerHtml: '<p>The deposit for the first milestone is held in escrow when you book. Each later milestone is funded and released only after you approve the delivered work.</p>',
              category: 'Payment',
              defaultOpen: true,
            },
            {
              id: 'faq_nda',
              question: 'Will you sign an NDA?',
              answerHtml: '<p>Yes. We can sign your NDA or provide our own mutual NDA before the discovery call.</p>',
              category: 'Process',
              defaultOpen: false,
            },
            {
              id: 'faq_reschedule',
              question: 'Can I reschedule a booked call?',
              answerHtml: '<p>Calls can be rescheduled up to 24 hours before the start time at no cost.</p>',
              category: 'Process',
              defaultOpen: false,
            },
          ],
          accordionBehavior: 'multiple_open',
          emitSchemaOrgJsonLd: true,
          linkedPolicies: {},
        },
      },
    ],
    footerCopyright: 'All rights reserved.',
    footerColumns: [
      { title: 'Studio', links: [{ label: 'Services', url: '#booking' }, { label: 'Approach', url: '#story' }] },
      { title: 'Support', links: [{ label: 'FAQ', url: '#faq' }] },
    ],
  };
}

function independentCreator(): TemplateContent {
  return {
    slugBase: 'home',
    seoDescription: 'Digital downloads, prints and commissions, sold directly by the creator.',
    keywords: ['creator', 'illustration', 'prints', 'commissions'],
    navLinks: [
      { label: 'Shop', url: '#catalog' },
      { label: 'Commissions', url: '#booking' },
      { label: 'About', url: '#story' },
      { label: 'FAQ', url: '#faq' },
    ],
    cartIcon: 'bag',
    body: [
      {
        key: 'hero',
        type: 'HERO',
        props: {
          badgeText: 'Commissions open',
          heading: 'Illustration, prints and digital packs, straight from the studio.',
          headingTag: 'h1',
          subtitle: 'Buy downloads and signed prints directly from the person who made them, or book a custom commission.',
          alignment: 'center',
          primaryCta: { label: 'Browse the shop', href: '#catalog', target: '_self', actionType: 'scroll_to', variant: 'primary' },
          secondaryCta: { label: 'Request a commission', href: '#booking', target: '_self', actionType: 'book_service', variant: 'outline' },
          background: {
            mediaType: 'image',
            url: `${CDN}/independent_creator/hero.jpg`,
            videoMimeType: 'video/mp4',
            overlayOpacity: 0.5,
            autoplay: true,
            loop: true,
            muted: true,
          },
          heightPreset: 'large_75vh',
        },
      },
      {
        key: 'catalog',
        type: 'PRODUCT_GRID',
        props: {
          heading: 'Shop',
          subtitle: 'Digital files are delivered instantly after payment. Prints ship within 5 business days.',
          source: 'manual',
          products: [
            {
              productId: 'sample_brush_pack',
              title: 'Ink Texture Brush Pack',
              slug: 'ink-texture-brush-pack',
              basePriceCents: 1800,
              currency: 'USD',
              mediaUrl: `${CDN}/independent_creator/brushes.jpg`,
              altText: 'Preview sheet of ink texture brush strokes',
              badges: ['Digital download'],
              inventoryQuantity: 9999,
              requiresShipping: false,
              variantsCount: 1,
            },
            {
              productId: 'sample_art_print',
              title: 'Signed Giclée Print, A3',
              slug: 'signed-giclee-print-a3',
              basePriceCents: 4500,
              currency: 'USD',
              mediaUrl: `${CDN}/independent_creator/print.jpg`,
              altText: 'Framed landscape illustration print',
              badges: ['Limited edition of 50'],
              inventoryQuantity: 50,
              requiresShipping: true,
              variantsCount: 2,
            },
            {
              productId: 'sample_process_guide',
              title: 'Process Guide: From Sketch to Final',
              slug: 'process-guide-sketch-to-final',
              basePriceCents: 2400,
              currency: 'USD',
              mediaUrl: `${CDN}/independent_creator/guide.jpg`,
              altText: 'Cover of a PDF guide showing sketch and finished illustration',
              badges: ['PDF + video'],
              inventoryQuantity: 9999,
              requiresShipping: false,
              variantsCount: 1,
            },
          ],
          columnsDesktop: 3,
          columnsTablet: 2,
          columnsMobile: 1,
          displayCurrencies: ['USD', 'BOLT', 'ETH', 'USDC'],
          showStockBadges: true,
          lowStockThreshold: 5,
          cardStyle: 'editorial',
          aspectRatio: '4:3',
          enableCanvasCloaking: false,
          oneClickCartEnabled: true,
          quickViewEnabled: true,
        },
      },
      {
        key: 'booking',
        type: 'SERVICE_BOOKING',
        props: {
          serviceId: 'sample_custom_commission',
          title: 'Custom Illustration Commission',
          description: 'A 30-minute brief call, then a finished illustration for personal or small-business use, with two rounds of revisions.',
          durationMinutes: 30,
          bufferMinutesBefore: 10,
          bufferMinutesAfter: 10,
          minNoticeHours: 24,
          maxNoticeDays: 60,
          baseFeeCents: 45000,
          currency: 'USD',
          milestoneDepositBps: 3000,
          milestones: [
            { index: 0, title: 'Brief & Deposit', percentageOfFee: 30, description: 'Reserves your slot in the queue' },
            { index: 1, title: 'Sketch Approval', percentageOfFee: 30, description: 'Composition sketch for your feedback' },
            { index: 2, title: 'Final Delivery', percentageOfFee: 40, description: 'High-resolution files delivered' },
          ],
          timezoneDropdown: true,
          defaultTimezone: 'Europe/London',
          availableDaysOfWeek: [1, 3, 5],
          dailyStartHour: 10,
          dailyEndHour: 16,
          intakeQuestionsCount: 3,
          directEscrowDeposit: true,
          mountPointId: 'yourwei-booking-scheduler',
        },
      },
      {
        key: 'story',
        type: 'STORY',
        props: {
          headline: 'About the work',
          leadParagraph: 'Introduce yourself: what you make, what you use, and what kind of commissions you enjoy.',
          narrativeHtml:
            '<p>I draw everything by hand first, then scan and finish it digitally. Selling here directly means more of each sale goes to the work, and you get the files without a platform watermark.</p>',
          gallery: [
            {
              id: 'gallery_sketchbook',
              url: `${CDN}/independent_creator/sketchbook.jpg`,
              caption: 'Pages from the current sketchbook',
              aspectRatio: '3:4',
              isHero: true,
            },
          ],
          galleryLayout: 'split_duo',
        },
      },
      {
        key: 'reviews',
        type: 'TESTIMONIAL',
        props: {
          headline: 'Kind Words',
          subtitle: SAMPLE_TESTIMONIAL_SUBTITLE,
          testimonials: [
            sampleTestimonial('sample_review_1', 'The commission process was clear from the first call, and the final piece was better than I imagined.', 5, 'Custom Illustration Commission'),
            sampleTestimonial('sample_review_2', 'The brush pack is the most natural-looking ink set I have used.', 5, 'Ink Texture Brush Pack'),
          ],
          layout: 'carousel',
          filterVerifiedOnly: false,
          averageRating: 5,
          totalReviewsCount: 0,
        },
      },
      {
        key: 'faq',
        type: 'FAQ',
        props: {
          headline: 'Questions',
          subtitle: 'Downloads, licensing and commissions.',
          categories: [],
          items: [
            {
              id: 'faq_download',
              question: 'How do I get my digital files?',
              answerHtml: '<p>A download link appears right after payment and is also sent with your receipt.</p>',
              category: 'General',
              defaultOpen: true,
            },
            {
              id: 'faq_license',
              question: 'Can I use the work commercially?',
              answerHtml: '<p>Brush packs include a commercial licence. Prints and commissions are for personal use unless a commercial licence is agreed in the brief.</p>',
              category: 'General',
              defaultOpen: false,
            },
            {
              id: 'faq_turnaround',
              question: 'How long does a commission take?',
              answerHtml: '<p>Most commissions are delivered within 3 to 4 weeks of the brief call, depending on the queue.</p>',
              category: 'General',
              defaultOpen: false,
            },
          ],
          accordionBehavior: 'single_open',
          emitSchemaOrgJsonLd: true,
          linkedPolicies: {},
        },
      },
    ],
    footerCopyright: 'All artwork and files are copyright of the creator. All rights reserved.',
    footerColumns: [
      { title: 'Shop', links: [{ label: 'Downloads & prints', url: '#catalog' }, { label: 'Commissions', url: '#booking' }] },
      { title: 'Info', links: [{ label: 'About', url: '#story' }, { label: 'FAQ', url: '#faq' }] },
    ],
    newsletterHeading: 'New releases',
  };
}

const TEMPLATE_BUILDERS: Record<SiteTemplateId, () => TemplateContent> = {
  artisan_atelier: artisanAtelier,
  minimalist_boutique: minimalistBoutique,
  tech_service_agency: techServiceAgency,
  independent_creator: independentCreator,
};

/**
 * Template copy writes same-page links as `#<block key>` ('#catalog'). The
 * compiler emits each block as `id="yw-block-<blockId>"` and a template's
 * block ids are `<templateId>_<key>`, so a bare '#catalog' matched nothing.
 * Rewrites every `#<key>` href/url (at any depth) to the real anchor and
 * refuses a key that names no body block.
 */
function resolveTemplateAnchors<T>(value: T, prefix: string, keys: ReadonlySet<string>): T {
  const fix = (url: string): string => {
    if (!url.startsWith('#') || url.length < 2) return url;
    const key = url.slice(1);
    if (!keys.has(key)) throw new Error(`Template ${prefix} links to #${key}, which is not one of its blocks`);
    return `#${blockAnchor(`${prefix}_${key}`)}`;
  };
  const walk = (v: unknown, field?: string): unknown => {
    if (typeof v === 'string') return field === 'href' || field === 'url' ? fix(v) : v;
    if (Array.isArray(v)) return v.map((x) => walk(x));
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v)) out[k] = walk(x, k);
      return out;
    }
    return v;
  };
  return walk(value) as T;
}

export function getSiteTemplate(id: SiteTemplateId): SiteTemplate {
  const template = SITE_TEMPLATES.find((t) => t.id === id);
  if (!template) {
    throw new Error(`Unknown site template id: ${String(id)}`);
  }
  return template;
}

/**
 * Builds a fresh, validated PageLayoutTree from a starter template.
 * Every call returns new objects; callers may mutate the result freely.
 */
export function createSiteFromTemplate(id: SiteTemplateId, input: CreateSiteFromTemplateInput): PageLayoutTree {
  if (!TEMPLATE_IDS.has(id)) {
    throw new Error(`Unknown site template id: ${String(id)}`);
  }
  const template = getSiteTemplate(id);
  const storeName = input.storeName.trim();
  if (!storeName) {
    throw new Error('storeName must not be empty');
  }
  const storeId = input.storeId.trim();
  if (!storeId) {
    throw new Error('storeId must not be empty');
  }
  const now = input.now ?? Date.now();
  if (!Number.isInteger(now) || now <= 0) {
    throw new Error('now must be a positive integer timestamp');
  }

  const prefix = id;
  const raw = TEMPLATE_BUILDERS[id]();
  const content = resolveTemplateAnchors(raw, prefix, new Set(raw.body.map((b) => b.key)));

  const header: HeaderBlock = {
    id: `${prefix}_header`,
    type: 'HEADER',
    order: 0,
    visible: true,
    visibility: { ...VISIBILITY },
    styles: {},
    props: {
      sticky: true,
      transparentOnHero: false,
      logoText: storeName,
      logoLinkUrl: '/',
      navLinks: content.navLinks.map((link, i) => ({
        id: `${prefix}_nav_${i}`,
        label: link.label,
        url: link.url,
        isExternal: false,
        highlight: false,
        children: [],
      })),
      currencySwitcher: { enabled: true, supportedCurrencies: ['USD', 'BOLT', 'USDC'], defaultCurrency: 'USD' },
      cartButton: { enabled: true, targetDrawerId: 'yourwei-checkout-drawer', badgeShape: 'circle', iconType: content.cartIcon },
      themeToggle: { enabled: true, showLabel: false },
    },
  };

  const blocks = content.body.map(({ key, ...draft }, i) => ({
    ...draft,
    id: `${prefix}_${key}`,
    order: i + 1,
    visible: true,
    visibility: { ...VISIBILITY },
    styles: {},
  })) as AnyBlockInstance[];

  const footer: FooterBlock = {
    id: `${prefix}_footer`,
    type: 'FOOTER',
    order: blocks.length + 1,
    visible: true,
    visibility: { ...VISIBILITY },
    styles: {},
    props: {
      storeName,
      copyrightNotice: content.footerCopyright,
      columns: content.footerColumns.map((col) => ({
        title: col.title,
        links: col.links.map((l) => ({ label: l.label, url: l.url, isExternal: false })),
      })),
      socialLinks: [],
      zeroFeeBadge: {
        enabled: true,
        badgeText: '100% Direct-to-Merchant • 0% Platform Fee Guarantee',
        tooltipText: 'Verified via YourweiEscrow.sol: PROTOCOL_FEE_BPS = 0. No intermediate platform skims or cuts.',
      },
      sovereignBadges: { zeroTrackersPromise: true, decentralizedEscrow: true, antiScrapingShieldActive: true },
      ...(content.newsletterHeading
        ? { newsletterSignup: { enabled: false, heading: content.newsletterHeading, placeholder: 'Your email address' } }
        : {}),
    },
  };

  const seoTitle = storeName.length > 70 ? storeName.slice(0, 70).trimEnd() : storeName;

  const tree = {
    version: '1.0.0' as const,
    pageId: input.pageId ?? `page_${prefix}_home`,
    storeId,
    slug: content.slugBase,
    title: storeName,
    seo: {
      title: seoTitle,
      description: content.seoDescription,
      keywords: [...content.keywords],
      robots: 'index, follow',
    },
    themeConfig: structuredClone(THEME_ARCHETYPES[template.themeArchetype]),
    header,
    blocks,
    footer,
    createdAt: now,
    updatedAt: now,
  };

  return PageLayoutTreeSchema.parse(tree);
}
