import { describe, expect, it } from 'bun:test';
import {
  defaultBlockRegistry,
  PageLayoutTreeSerializer,
  addBlock,
  removeBlock,
  reorderBlocks,
  updateBlockProps,
  duplicateBlock,
  type PageLayoutTree,
  HeroBlockSchema,
  ProductGridBlockSchema,
  ServiceBookingBlockSchema,
  StoryBlockSchema,
  TestimonialBlockSchema,
  FaqBlockSchema,
  HeaderBlockSchema,
  FooterBlockSchema,
  atelierEarthTheme,
} from '../src/index.js';

describe('BlockRegistry and Block Schemas', () => {
  it('registers all 10 standard blocks in defaultBlockRegistry', () => {
    const allDefs = defaultBlockRegistry.getAll();
    expect(allDefs.length).toBe(10);
    expect(allDefs.map((d) => d.type)).toContain('PRODUCT_DETAIL');
    expect(allDefs.map((d) => d.type)).toContain('RICH_TEXT');

    const types = allDefs.map((d) => d.type);
    expect(types).toContain('HERO');
    expect(types).toContain('PRODUCT_GRID');
    expect(types).toContain('SERVICE_BOOKING');
    expect(types).toContain('STORY');
    expect(types).toContain('TESTIMONIAL');
    expect(types).toContain('FAQ');
    expect(types).toContain('HEADER');
    expect(types).toContain('FOOTER');
  });

  it('creates valid default block instances for all 8 types', () => {
    const blockTypes = [
      'HERO',
      'PRODUCT_GRID',
      'SERVICE_BOOKING',
      'STORY',
      'TESTIMONIAL',
      'FAQ',
      'HEADER',
      'FOOTER',
    ] as const;

    for (const type of blockTypes) {
      const block = defaultBlockRegistry.createDefaultBlock(type, `test_${type.toLowerCase()}`);
      expect(block.id).toBe(`test_${type.toLowerCase()}`);
      expect(block.type).toBe(type);
      expect(block.visible).toBe(true);
      expect(block.props).toBeDefined();

      // Ensure validate passes
      const validated = defaultBlockRegistry.validate(block);
      expect(validated.type).toBe(type);
    }
  });

  it('rejects unknown block types in createDefaultBlock', () => {
    expect(() => {
      defaultBlockRegistry.createDefaultBlock('UNKNOWN_TYPE' as any);
    }).toThrow('unknown type');
  });

  describe('HeroBlock Schema & Validation', () => {
    it('validates a complete HeroBlock', () => {
      const hero = HeroBlockSchema.parse({
        id: 'hero_1',
        type: 'HERO',
        order: 0,
        visible: true,
        visibility: { desktop: true, tablet: true, mobile: true },
        styles: { backgroundColor: '#FAF7F2' },
        props: {
          badgeText: 'Handcrafted Atelier',
          heading: 'Timeless Stoneware Pottery',
          headingTag: 'h1',
          subtitle: 'Direct from the kiln in Kyoto.',
          alignment: 'center',
          primaryCta: {
            label: 'Shop Vases',
            href: '/products/vases',
            target: '_self',
            actionType: 'navigate',
            variant: 'primary',
          },
          secondaryCta: {
            label: 'Book Studio Tour',
            href: '#booking',
            target: '_self',
            actionType: 'book_service',
            variant: 'outline',
          },
          background: {
            mediaType: 'image',
            url: 'https://cdn.yourwei.store/pottery/hero.jpg',
            overlayOpacity: 0.5,
          },
          heightPreset: 'full_screen',
        },
      });

      expect(hero.props.heading).toBe('Timeless Stoneware Pottery');
      expect(hero.props.alignment).toBe('center');
      expect(hero.props.primaryCta?.variant).toBe('primary');
    });

    it('rejects overlayOpacity outside 0-1', () => {
      expect(() => {
        HeroBlockSchema.parse({
          id: 'hero_bad',
          type: 'HERO',
          order: 0,
          props: {
            heading: 'Bad Hero',
            background: { overlayOpacity: 1.5 },
          },
        });
      }).toThrow();
    });
  });

  describe('ProductGridBlock Schema & Validation', () => {
    it('validates ProductGridBlock and rejects negative prices', () => {
      const validGrid = ProductGridBlockSchema.parse({
        id: 'grid_1',
        type: 'PRODUCT_GRID',
        order: 1,
        props: {
          heading: 'Featured Ceramics',
          columnsDesktop: 4,
          products: [
            {
              productId: 'prod_1',
              title: 'Obsidian Mug',
              slug: 'obsidian-mug',
              basePriceCents: 4500,
              compareAtPriceCents: 5500,
              currency: 'USD',
              cryptoPrices: { BOLT: '125.0', USDC: '45.00' },
              mediaUrl: 'https://cdn.yourwei.store/pottery/mug.webp',
              badges: ['Bestseller'],
              inventoryQuantity: 5,
              requiresShipping: true,
              variantsCount: 1,
            },
          ],
        },
      });

      expect(validGrid.props.products.length).toBe(1);
      expect(validGrid.props.products[0]?.basePriceCents).toBe(4500);

      // Rejection of negative price
      expect(() => {
        ProductGridBlockSchema.parse({
          id: 'grid_bad',
          type: 'PRODUCT_GRID',
          order: 1,
          props: {
            products: [
              {
                productId: 'prod_bad',
                title: 'Bad Price Product',
                slug: 'bad-product',
                basePriceCents: -500,
                mediaUrl: 'https://cdn.yourwei.store/pottery/bad.webp',
              },
            ],
          },
        });
      }).toThrow();
    });

    it('rejects desktop columns greater than 6', () => {
      expect(() => {
        ProductGridBlockSchema.parse({
          id: 'grid_bad_cols',
          type: 'PRODUCT_GRID',
          order: 1,
          props: {
            columnsDesktop: 8,
          },
        });
      }).toThrow();
    });
  });

  describe('ServiceBookingBlock Schema & Validation', () => {
    it('validates service booking parameters and rejects invalid milestone Bps', () => {
      const validBooking = ServiceBookingBlockSchema.parse({
        id: 'booking_1',
        type: 'SERVICE_BOOKING',
        order: 2,
        props: {
          serviceId: 'srv_throwing_class',
          title: 'Wheel Throwing Masterclass',
          durationMinutes: 90,
          bufferMinutesBefore: 15,
          bufferMinutesAfter: 15,
          baseFeeCents: 18000,
          currency: 'USD',
          milestoneDepositBps: 5000, // 50%
          milestones: [
            { index: 0, title: 'Deposit', percentageOfFee: 50 },
            { index: 1, title: 'Session Completion', percentageOfFee: 50 },
          ],
        },
      });

      expect(validBooking.props.durationMinutes).toBe(90);
      expect(validBooking.props.milestoneDepositBps).toBe(5000);

      // Rejection of deposit Bps > 10000 (100%)
      expect(() => {
        ServiceBookingBlockSchema.parse({
          id: 'booking_bad',
          type: 'SERVICE_BOOKING',
          order: 2,
          props: {
            serviceId: 'srv_bad',
            title: 'Bad Booking',
            baseFeeCents: 10000,
            milestoneDepositBps: 15000,
          },
        });
      }).toThrow();
    });
  });

  describe('StoryBlock Schema & Validation', () => {
    it('validates Boltevm Proof of Creation badge and rejects invalid 32-byte hash', () => {
      const validStory = StoryBlockSchema.parse({
        id: 'story_1',
        type: 'STORY',
        order: 3,
        props: {
          headline: 'Born from Raw Earth',
          leadParagraph: 'Our ceramics use hand-harvested wild clay.',
          narrativeHtml: '<p>Every bowl is turned on a kick-wheel.</p>',
          proofOfCreation: {
            enabled: true,
            contractAddress: '0x1234567890123456789012345678901234567890',
            contentHashHex: '0x' + 'ab'.repeat(32),
            creatorAddress: '0x0987654321098765432109876543210987654321',
            timestamp: 1718000000000,
            badgeText: 'Verified Boltevm Prior-Art',
            verificationTooltip: 'Anchored on-chain',
          },
        },
      });

      expect(validStory.props.proofOfCreation?.badgeText).toBe('Verified Boltevm Prior-Art');

      // Rejection of invalid hash (not 32 bytes hex)
      expect(() => {
        StoryBlockSchema.parse({
          id: 'story_bad',
          type: 'STORY',
          order: 3,
          props: {
            headline: 'Bad Story',
            narrativeHtml: '<p>Bad</p>',
            proofOfCreation: {
              enabled: true,
              contentHashHex: '0xnot32bytes',
              creatorAddress: '0x0987654321098765432109876543210987654321',
              timestamp: 1718000000000,
            },
          },
        });
      }).toThrow('Must be 32-byte hex hash');
    });
  });

  describe('TestimonialBlock Schema & Validation', () => {
    it('validates customer reviews and rejects ratings outside 1-5', () => {
      const validTestimonial = TestimonialBlockSchema.parse({
        id: 'testimonial_1',
        type: 'TESTIMONIAL',
        order: 4,
        props: {
          headline: 'Collector Reflections',
          testimonials: [
            {
              id: 't_1',
              authorName: 'Evelyn Reed',
              rating: 5,
              reviewText: 'The texture of the glazed celadon tea set is extraordinary.',
              verification: {
                isVerifiedBuyer: true,
                network: 'Boltevm Mainnet',
                buyerAddressMasked: '0x88f...12a9',
                verificationBadgeLabel: 'Verified On-Chain Purchase',
              },
            },
          ],
        },
      });

      expect(validTestimonial.props.testimonials.length).toBe(1);

      // Rejection of rating 6
      expect(() => {
        TestimonialBlockSchema.parse({
          id: 'test_bad',
          type: 'TESTIMONIAL',
          order: 4,
          props: {
            testimonials: [
              {
                id: 't_bad',
                authorName: 'Bad Reviewer',
                rating: 6,
                reviewText: 'Too many stars',
              },
            ],
          },
        });
      }).toThrow();
    });
  });

  describe('FaqBlock Schema & Validation', () => {
    it('validates FAQ items and accordion settings', () => {
      const validFaq = FaqBlockSchema.parse({
        id: 'faq_1',
        type: 'FAQ',
        order: 5,
        props: {
          headline: 'Shipping & Care Guide',
          items: [
            {
              id: 'faq_item_1',
              question: 'How do you pack fragile ceramics?',
              answerHtml: '<p>Every piece is nestled in recycled honeycomb wrap.</p>',
              category: 'Shipping',
              defaultOpen: true,
            },
          ],
          accordionBehavior: 'single_open',
          emitSchemaOrgJsonLd: true,
        },
      });

      expect(validFaq.props.items[0]?.question).toBe('How do you pack fragile ceramics?');
      expect(validFaq.props.emitSchemaOrgJsonLd).toBe(true);
    });
  });

  describe('HeaderBlock & FooterBlock Schemas', () => {
    it('validates HeaderBlock with navigation and currency switcher', () => {
      const header = HeaderBlockSchema.parse({
        id: 'header_main',
        type: 'HEADER',
        order: 0,
        props: {
          sticky: true,
          logoText: 'Kyoto Kiln',
          navLinks: [
            { id: 'l1', label: 'Works', url: '#catalog', isExternal: false, highlight: false, children: [] },
          ],
          currencySwitcher: {
            enabled: true,
            supportedCurrencies: ['USD', 'BOLT'],
            defaultCurrency: 'USD',
          },
          cartButton: {
            enabled: true,
            targetDrawerId: 'yourwei-checkout-drawer',
            badgeShape: 'circle',
            iconType: 'bag',
          },
        },
      });

      expect(header.props.logoText).toBe('Kyoto Kiln');
      expect(header.props.currencySwitcher.supportedCurrencies).toContain('BOLT');
    });

    it('validates FooterBlock with 0% platform fee guarantee badge', () => {
      const footer = FooterBlockSchema.parse({
        id: 'footer_main',
        type: 'FOOTER',
        order: 99,
        props: {
          storeName: 'Kyoto Kiln Atelier',
          copyrightNotice: 'Handmade with sovereign pride.',
          zeroFeeBadge: {
            enabled: true,
            badgeText: '100% Direct-to-Merchant • 0% Platform Fee Guarantee',
            tooltipText: 'Verified via YourweiEscrow.sol: PROTOCOL_FEE_BPS = 0',
          },
        },
      });

      expect(footer.props.storeName).toBe('Kyoto Kiln Atelier');
      expect(footer.props.zeroFeeBadge.enabled).toBe(true);
    });
  });
});

