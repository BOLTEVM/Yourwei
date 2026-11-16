import { describe, expect, it } from 'bun:test';
import {
  HtmlCompiler,
  atelierEarthTheme,
  type PageLayoutTree,
  ZeroTrackerGuard,
  RUNTIME_ACTIONS,
  buildClientRuntimeScript,
} from '../src/index.js';

describe('HtmlCompiler & Edge SSR', () => {
  const fullStoreTree: PageLayoutTree = {
    version: '1.0.0',
    pageId: 'page_atelier_main',
    storeId: 'store_ceramic_works',
    slug: 'home',
    title: 'Kurogane Atelier — Master Stoneware',
    seo: {
      title: 'Kurogane Atelier',
      description: 'Handcrafted stoneware ceramics without platform extraction.',
      canonicalUrl: 'https://kurogane.yourwei.store',
      ogImageUrl: 'https://cdn.yourwei.store/og/kurogane.jpg',
      keywords: ['ceramics', 'pottery', 'atelier', 'boltevm'],
      robots: 'index, follow',
    },
    themeConfig: atelierEarthTheme,
    header: {
      id: 'header_block',
      type: 'HEADER',
      order: 0,
      visible: true,
      visibility: { desktop: true, tablet: true, mobile: true },
      styles: {},
      props: {
        sticky: true,
        transparentOnHero: false,
        logoText: 'Kurogane Atelier',
        logoLinkUrl: '/',
        navLinks: [
          { id: 'n1', label: 'Catalog', url: '#catalog', isExternal: false, highlight: false, children: [] },
          { id: 'n2', label: 'Story', url: '#story', isExternal: false, highlight: false, children: [] },
          { id: 'n3', label: 'Services', url: '#services', isExternal: false, highlight: false, children: [] },
          { id: 'n4', label: 'FAQ', url: '#faq', isExternal: false, highlight: false, children: [] },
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
    },
    blocks: [
      {
        id: 'hero_block',
        type: 'HERO',
        order: 1,
        visible: true,
        visibility: { desktop: true, tablet: true, mobile: true },
        styles: {},
        props: {
          badgeText: 'Direct Kiln 2026',
          heading: 'Honest Earth. Unbroken Fire.',
          headingTag: 'h1',
          subtitle: 'Direct-to-patron pottery without marketplace taxes.',
          alignment: 'center',
          primaryCta: {
            label: 'View Collection',
            href: '#catalog',
            target: '_self',
            actionType: 'navigate',
            variant: 'primary',
          },
          secondaryCta: {
            label: 'Book Studio Visit',
            href: '#services',
            target: '_self',
            actionType: 'book_service',
            variant: 'outline',
          },
          background: {
            mediaType: 'cloaked_canvas',
            url: 'https://cdn.yourwei.store/kurogane/hero.jpg',
            cloakedUrl: 'https://cdn.yourwei.store/kurogane/hero_cloaked.jpg',
            canvasSeed: 'seed_hero_kurogane',
            overlayOpacity: 0.45,
            videoMimeType: 'video/mp4',
            autoplay: true,
            loop: true,
            muted: true,
          },
          heightPreset: 'large_75vh',
        },
      },
      {
        id: 'product_grid_block',
        type: 'PRODUCT_GRID',
        order: 2,
        visible: true,
        visibility: { desktop: true, tablet: true, mobile: true },
        styles: {},
        props: {
          heading: 'Selected Vessels & Cups',
          subtitle: 'Hand-thrown stoneware finished with natural wood ash glaze.',
          source: 'all',
          products: [
            {
              productId: 'prod_tea_bowl_01',
              title: 'Shino-Glazed Chawan',
              slug: 'shino-glazed-chawan',
              basePriceCents: 12000,
              currency: 'USD',
              cryptoPrices: { BOLT: '350.0', USDC: '120.00' },
              mediaUrl: 'https://cdn.yourwei.store/kurogane/chawan.jpg',
              cloakedMediaUrl: 'https://cdn.yourwei.store/kurogane/chawan_cloaked.jpg',
              canvasSeed: 'seed_chawan_01',
              altText: 'Japanese Shino tea bowl with natural crackle',
              badges: ['Rare Batch'],
              inventoryQuantity: 2,
              requiresShipping: true,
              variantsCount: 1,
            },
          ],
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
      },
      {
        id: 'service_booking_block',
        type: 'SERVICE_BOOKING',
        order: 3,
        visible: true,
        visibility: { desktop: true, tablet: true, mobile: true },
        styles: {},
        props: {
          serviceId: 'srv_clay_masterclass',
          title: 'Intensive Kiln & Glaze Residency',
          description: 'A 3-day immersive masterclass in wood-fired stoneware formulation.',
          durationMinutes: 180,
          bufferMinutesBefore: 30,
          bufferMinutesAfter: 30,
          minNoticeHours: 48,
          maxNoticeDays: 90,
          baseFeeCents: 75000,
          currency: 'USD',
          milestoneDepositBps: 3000,
          milestones: [
            { index: 0, title: 'Studio Bench Reservation', percentageOfFee: 30, description: 'Locks dates and materials' },
            { index: 1, title: 'Firing & Reduction', percentageOfFee: 40, description: 'Kiln loading and reduction pass' },
            { index: 2, title: 'Cooling & Packaging', percentageOfFee: 30, description: 'Final inspection and shipment' },
          ],
          timezoneDropdown: true,
          defaultTimezone: 'America/New_York',
          availableDaysOfWeek: [2, 3, 4],
          dailyStartHour: 10,
          dailyEndHour: 16,
          intakeQuestionsCount: 2,
          directEscrowDeposit: true,
          mountPointId: 'yourwei-booking-scheduler',
        },
      },
      {
        id: 'story_block',
        type: 'STORY',
        order: 4,
        visible: true,
        visibility: { desktop: true, tablet: true, mobile: true },
        styles: {},
        props: {
          headline: 'Two Decades of Slow Clay',
          leadParagraph: 'We believe functional pottery binds daily nourishment to geological time.',
          narrativeHtml: '<p>Every bowl is formed from unrefined stoneware dug from the surrounding valley.</p>',
          author: {
            name: 'Kenji Kurogane',
            role: 'Founder & Ceramicist',
            bio: 'Ceramicist and founder.',
            avatarUrl: 'https://cdn.yourwei.store/kurogane/kenji.jpg',
            walletAddress: '0x1111222233334444555566667777888899990000',
          },
          gallery: [
            {
              id: 'gal_1',
              url: 'https://cdn.yourwei.store/kurogane/kiln.jpg',
              caption: 'The anagama kiln chamber during peak firing',
              aspectRatio: '4:3',
              isHero: true,
            },
          ],
          galleryLayout: 'split_duo',
          proofOfCreation: {
            enabled: true,
            contractAddress: '0x1234567890123456789012345678901234567890',
            contentHashHex: '0x' + 'aa'.repeat(32),
            creatorAddress: '0x1111222233334444555566667777888899990000',
            timestamp: 1718000000000,
            badgeText: 'Verified Boltevm Prior-Art',
            verificationTooltip: 'Anchored on-chain against AI scraping',
          },
        },
      },
      {
        id: 'testimonial_block',
        type: 'TESTIMONIAL',
        order: 5,
        visible: true,
        visibility: { desktop: true, tablet: true, mobile: true },
        styles: {},
        props: {
          headline: 'From Our Patrons',
          subtitle: 'Real reviews backed by on-chain release transactions.',
          testimonials: [
            {
              id: 't_kenji_1',
              authorName: 'Marcus Vance',
              date: '2026-01-15',
              rating: 5,
              reviewText: 'The balance in the hand is peerless. Truly museum-grade craftsmanship.',
              verification: {
                isVerifiedBuyer: true,
                network: 'Boltevm Mainnet',
                buyerAddressMasked: '0x88c...b31f',
                verificationBadgeLabel: 'Verified On-Chain Purchase',
              },
            },
          ],
          layout: 'grid',
          filterVerifiedOnly: true,
          averageRating: 5.0,
          totalReviewsCount: 1,
        },
      },
      {
        id: 'faq_block',
        type: 'FAQ',
        order: 6,
        visible: true,
        visibility: { desktop: true, tablet: true, mobile: true },
        styles: {},
        props: {
          headline: 'Shipping & Studio Guarantees',
          subtitle: 'Full clarity on zero fees, safe transit, and non-custodial protection.',
          categories: [{ id: 'c1', label: 'General' }],
          items: [
            {
              id: 'faq_1',
              question: 'What if a piece is damaged during transit?',
              answerHtml: '<p>Every order is escrow-protected via YourweiEscrow.sol. You are immediately refunded or sent a replacement.</p>',
              category: 'General',
              defaultOpen: true,
            },
          ],
          accordionBehavior: 'single_open',
          emitSchemaOrgJsonLd: true,
          linkedPolicies: {},
        },
      },
    ],
    footer: {
      id: 'footer_block',
      type: 'FOOTER',
      order: 7,
      visible: true,
      visibility: { desktop: true, tablet: true, mobile: true },
      styles: {},
      props: {
        storeName: 'Kurogane Atelier',
        copyrightNotice: 'Handmade in Kyoto. Powered by Boltevm.',
        columns: [
          {
            title: 'Explore',
            links: [
              { label: 'Catalog', url: '#catalog', isExternal: false },
              { label: 'Story', url: '#story', isExternal: false },
            ],
          },
        ],
        socialLinks: [
          { platform: 'twitter', url: 'https://x.com/kurogane', label: 'Twitter' },
        ],
        zeroFeeBadge: {
          enabled: true,
          badgeText: '100% Direct-to-Merchant • 0% Platform Fee Guarantee',
          tooltipText: 'Verified via YourweiEscrow.sol: PROTOCOL_FEE_BPS = 0',
        },
        sovereignBadges: {
          zeroTrackersPromise: true,
          decentralizedEscrow: true,
          antiScrapingShieldActive: true,
        },
      },
    },
    createdAt: 1718000000000,
    updatedAt: 1718000000000,
  };

  it('compiles a complete 8-block PageLayoutTree into valid semantic HTML5', () => {
    const result = HtmlCompiler.compile(fullStoreTree);

    expect(result.html).toContain('<!DOCTYPE html>');
    expect(result.html).toContain('<html lang="en">');
    expect(result.html).toContain('<header id="yw-block-header_block"');
    expect(result.html).toContain('<main id="main-content">');
    expect(result.html).toContain('<section id="yw-block-hero_block"');
    expect(result.html).toContain('<section id="yw-block-product_grid_block"');
    expect(result.html).toContain('<section id="yw-block-service_booking_block"');
    expect(result.html).toContain('<section id="yw-block-story_block"');
    expect(result.html).toContain('<section id="yw-block-testimonial_block"');
    expect(result.html).toContain('<section id="yw-block-faq_block"');
    expect(result.html).toContain('<footer id="yw-block-footer_block"');
    expect(result.title).toBe('Kurogane Atelier');
  });

  describe('Zero-Tracker Guarantee Enforcement', () => {
    it('completely strips third-party tracking scripts injected via user content or CSS', () => {
      const maliciousTree: PageLayoutTree = {
        ...structuredClone(fullStoreTree),
        customCss: '/* Custom styles */\n<script src="https://hotjar.com/c/hotjar-123.js"></script>',
      };

      // Inject malicious tracking script into heading
      (maliciousTree.blocks[0]!.props as Record<string, unknown>).heading = 'Injected <script src="https://www.googletagmanager.com/gtag/js?id=G-HACKED"></script> Heading';

      const result = HtmlCompiler.compile(maliciousTree);

      // Verify no tracking script remains in output
      expect(result.html).not.toContain('googletagmanager.com');
      expect(result.html).not.toContain('hotjar.com');
      expect(result.html).toContain('<!-- Zero-Tracker Guard: Removed disallowed tracking script -->');
    });

    it('ZeroTrackerGuard blocks all known surveillance domains', () => {
      const badHtml = `
        <div>Content</div>
        <script src="https://connect.facebook.net/en_US/fbevents.js"></script>
        <script src="https://analytics.tiktok.com/i18n/pixel/sdk.js"></script>
        <img src="https://google-analytics.com/collect?v=1" />
      `;

      const cleaned = ZeroTrackerGuard.scanAndCleanHtml(badHtml);
      expect(cleaned).not.toContain('connect.facebook.net');
      expect(cleaned).not.toContain('analytics.tiktok.com');
      expect(cleaned).not.toContain('google-analytics.com');
      expect(cleaned).toContain('<!-- Zero-Tracker Guard: Removed disallowed tracking script -->');
      expect(cleaned).toContain('<!-- Zero-Tracker Guard: Removed tracking pixel/beacon -->');
    });
  });

  describe('Image cloaking (deterrence only, not protection)', () => {
    it('renders cloaked media as a plain lazy <img> with alt, plus data attributes for a future scrambled source', () => {
      const result = HtmlCompiler.compile(fullStoreTree);

      expect(result.html).not.toContain('<canvas');
      expect(result.html).not.toContain('function unscrambleAll()');
      expect(result.html).toContain(
        '<img src="https://cdn.yourwei.store/kurogane/chawan.jpg" alt="Japanese Shino tea bowl with natural crackle" loading="lazy"',
      );
      expect(result.html).toContain('data-yw-cloak="deterrence-only"');
      expect(result.html).toContain('data-yw-cloak-seed="seed_chawan_01"');
      expect(result.html).toContain('data-yw-cloak-tiles="16"');
      expect(result.html).toContain('data-yw-scrambled-src="https://cdn.yourwei.store/kurogane/chawan_cloaked.jpg"');
      // hero background and story gallery too
      expect(result.html).toContain('<img src="https://cdn.yourwei.store/kurogane/hero.jpg" alt="Honest Earth. Unbroken Fire."');
      expect(result.html).toContain('alt="The anagama kiln chamber during peak firing" loading="lazy"');
    });

    it('omits cloak data attributes when anti-scraping is disabled', () => {
      const result = HtmlCompiler.compile(fullStoreTree, { enableAntiScraping: false });

      expect(result.html).not.toContain('<canvas');
      expect(result.html).not.toContain('data-yw-cloak');
      expect(result.html).toContain('src="https://cdn.yourwei.store/kurogane/hero.jpg"');
    });

    it('injects a hidden honeypot link (deterrence only)', () => {
      const result = HtmlCompiler.compile(fullStoreTree);

      expect(result.html).toContain('/api/honeypot-trap/');
      expect(result.html).toContain('style="display:none!important');
      expect(result.html).toContain('rel="nofollow"');
    });
  });

  describe('Dynamic Mount Points & Sovereign Guarantees', () => {
    it('mounts the checkout drawer titled "Your cart" with both rails when enabled', () => {
      const result = HtmlCompiler.compile(fullStoreTree, { payments: { fiat: true, crypto: true } });

      expect(result.html).toContain('id="yourwei-checkout-drawer"');
      expect(result.html).toContain('<h2 id="yourwei-drawer-title" style="margin:0;font-size:1.25rem;">Your cart</h2>');
      expect(result.html).not.toContain('Artisan Bag');
      expect(result.html).toContain('data-action="checkout-crypto"');
      expect(result.html).toContain('data-action="checkout-fiat"');
      expect(result.html).toContain('id="yourwei-checkout-email"');
      expect(result.html).toContain('id="yourwei-live"');
      expect(result.html).toContain('aria-live="polite"');
    });

    it('mounts service booking scheduler with timezone dropdown and milestones', () => {
      const result = HtmlCompiler.compile(fullStoreTree);

      expect(result.html).toContain('id="yourwei-booking-scheduler"');
      expect(result.html).toContain('id="yourwei-timezone-select"');
      expect(result.html).toContain('Studio Bench Reservation');
    });

    it('emits Schema.org FAQPage JSON-LD for search engine indexing', () => {
      const result = HtmlCompiler.compile(fullStoreTree);

      expect(result.html).toContain(`<script type="application/ld+json" nonce="${result.nonce}">`);
      expect(result.html).toMatch(/"@type":\s*"FAQPage"/);
      expect(result.html).toContain('What if a piece is damaged during transit?');
    });
  });

  describe('Payment rails and honesty', () => {
    const drawerOf = (html: string) => html.slice(html.indexOf('<aside id="yourwei-checkout-drawer"'), html.indexOf('</aside>'));

    it('shows only the fiat rail when only fiat is enabled, and no escrow claim', () => {
      const { html } = HtmlCompiler.compile(fullStoreTree, { payments: { fiat: true, crypto: false } });
      const drawer = drawerOf(html);
      expect(drawer).toContain('data-action="checkout-fiat"');
      expect(drawer).not.toContain('data-action="checkout-crypto"');
      expect(drawer).not.toContain('YourweiEscrow.sol');
      expect(html).toContain('Add to Bag');
    });

    it('shows only the crypto rail, with the escrow line, when only crypto is enabled', () => {
      const { html } = HtmlCompiler.compile(fullStoreTree, { payments: { fiat: false, crypto: true } });
      const drawer = drawerOf(html);
      expect(drawer).toContain('data-action="checkout-crypto"');
      expect(drawer).not.toContain('data-action="checkout-fiat"');
      expect(drawer).not.toContain('id="yourwei-checkout-email"');
      expect(drawer).toContain('YourweiEscrow.sol');
      expect(drawer).not.toContain('All transactions protected');
    });

    it('with no rail enabled, add-to-cart buttons say the store is not taking orders', () => {
      const { html } = HtmlCompiler.compile(fullStoreTree);
      const drawer = drawerOf(html);
      expect(drawer).not.toContain('data-action="checkout-crypto"');
      expect(drawer).not.toContain('data-action="checkout-fiat"');
      expect(drawer).toContain('This store is not taking orders yet.');
      expect(html).not.toContain('Add to Bag');
      expect(html).toMatch(/data-action="add-to-cart"[^>]*disabled aria-disabled="true">Not taking orders yet<\/button>/);
    });

    it('renders the fee line only via the explicit option and never a fake crypto conversion', () => {
      const plain = drawerOf(HtmlCompiler.compile(fullStoreTree, { payments: { fiat: true, crypto: true } }).html);
      expect(plain).not.toContain('0% platform fee');
      expect(plain).not.toContain('0% Platform Fee Extraction');
      expect(plain).not.toContain('Crypto Equivalent');
      expect(plain).not.toContain('BOLT');

      const withFee = drawerOf(HtmlCompiler.compile(fullStoreTree, {
        payments: { fiat: true, crypto: true }, showZeroPlatformFeeNotice: true,
      }).html);
      expect(withFee).toContain('0% platform fee');
    });

    it('every data-action in the compiled page has a runtime handler', () => {
      const { html } = HtmlCompiler.compile(fullStoreTree, { payments: { fiat: true, crypto: true } });
      const used = new Set([...html.matchAll(/data-action="([^"]+)"/g)].map((m) => m[1] as string));
      expect(used.size).toBeGreaterThan(5);
      const runtime = buildClientRuntimeScript({ storeId: 's', api: '/api/commerce', rails: { fiat: true, crypto: true } });
      const handlerRe = (action: string) => new RegExp(`["']${action}["']\\s*:\\s*function`);
      for (const action of used) {
        expect(RUNTIME_ACTIONS as readonly string[]).toContain(action);
        expect(runtime).toMatch(handlerRe(action));
      }
      for (const action of RUNTIME_ACTIONS) expect(runtime).toMatch(handlerRe(action));
    });
  });

  describe('CSP nonce', () => {
    it('generates a nonce per compile and puts it on every inline script and the CSP', () => {
      const a = HtmlCompiler.compile(fullStoreTree);
      const b = HtmlCompiler.compile(fullStoreTree);
      expect(a.nonce).not.toBe(b.nonce);
      expect(a.nonce).toMatch(/^[A-Za-z0-9_-]{24}$/);
      const csp = a.headers['Content-Security-Policy'] as string;
      expect(csp).toContain(`script-src 'self' 'nonce-${a.nonce}'`);
      expect(csp).not.toContain("script-src 'self' 'unsafe-inline'");
      expect(csp).toContain("style-src 'self' 'unsafe-inline'");

      const scripts = [...a.html.matchAll(/<script\b[^>]*>/g)].map((m) => m[0]);
      expect(scripts.length).toBeGreaterThanOrEqual(2); // runtime + FAQ JSON-LD
      for (const tag of scripts) expect(tag).toContain(`nonce="${a.nonce}"`);
    });

    it('uses a caller-supplied nonce and rejects malformed ones', () => {
      const nonce = 'abcdEFGH1234_-xyzABCD';
      const r = HtmlCompiler.compile(fullStoreTree, { nonce });
      expect(r.nonce).toBe(nonce);
      expect(r.html).toContain(`<script nonce="${nonce}">`);
      expect(r.headers['Content-Security-Policy']).toContain(`'nonce-${nonce}'`);
      expect(() => HtmlCompiler.compile(fullStoreTree, { nonce: "x' 'unsafe-inline" })).toThrow();
      expect(() => HtmlCompiler.getEdgeHeaders('short')).toThrow();
    });

    it('does not nonce a script injected through merchant HTML', () => {
      const tree = structuredClone(fullStoreTree);
      const story = tree.blocks.find((b) => b.type === 'STORY')!;
      (story.props as Record<string, unknown>).narrativeHtml = '<p>hi</p><script>alert(1)</script>';
      const r = HtmlCompiler.compile(tree);
      expect(r.html).not.toContain(`<script nonce="${r.nonce}">alert(1)`);
      const injected = [...r.html.matchAll(/<script\b[^>]*>alert\(1\)/g)].map((m) => m[0]);
      for (const tag of injected) expect(tag).not.toContain('nonce=');
    });

    it('getEdgeHeaders() without a nonce allows no inline script at all', () => {
      const csp = HtmlCompiler.getEdgeHeaders()['Content-Security-Policy'] as string;
      expect(csp).toContain("script-src 'self';");
    });
  });

  describe('Edge Delivery Headers', () => {
    it('returns hardened headers with Content-Security-Policy and Cache-Control', () => {
      const headers = HtmlCompiler.getEdgeHeaders();

      expect(headers['Content-Type']).toBe('text/html; charset=utf-8');
      expect(headers['Cache-Control']).toContain('s-maxage=86400');
      expect(headers['X-Frame-Options']).toBe('SAMEORIGIN');
      expect(headers['X-Content-Type-Options']).toBe('nosniff');
      expect(headers['Content-Security-Policy']).toContain("default-src 'self'");
    });
  });
});
