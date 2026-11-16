import {
  type BlockType,
  type BlockDefinition,
  type AnyBlockInstance,
  type RenderContext,
  AnyBlockInstanceSchema,
} from './types.js';
import {
  HeroBlockSchema,
  renderHero,
  ProductGridBlockSchema,
  renderProductGrid,
  ServiceBookingBlockSchema,
  renderServiceBooking,
  StoryBlockSchema,
  renderStory,
  TestimonialBlockSchema,
  renderTestimonial,
  FaqBlockSchema,
  renderFaq,
  HeaderBlockSchema,
  renderHeader,
  FooterBlockSchema,
  renderFooter,
  ProductDetailBlockSchema,
  renderProductDetail,
  RichTextBlockSchema,
  renderRichText,
} from './blocks/index.js';

export class BlockRegistry {
  private definitions = new Map<BlockType, BlockDefinition<any>>();

  constructor() {
    this.registerStandardBlocks();
  }

  /**
   * Registers a block definition in the registry.
   */
  register<T extends BlockType>(definition: BlockDefinition<T>): void {
    this.definitions.set(definition.type, definition);
  }

  /**
   * Retrieves definition for a given block type.
   */
  get<T extends BlockType>(type: T): BlockDefinition<T> | undefined {
    return this.definitions.get(type);
  }

  /**
   * Returns all registered block definitions.
   */
  getAll(): BlockDefinition[] {
    return Array.from(this.definitions.values());
  }

  /**
   * Validates raw data against the block schema.
   */
  validate(block: unknown): AnyBlockInstance {
    return AnyBlockInstanceSchema.parse(block);
  }

  /**
   * Dispatches rendering of a block instance to its registered renderer.
   */
  render(block: AnyBlockInstance, context: RenderContext): string {
    const validated = this.validate(block);
    const def = this.get(validated.type);
    if (!def) {
      throw new Error(`Renderer for block type "${validated.type}" not found in BlockRegistry`);
    }
    return def.render(validated, context);
  }

  /**
   * Instantiates a block with standard default properties.
   */
  createDefaultBlock(type: BlockType, id = `block_${Date.now()}`, order = 0): AnyBlockInstance {
    const def = this.get(type);
    if (!def) {
      throw new Error(`Cannot create default block: unknown type "${type}"`);
    }

    const rawInstance = {
      id,
      type,
      order,
      visible: true,
      visibility: { desktop: true, tablet: true, mobile: true },
      styles: {},
      props: structuredClone(def.defaultProps),
    };

    return this.validate(rawInstance);
  }