describe('PageLayoutTree Serialization & AST Operations', () => {
  const sampleTree: PageLayoutTree = {
    version: '1.0.0',
    pageId: 'page_home',
    storeId: 'store_kyoto_ceramics',
    slug: 'home',
    title: 'Kyoto Kiln — Sovereign Ceramics',
    seo: {
      title: 'Kyoto Kiln Ceramics',
      description: 'Handcrafted Japanese pottery without platform extraction',
      keywords: ['pottery', 'ceramics', 'kyoto'],
      robots: 'index, follow',
    },
    themeConfig: atelierEarthTheme,
    header: defaultBlockRegistry.createDefaultBlock('HEADER', 'header_1') as any,
    blocks: [
      defaultBlockRegistry.createDefaultBlock('HERO', 'hero_1', 0),
      defaultBlockRegistry.createDefaultBlock('PRODUCT_GRID', 'grid_1', 1),
    ],
    footer: defaultBlockRegistry.createDefaultBlock('FOOTER', 'footer_1') as any,
    createdAt: 1718000000000,
    updatedAt: 1718000000000,
  };

  it('serializes and deserializes PageLayoutTree with deep equality', () => {
    const jsonStr = PageLayoutTreeSerializer.serialize(sampleTree, true);
    expect(jsonStr).toContain('store_kyoto_ceramics');

    const deserialized = PageLayoutTreeSerializer.deserialize(jsonStr);
    expect(deserialized.pageId).toBe(sampleTree.pageId);
    expect(deserialized.storeId).toBe(sampleTree.storeId);
    expect(deserialized.slug).toBe(sampleTree.slug);
    expect(deserialized.blocks.length).toBe(2);
    expect(deserialized.blocks[0]?.type).toBe('HERO');
    expect(deserialized.blocks[1]?.type).toBe('PRODUCT_GRID');
  });

  it('throws descriptive error on malformed PageLayoutTree JSON', () => {
    const invalidJson = JSON.stringify({
      version: '1.0.0',
      pageId: 'page_home',
      slug: 'INVALID SLUG WITH SPACES', // Violates slug regex
    });

    expect(() => {
      PageLayoutTreeSerializer.deserialize(invalidJson);
    }).toThrow('Invalid PageLayoutTree JSON');
  });

  describe('Immutable Tree Operations', () => {
    it('addBlock inserts a block at specific index and re-indexes', () => {
      const newBlock = defaultBlockRegistry.createDefaultBlock('FAQ', 'faq_new', 0);
      const updated = addBlock(sampleTree, newBlock, 1);

      expect(updated.blocks.length).toBe(3);
      expect(updated.blocks[0]?.id).toBe('hero_1');
      expect(updated.blocks[1]?.id).toBe('faq_new');
      expect(updated.blocks[2]?.id).toBe('grid_1');

      // Verify order indices
      expect(updated.blocks[0]?.order).toBe(0);
      expect(updated.blocks[1]?.order).toBe(1);
      expect(updated.blocks[2]?.order).toBe(2);
    });

    it('removeBlock removes a block and re-indexes remaining blocks', () => {
      const updated = removeBlock(sampleTree, 'hero_1');
      expect(updated.blocks.length).toBe(1);
      expect(updated.blocks[0]?.id).toBe('grid_1');
      expect(updated.blocks[0]?.order).toBe(0);
    });

    it('reorderBlocks shifts blocks correctly', () => {
      const reordered = reorderBlocks(sampleTree, 0, 1);
      expect(reordered.blocks[0]?.id).toBe('grid_1');
      expect(reordered.blocks[1]?.id).toBe('hero_1');
      expect(reordered.blocks[0]?.order).toBe(0);
      expect(reordered.blocks[1]?.order).toBe(1);
    });

    it('updateBlockProps updates properties and re-validates', () => {
      const updated = updateBlockProps(sampleTree, 'hero_1', {
        heading: 'New Elevated Heading',
      });

      const hero = updated.blocks.find((b) => b.id === 'hero_1');
      expect((hero?.props as any).heading).toBe('New Elevated Heading');
    });

    it('duplicateBlock creates an adjacent copy with a new ID', () => {
      const duplicated = duplicateBlock(sampleTree, 'hero_1');
      expect(duplicated.blocks.length).toBe(3);
      expect(duplicated.blocks[0]?.id).toBe('hero_1');
      expect(duplicated.blocks[1]?.id).toContain('hero_1_copy_');
      expect(duplicated.blocks[2]?.id).toBe('grid_1');
      expect(duplicated.blocks[1]?.order).toBe(1);
      expect(duplicated.blocks[2]?.order).toBe(2);
    });
  });
});

