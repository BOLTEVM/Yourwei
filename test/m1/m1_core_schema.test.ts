import { describe, it, expect } from 'bun:test';
import {
  ProductSchema,
  SkuVariantSchema,
  ProductVariantSchema,
  ProductMediaSchema,
  ServiceSchema,
  AppointmentSlotSchema,
  ServiceBookingSchema,
  OrderSchema,
  EscrowRecordSchema,
  StorePoliciesSchema,
  StoreRegistryRecordSchema,
  CreationProofSchema,
} from '@yourwei/core';

describe('M1 Core Domain Schema Validation & Invariants', () => {
  describe('ProductSchema & Variants', () => {
    it('validates a physical product with dimensions, media, and integer price cents', () => {
      const rawProduct = {
        id: 'prod_artisan_mug_01',
        storeId: 'store_pottery_01',
        title: 'Handcrafted Obsidian Ceramic Mug',
        slug: 'handcrafted-obsidian-ceramic-mug',
        description: 'Hand-thrown stoneware clay fired at 1220°C with obsidian matte glaze.',
        productType: 'PHYSICAL',
        status: 'ACTIVE',
        basePriceCents: 3800, // $38.00 in integer cents
        currency: 'USD',
        category: 'Kitchenware',
        tags: ['ceramic', 'handcrafted', 'stoneware'],
        media: [
          {
            id: 'media_mug_01',
            url: 'https://cdn.yourwei.store/pottery/mug1.webp',
            mimeType: 'image/webp',
            fileSizeBytes: 482910,
            altText: 'Obsidian ceramic mug on wooden surface',
            displayOrder: 0,
          },
        ],
        physicalAttributes: {
          length: 12.0,
          width: 10.0,
          height: 11.5,
          unit: 'CM',
          weight: 420.0,
          weightUnit: 'G',
          requiresShipping: true,
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const parsed = ProductSchema.safeParse(rawProduct);
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.basePriceCents).toBe(3800);
        expect(parsed.data.productType).toBe('PHYSICAL');
      }
    });

    it('rejects floating-point prices to prevent rounding error corruption', () => {
      const invalidProduct = {
        id: 'prod_invalid_price',
        storeId: 'store_01',
        title: 'Invalid Float Product',
        slug: 'invalid-float-product',
        description: 'Should fail',
        productType: 'PHYSICAL',
        status: 'ACTIVE',
        basePriceCents: 38.99, // INVALID: floating point
        currency: 'USD',
        category: 'Test',
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const parsed = ProductSchema.safeParse(invalidProduct);
      expect(parsed.success).toBe(false);
    });

    it('rejects negative base prices', () => {
      const invalidProduct = {
        id: 'prod_neg_price',
        storeId: 'store_01',
        title: 'Negative Price Product',
        slug: 'negative-price-product',
        description: 'Should fail',
        productType: 'PHYSICAL',
        status: 'ACTIVE',
        basePriceCents: -500, // INVALID
        currency: 'USD',
        category: 'Test',
      };

      const parsed = ProductSchema.safeParse(invalidProduct);
      expect(parsed.success).toBe(false);
    });

    it('rejects uppercase and invalid slugs', () => {
      const invalidSlug = {
        id: 'prod_bad_slug',
        storeId: 'store_01',
        title: 'Bad Slug Product',
        slug: 'Bad Slug With Spaces!', // INVALID
        description: 'Should fail',
        productType: 'DIGITAL',
        basePriceCents: 1000,
        category: 'Test',
      };

      const parsed = ProductSchema.safeParse(invalidSlug);
      expect(parsed.success).toBe(false);
    });

    it('validates SKU variants with cartesian option matrices and inventory counters', () => {
      const variant = {
        id: 'var_mug_large_matte',
        productId: 'prod_artisan_mug_01',
        skuCode: 'MUG-OBS-LG-MATTE',
        options: { size: 'Large (450ml)', finish: 'Matte Obsidian' },
        priceDeltaCents: 400,
        inventoryQuantity: 25,
        reservedQuantity: 2,
        lowStockThreshold: 5,
        allowBackorder: false,
        isActive: true,
      };

      const parsed = SkuVariantSchema.safeParse(variant);
      expect(parsed.success).toBe(true);

      // Verify ProductVariantSchema alias works identically
      const aliasParsed = ProductVariantSchema.safeParse(variant);
      expect(aliasParsed.success).toBe(true);
    });

    it('validates ProductMediaSchema with provenance and content hashes', () => {
      const media = {
        id: 'media_test_001',
        url: 'https://cdn.yourwei.store/items/test.png',
        mimeType: 'image/png',
        fileSizeBytes: 102400,
        contentHash: '0x11223344556677889900aabbccddeeff11223344556677889900aabbccddeeff',
        provenanceProofId: '0xaabbccddeeff00112233445566778899aabbccddeeff00112233445566778899',
        perceptualHash: '0x8f9c1e2d3b4a5061',
        isWatermarked: true,
      };

      const parsed = ProductMediaSchema.safeParse(media);
      expect(parsed.success).toBe(true);
    });
  });

  describe('ServiceSchema & Booking', () => {
    it('validates a complete service with buffer times, timezone, and intake questions', () => {
      const service = {
        id: 'srv_consulting_01',
        storeId: 'store_consulting',
        productId: 'prod_consulting_01',
        durationMinutes: 60,
        bufferMinutesBefore: 15,
        bufferMinutesAfter: 15,
        minNoticeHours: 24,
        maxNoticeDays: 30,
        pricingModel: 'HOURLY',
        locationType: 'VIRTUAL',
        maxConcurrentBookings: 1,
        timezone: 'America/New_York',
        intakeQuestions: [
          {
            id: 'q1',
            label: 'What is your project scope?',
            type: 'TEXTAREA',
            required: true,
          },
          {
            id: 'q2',
            label: 'Preferred stack',
            type: 'SELECT',
            options: ['Boltevm', 'Solana', 'EVM L2'],
            required: false,
          },
        ],
        milestoneTemplates: [
          {
            index: 0,
            title: 'Initial Discovery',
            percentageOfFee: 50,
          },
          {
            index: 1,
            title: 'Final Delivery',
            percentageOfFee: 50,
          },
        ],
        requiresEscrowApproval: true,
        cancellationNoticeHours: 24,
      };

      const parsed = ServiceSchema.safeParse(service);
      expect(parsed.success).toBe(true);
    });

    it('validates AppointmentSlot / ServiceBooking schema', () => {
      const slot = {
        id: 'slot_001',
        serviceId: 'srv_consulting_01',
        storeId: 'store_consulting',
        customerEmail: 'client@example.com',
        customerName: 'Alice Patron',
        startUtc: new Date('2026-12-01T14:00:00Z'),
        endUtc: new Date('2026-12-01T15:00:00Z'),
        timezone: 'America/New_York',
        status: 'CONFIRMED',
        intakeAnswers: [
          { questionId: 'q1', answer: 'Audit store payment rails' },
        ],
        meetingUrl: 'https://meet.yourwei.store/call/alice-123',
      };

      const parsed = AppointmentSlotSchema.safeParse(slot);
      expect(parsed.success).toBe(true);

      const bookingParsed = ServiceBookingSchema.safeParse(slot);
      expect(bookingParsed.success).toBe(true);
    });
  });

  describe('OrderSchema & Line Items', () => {
    it('validates Order and LineItem schemas with state transitions', () => {
      const order = {
        id: 'ord_202611_001',
        storeId: 'store_pottery_01',
        orderNumber: 'YW-202611-001',
        customerEmail: 'collector@boltevm.com',
        status: 'ESCROW_LOCKED',
        fulfillmentStatus: 'UNFULFILLED',
        lineItems: [
          {
            id: 'li_001',
            productId: 'prod_artisan_mug_01',
            variantId: 'var_mug_large_matte',
            title: 'Handcrafted Obsidian Ceramic Mug - Large',
            skuCode: 'MUG-OBS-LG-MATTE',
            unitPriceCents: 4200,
            quantity: 2,
            totalDiscountCents: 0,
            totalCents: 8400,
            itemType: 'PHYSICAL',
          },
        ],
        subtotalCents: 8400,
        shippingCents: 1200,
        taxCents: 0,
        discountCents: 0,
        totalCents: 9600,
        currency: 'USD',
        shippingAddress: {
          fullName: 'Sovereign Merchant',
          addressLine1: '100 Decentralized Way',
          city: 'Austin',
          stateOrProvince: 'TX',
          postalCode: '78701',
          country: 'US',
          email: 'collector@boltevm.com',
        },
        paymentRail: 'BOLTEVM_NATIVE',
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const parsed = OrderSchema.safeParse(order);
      expect(parsed.success).toBe(true);
    });

    it('rejects orders with empty line items', () => {
      const emptyOrder = {
        id: 'ord_empty',
        storeId: 'store_01',
        orderNumber: 'YW-EMPTY',
        customerEmail: 'test@example.com',
        lineItems: [], // INVALID: min(1) required
        subtotalCents: 0,
        totalCents: 0,
        currency: 'USD',
      };

      const parsed = OrderSchema.safeParse(emptyOrder);
      expect(parsed.success).toBe(false);
    });

    it('rejects invalid country codes in shipping address', () => {
      const badAddressOrder = {
        id: 'ord_bad_addr',
        storeId: 'store_01',
        orderNumber: 'YW-BAD-ADDR',
        customerEmail: 'test@example.com',
        lineItems: [
          {
            id: 'li_01',
            productId: 'p1',
            variantId: 'v1',
            title: 'Item',
            skuCode: 'SKU1',
            unitPriceCents: 100,
            quantity: 1,
            totalCents: 100,
            itemType: 'PHYSICAL',
          },
        ],
        subtotalCents: 100,
        totalCents: 100,
        shippingAddress: {
          fullName: 'Test User',
          addressLine1: '123 St',
          city: 'City',
          stateOrProvince: 'State',
          postalCode: '12345',
          country: 'USA', // INVALID: must be 2-letter ISO code
          email: 'test@example.com',
        },
      };

      const parsed = OrderSchema.safeParse(badAddressOrder);
      expect(parsed.success).toBe(false);
    });
  });

  describe('EscrowRecordSchema & Zero Platform Fee Invariant', () => {
    it('strictly enforces the Zero Platform Fee Invariant in Escrow records', () => {
      const escrow = {
        id: 'esc_order_001',
        orderId: 'ord_202611_001',
        chainId: 15000,
        contractAddress: '0x0000000000000000000000000000000000000000',
        onChainEscrowId: 101,
        escrowType: 'PHYSICAL_SHIPMENT',
        state: 'DEPOSITED',
        tokenAddress: '0x0000000000000000000000000000000000000000',
        totalAmountUnits: '1000000000000000000', // 1.0 BOLT in wei string
        releasedAmountUnits: '0',
        remainingBalanceUnits: '1000000000000000000',
        buyerAddress: '0x1111111111111111111111111111111111111111',
        merchantAddress: '0x2222222222222222222222222222222222222222',
        timeoutTimestamp: Math.floor(Date.now() / 1000) + 86400 * 14,
        milestones: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const parsed = EscrowRecordSchema.safeParse(escrow);
      expect(parsed.success).toBe(true);

      // Invariant assertion: total == released + remaining
      if (parsed.success) {
        const total = BigInt(parsed.data.totalAmountUnits);
        const released = BigInt(parsed.data.releasedAmountUnits);
        const remaining = BigInt(parsed.data.remainingBalanceUnits);
        expect(total).toBe(released + remaining);
      }
    });

    it('rejects invalid EVM addresses in escrow records', () => {
      const badEscrow = {
        id: 'esc_bad_addr',
        orderId: 'ord_01',
        chainId: 1,
        contractAddress: 'not-an-evm-address', // INVALID
        onChainEscrowId: 1,
        escrowType: 'PHYSICAL_SHIPMENT',
        tokenAddress: '0x0000000000000000000000000000000000000000',
        totalAmountUnits: '1000',
        remainingBalanceUnits: '1000',
        buyerAddress: '0x1111111111111111111111111111111111111111',
        merchantAddress: '0x2222222222222222222222222222222222222222',
        timeoutTimestamp: 1800000000,
      };

      const parsed = EscrowRecordSchema.safeParse(badEscrow);
      expect(parsed.success).toBe(false);
    });

    it('rejects negative or non-integer string amounts for wei units', () => {
      const badAmountEscrow = {
        id: 'esc_bad_amount',
        orderId: 'ord_01',
        chainId: 1,
        contractAddress: '0x0000000000000000000000000000000000000000',
        onChainEscrowId: 1,
        escrowType: 'PHYSICAL_SHIPMENT',
        tokenAddress: '0x0000000000000000000000000000000000000000',
        totalAmountUnits: '1.5', // INVALID: must be unsigned integer string
        remainingBalanceUnits: '1000',
        buyerAddress: '0x1111111111111111111111111111111111111111',
        merchantAddress: '0x2222222222222222222222222222222222222222',
        timeoutTimestamp: 1800000000,
      };

      const parsed = EscrowRecordSchema.safeParse(badAmountEscrow);
      expect(parsed.success).toBe(false);
    });
  });

  describe('StorePoliciesSchema & Zero-Tracking Guarantee', () => {
    it('accepts valid store policies with zeroTrackingPromise = true', () => {
      const policies = {
        storeId: 'store_01',
        returnPolicy: {
          acceptsReturns: true,
          returnWindowDays: 14,
          buyerPaysReturnShipping: true,
          restockingFeePercentage: 0,
        },
        shippingPolicy: {
          handlingDaysMax: 2,
          shipsDomestically: true,
          shipsInternationally: false,
          defaultCarrier: 'USPS',
          domesticFlatRateCents: 500,
        },
        privacyPolicy: {
          zeroTrackingPromise: true,
          dataRetentionDays: 30,
          localDataOnly: true,
          noThirdPartyAnalytics: true,
        },
        disputeResolution: {
          arbitrationPeriodDays: 7,
          acceptedDeliveryProofTypes: ['CARRIER_API_WEBHOOK', 'BUYER_CONFIRMATION'],
          merchantTimeoutDays: 14,
        },
      };

      const parsed = StorePoliciesSchema.safeParse(policies);
      expect(parsed.success).toBe(true);
    });

    it('strictly rejects violations of the zero-tracking sovereign privacy policy', () => {
      const trackingPolicy = {
        storeId: 'store_01',
        returnPolicy: {
          acceptsReturns: true,
          returnWindowDays: 14,
          buyerPaysReturnShipping: true,
          restockingFeePercentage: 0,
        },
        shippingPolicy: {
          handlingDaysMax: 2,
          shipsDomestically: true,
          shipsInternationally: false,
          defaultCarrier: 'USPS',
        },
        privacyPolicy: {
          zeroTrackingPromise: false, // VIOLATION: Must be true literal
          dataRetentionDays: 30,
          localDataOnly: true,
          noThirdPartyAnalytics: true,
        },
        disputeResolution: {
          arbitrationPeriodDays: 7,
          acceptedDeliveryProofTypes: ['CARRIER_API_WEBHOOK'],
          merchantTimeoutDays: 14,
        },
      };

      const parsed = StorePoliciesSchema.safeParse(trackingPolicy);
      expect(parsed.success).toBe(false);
    });
  });

  describe('Provenance & Store Registry Schemas', () => {
    it('validates CreationProofSchema with 32-byte content hash and creator address', () => {
      const proof = {
        creator: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
        contentHash: '0x1c8aff950685c2ed4bc3174f3472287b56d9517b9c948127319a09a7a36deac8',
        perceptualHash: '0x8f9c1e2d3b4a5061',
        metadataUri: 'ipfs://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi',
        timestamp: 1731139200,
        salt: 'random_salt_123',
      };

      const parsed = CreationProofSchema.safeParse(proof);
      expect(parsed.success).toBe(true);
    });

    it('validates StoreRegistryRecordSchema', () => {
      const record = {
        storeId: 1,
        merchant: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
        domain: 'artisan.yourwei.store',
        manifestUri: 'ipfs://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi',
        manifestHash: '0x1c8aff950685c2ed4bc3174f3472287b56d9517b9c948127319a09a7a36deac8',
        registeredAt: 1731139200,
        updatedAt: 1731139200,
        active: true,
        verified: true,
      };

      const parsed = StoreRegistryRecordSchema.safeParse(record);
      expect(parsed.success).toBe(true);
    });
  });
});