  private registerStandardBlocks(): void {
    // 1. HERO
    this.register({
      type: 'HERO',
      name: 'Hero Banner',
      description: 'Marquee banner with dynamic heading, CTAs, and cloaked media background.',
      schema: HeroBlockSchema,
      defaultProps: {
        badgeText: 'Direct Atelier',
        heading: 'Sovereign Craftsmanship Without Intermediaries',
        headingTag: 'h1',
        subtitle: '100% direct-to-creator commerce powered by decentralized smart contracts.',
        alignment: 'center',
        primaryCta: {
          label: 'Explore Catalog',
          href: '#catalog',
          target: '_self',
          actionType: 'navigate',
          variant: 'primary',
        },
        secondaryCta: {
          label: 'Book Consultation',
          href: '#booking',
          target: '_self',
          actionType: 'book_service',
          variant: 'outline',
        },
        background: {
          mediaType: 'none',
          overlayOpacity: 0.4,
          videoMimeType: 'video/mp4',
          autoplay: true,
          loop: true,
          muted: true,
        },
        heightPreset: 'large_75vh',
      },
      render: (b, ctx) => renderHero(b, ctx),
    });

    // 2. PRODUCT_GRID
    this.register({
      type: 'PRODUCT_GRID',
      name: 'Product Grid',
      description: 'Responsive merchandise showcase with crypto/fiat pricing and 1-click cart.',
      schema: ProductGridBlockSchema,
      defaultProps: {
        heading: 'Catalog & Goods',
        subtitle: 'Direct from the creator with 0% platform extraction.',
        source: 'all',
        products: [],
        columnsDesktop: 3,
        columnsTablet: 2,
        columnsMobile: 1,
        displayCurrencies: ['USD', 'BOLT', 'USDC'],
        showStockBadges: true,
        lowStockThreshold: 3,
        cardStyle: 'standard',
        aspectRatio: '1:1',
        enableCanvasCloaking: true,
        oneClickCartEnabled: true,
        quickViewEnabled: true,
      },
      render: (b, ctx) => renderProductGrid(b, ctx),
    });

    // 3. SERVICE_BOOKING
    this.register({
      type: 'SERVICE_BOOKING',
      name: 'Service Booking Scheduler',
      description: 'Timezone-aware appointment booking with milestone escrow deposits.',
      schema: ServiceBookingBlockSchema,
      defaultProps: {
        serviceId: 'srv_consultation',
        title: 'Atelier Creative Consultation',
        description: 'One-on-one bespoke consultation and commission briefing.',
        durationMinutes: 60,
        bufferMinutesBefore: 15,
        bufferMinutesAfter: 15,
        minNoticeHours: 24,
        maxNoticeDays: 60,
        baseFeeCents: 15000,
        currency: 'USD',
        milestoneDepositBps: 3000,
        milestones: [
          { index: 0, title: 'Initial Project Deposit', percentageOfFee: 30, description: 'Secures calendar slot and initial materials' },
          { index: 1, title: 'Atelier Midpoint Review', percentageOfFee: 40, description: 'Review work-in-progress drafts and prototypes' },
          { index: 2, title: 'Final Handover & Release', percentageOfFee: 30, description: 'Delivery of completed artisan assets' },
        ],
        timezoneDropdown: true,
        defaultTimezone: 'America/New_York',
        availableDaysOfWeek: [1, 2, 3, 4, 5],
        dailyStartHour: 9,
        dailyEndHour: 17,
        intakeQuestionsCount: 0,
        directEscrowDeposit: true,
        mountPointId: 'yourwei-booking-scheduler',
      },
      render: (b, ctx) => renderServiceBooking(b, ctx),
    });

    // 4. STORY
    this.register({
      type: 'STORY',
      name: 'Artisan Story',
      description: 'Narrative craftsmanship chronicle with atelier gallery and Boltevm proof-of-creation badge.',
      schema: StoryBlockSchema,
      defaultProps: {
        headline: 'The Atelier Philosophy',
        leadParagraph: 'Every artifact is shaped by hand with archival patience and cryptographic provenance.',
        narrativeHtml: '<p>Founded on the premise of radical sovereignty, we bypass predatory extractive platforms.</p>',
        gallery: [],
        galleryLayout: 'split_duo',
      },
      render: (b, ctx) => renderStory(b, ctx),
    });

    // 5. TESTIMONIAL
    this.register({
      type: 'TESTIMONIAL',
      name: 'Customer Endorsements',
      description: 'Customer reviews anchored to on-chain escrow receipts.',
      schema: TestimonialBlockSchema,
      defaultProps: {
        headline: 'Collector Endorsements',
        subtitle: 'All reviews anchored to verified decentralized escrow releases.',
        testimonials: [],
        layout: 'grid',
        filterVerifiedOnly: true,
        averageRating: 5.0,
        totalReviewsCount: 0,
      },
      render: (b, ctx) => renderTestimonial(b, ctx),
    });

    // 6. FAQ
    this.register({
      type: 'FAQ',
      name: 'Store Policies & FAQ',
      description: 'Accessible accordion with Schema.org FAQPage JSON-LD.',
      schema: FaqBlockSchema,
      defaultProps: {
        headline: 'Frequently Answered Inquiries',
        subtitle: 'Transparent policies, 0% fee extraction, and non-custodial protection.',
        categories: [],
        items: [],
        accordionBehavior: 'single_open',
        emitSchemaOrgJsonLd: true,
        linkedPolicies: {},
      },
      render: (b, ctx) => renderFaq(b, ctx),
    });

    // 7. HEADER
    this.register({
      type: 'HEADER',
      name: 'Header Navigation',
      description: 'Sticky navigation with logo, nav links, currency switcher, and cart counter.',
      schema: HeaderBlockSchema,
      defaultProps: {
        sticky: true,
        transparentOnHero: false,
        logoText: 'Sovereign Atelier',
        logoLinkUrl: '/',
        navLinks: [
          { id: 'nav_catalog', label: 'Catalog', url: '#catalog', isExternal: false, highlight: false, children: [] },
          { id: 'nav_story', label: 'Craft & Story', url: '#story', isExternal: false, highlight: false, children: [] },
          { id: 'nav_booking', label: 'Services', url: '#booking', isExternal: false, highlight: false, children: [] },
          { id: 'nav_faq', label: 'Policies', url: '#faq', isExternal: false, highlight: false, children: [] },
        ],
        currencySwitcher: {
          enabled: true,
          supportedCurrencies: ['USD', 'BOLT', 'USDC'],
          defaultCurrency: 'USD',
        },
        cartButton: {
          enabled: true,
          targetDrawerId: 'yourwei-checkout-drawer',
          badgeShape: 'circle',
          iconType: 'bag',
        },
        themeToggle: {
          enabled: true,
          showLabel: false,
        },
      },
      render: (b, ctx) => renderHeader(b, ctx),
    });

    // 8. FOOTER
    this.register({
      type: 'FOOTER',
      name: 'Footer & Disclosures',
      description: 'Footer with legal disclosures, copyright, and 0% platform fee guarantee badge.',
      schema: FooterBlockSchema,
      defaultProps: {
        storeName: 'Sovereign Merchant Atelier',
        copyrightNotice: 'All rights reserved. Self-hosted sovereign node.',
        columns: [],
        socialLinks: [],
        zeroFeeBadge: {
          enabled: true,
          badgeText: '100% Direct-to-Merchant • 0% Platform Fee Guarantee',
          tooltipText: 'Verified via YourweiEscrow.sol: PROTOCOL_FEE_BPS = 0. No intermediate platform skims or cuts.',
        },
        sovereignBadges: {
          zeroTrackersPromise: true,
          decentralizedEscrow: true,
          antiScrapingShieldActive: true,
        },
      },
      render: (b, ctx) => renderFooter(b, ctx),
    });

    // 9. PRODUCT_DETAIL
    this.register({
      type: 'PRODUCT_DETAIL',
      name: 'Product Detail',
      description: 'Single product with image, price, stock messaging, add-to-cart and Product JSON-LD.',
      schema: ProductDetailBlockSchema,
      defaultProps: {
        productId: 'product',
        slug: 'product',
        title: 'Product',
        description: '',
        priceCents: 0,
        currency: 'USD',
        imageAlt: '',
        inventory: null,
        kind: 'physical',
        lowStockThreshold: 3,
        emitSchemaOrgJsonLd: true,
      },
      render: (b, ctx) => renderProductDetail(b, ctx),
    });

    // 10. RICH_TEXT
    this.register({
      type: 'RICH_TEXT',
      name: 'Rich Text',
      description: 'Escaped headings, paragraphs, lists and links (no raw HTML).',
      schema: RichTextBlockSchema,
      defaultProps: {
        headingTag: 'h1',
        nodes: [],
        maxWidth: 'narrow',
      },
      render: (b, ctx) => renderRichText(b, ctx),
    });
  }
}

export const defaultBlockRegistry = new BlockRegistry();