describe('FAQ JSON-LD escaping', () => {
  it('cannot be broken out of with </script> in merchant content', async () => {
    const { renderFaq, FaqBlockSchema } = await import('../src/blocks/faq.js');
    const block = FaqBlockSchema.parse({
      id: 'faq_x', type: 'FAQ', order: 0,
      props: { heading: 'Q', items: [{ id: 'q1', question: 'evil</script><script>alert(1)</script>', answerHtml: '<p>a</p>' }] },
    });
    const html = renderFaq(block, { storeId: 's' });
    expect(html).toContain('application/ld+json');
    const ld = html.slice(html.indexOf('application/ld+json'));
    expect(ld.indexOf('</script>')).toBe(ld.lastIndexOf('</script>'));
    expect(html).not.toContain('<script>alert(1)');
  });
});

describe('rich text sanitizer', () => {
  it('keeps formatting and strips scripts, handlers, iframes, forms and bad links', async () => {
    const { sanitizeRichHtml } = await import('../src/compiler/sanitize.js');
    const out = sanitizeRichHtml(
      '<p onclick="x()">Hi <strong>there</strong></p><script>alert(1)</script><iframe src="//evil"></iframe>' +
      '<form action="https://evil"><input name="pw"></form><a href="javascript:alert(1)">bad</a>' +
      '<a href="https://ok.example/x">ok</a><img src=x onerror=alert(1)><!-- c --><svg><script>1</script></svg>'
    );
    expect(out).toContain('<p>Hi <strong>there</strong></p>');
    expect(out).toContain('<a href="https://ok.example/x" rel="noopener noreferrer nofollow" target="_blank">ok</a>');
    expect(out).toContain('<a>bad</a>');
    for (const bad of ['<script', 'onclick', 'onerror', '<iframe', '<form', '<input', '<img', 'javascript:', '<svg', '<!--']) {
      expect(out).not.toContain(bad);
    }
  });
  it('closes unbalanced tags and escapes stray angle brackets', async () => {
    const { sanitizeRichHtml } = await import('../src/compiler/sanitize.js');
    expect(sanitizeRichHtml('<p><em>a < b')).toBe('<p><em>a &lt; b</em></p>');
    expect(sanitizeRichHtml('&lt;script&gt;')).toBe('&lt;script&gt;');
  });
});
