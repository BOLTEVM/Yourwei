import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import {
  ProductSchema,
  SkuVariantSchema,
  OrderSchema,
  OrderAddressSchema,
  OrderLineItemSchema,
  EscrowRecordSchema,
} from '@yourwei/core';
import {
  createDatabaseClient,
  sqliteSchema,
  postgresSchema,
  runMigrations,
  eq,
} from '@yourwei/database';
import fs from 'node:fs';
import path from 'node:path';

describe('M1 Adversarial Stress Test Harness', () => {

  // ==========================================================================
  // SECTION 1: ZOD SCHEMA FUZZING & ADVERSARIAL INPUTS
  // ==========================================================================
  describe('1. Zod Schema Fuzzing', () => {

    describe('1.1 Postal Code & Address Fuzzing', () => {
      const validAddressBase = {
        fullName: 'Adversarial Tester',
        addressLine1: '404 Invariant Way',
        city: 'Metropolis',
        stateOrProvince: 'NY',
        country: 'US',
        email: 'tester@yourwei.store',
      };

      it('rejects empty postal code', () => {
        const result = OrderAddressSchema.safeParse({
          ...validAddressBase,
          postalCode: '',
        });
        expect(result.success).toBe(false);
      });

      it('rejects non-string postal codes (null, number, object)', () => {
        expect(OrderAddressSchema.safeParse({ ...validAddressBase, postalCode: 10001 }).success).toBe(false);
        expect(OrderAddressSchema.safeParse({ ...validAddressBase, postalCode: null }).success).toBe(false);
        expect(OrderAddressSchema.safeParse({ ...validAddressBase, postalCode: {} }).success).toBe(false);
        expect(OrderAddressSchema.safeParse({ ...validAddressBase, postalCode: undefined }).success).toBe(false);
      });

      it('rejects arbitrary oversized postal codes (> 20 chars)', () => {
        const oversizedPostal = 'A'.repeat(50000); // 50KB string
        const result = OrderAddressSchema.safeParse({
          ...validAddressBase,
          postalCode: oversizedPostal,
        });
        expect(result.success).toBe(false);
      });

      it('accepts whitespace-only postal codes when within length bounds', () => {
        const result = OrderAddressSchema.safeParse({
          ...validAddressBase,
          postalCode: '     ',
        });
        expect(result.success).toBe(true);
      });

      it('rejects oversized SQL injection payloads (> 20 chars)', () => {
        const result = OrderAddressSchema.safeParse({
          ...validAddressBase,
          postalCode: "'; DROP TABLE orders; -- <script>alert(1)</script>",
        });
        expect(result.success).toBe(false);
      });
    });

    describe('1.2 Negative & Float Price Cents Fuzzing', () => {
      const validProductBase = {
        id: 'prod_fuzz_01',
        storeId: 'store_fuzz',
        title: 'Fuzzing Target',
        slug: 'fuzzing-target',
        description: 'Testing numeric bounds',
        productType: 'PHYSICAL',
        status: 'ACTIVE',
        currency: 'USD',
        category: 'Test',
      };

      it('rejects negative base prices in ProductSchema', () => {
        expect(ProductSchema.safeParse({ ...validProductBase, basePriceCents: -1 }).success).toBe(false);
        expect(ProductSchema.safeParse({ ...validProductBase, basePriceCents: -999999 }).success).toBe(false);
        expect(ProductSchema.safeParse({ ...validProductBase, basePriceCents: -0.01 }).success).toBe(false);
      });

      it('rejects floating-point cents in ProductSchema', () => {
        expect(ProductSchema.safeParse({ ...validProductBase, basePriceCents: 10.5 }).success).toBe(false);
        expect(ProductSchema.safeParse({ ...validProductBase, basePriceCents: 0.0001 }).success).toBe(false);
        expect(ProductSchema.safeParse({ ...validProductBase, basePriceCents: Math.PI }).success).toBe(false);
      });

      it('rejects NaN, Infinity, -Infinity in basePriceCents', () => {
        expect(ProductSchema.safeParse({ ...validProductBase, basePriceCents: NaN }).success).toBe(false);
        expect(ProductSchema.safeParse({ ...validProductBase, basePriceCents: Infinity }).success).toBe(false);
        expect(ProductSchema.safeParse({ ...validProductBase, basePriceCents: -Infinity }).success).toBe(false);
      });

      it('rejects negative unitPriceCents, totalCents, and subtotalCents in OrderSchema', () => {
        const lineItem = {
          id: 'li_1',
          productId: 'p1',
          variantId: 'v1',
          title: 'Item',
          skuCode: 'SKU1',
          unitPriceCents: -100, // INVALID
          quantity: 1,
          totalCents: 100,
          itemType: 'PHYSICAL',
        };

        const resLine = OrderLineItemSchema.safeParse(lineItem);
        expect(resLine.success).toBe(false);

        const order = {
          id: 'ord_1',
          storeId: 's1',
          orderNumber: 'YW-1',
          customerEmail: 'test@example.com',
          lineItems: [{ ...lineItem, unitPriceCents: 100 }],
          subtotalCents: -500, // INVALID
          totalCents: -500, // INVALID
          currency: 'USD',
        };
        expect(OrderSchema.safeParse(order).success).toBe(false);
      });

      it('allows priceDeltaCents in SkuVariant to be negative (intended discount offset)', () => {
        const variant = {
          id: 'var_1',
          productId: 'p1',
          skuCode: 'SKU-OFF',
          options: { size: 'S' },
          priceDeltaCents: -500, // -$5.00 discount for smaller size
        };
        const res = SkuVariantSchema.safeParse(variant);
        expect(res.success).toBe(true);
      });
    });

    describe('1.3 Currency Code Validation Fuzzing', () => {
      it('rejects non-ISO alphabetic currency codes in ProductSchema', () => {
        const invalidCurrencies = ['usd', '123', '$$$', '   ', 'U D', 'eur'];
        for (const code of invalidCurrencies) {
          const res = ProductSchema.safeParse({
            id: 'p_curr',
            storeId: 's1',
            title: 'Curr Test',
            slug: 'curr-test',
            description: 'Test',
            productType: 'PHYSICAL',
            basePriceCents: 1000,
            currency: code,
            category: 'Test',
          });
          expect(res.success).toBe(false);
        }
      });

      it('rejects currencies with length != 3', () => {
        expect(ProductSchema.safeParse({ id: 'p1', storeId: 's1', title: 'T', slug: 't', description: 'd', productType: 'PHYSICAL', basePriceCents: 100, category: 'c', currency: 'US' }).success).toBe(false);
        expect(ProductSchema.safeParse({ id: 'p1', storeId: 's1', title: 'T', slug: 't', description: 'd', productType: 'PHYSICAL', basePriceCents: 100, category: 'c', currency: 'USDT' }).success).toBe(false);
        expect(ProductSchema.safeParse({ id: 'p1', storeId: 's1', title: 'T', slug: 't', description: 'd', productType: 'PHYSICAL', basePriceCents: 100, category: 'c', currency: '' }).success).toBe(false);
      });
    });

    describe('1.4 Oversized Arrays & Denial-of-Service Fuzzing', () => {
      it('rejects unbounded tags array exceeding maximum bound (> 100 items)', () => {
        const giantTags = Array.from({ length: 5000 }, (_, i) => `tag_${i}`);
        const res = ProductSchema.safeParse({
          id: 'p_tags',
          storeId: 's1',
          title: 'Tags Test',
          slug: 'tags-test',
          description: 'Test',
          productType: 'PHYSICAL',
          basePriceCents: 1000,
          category: 'Test',
          tags: giantTags,
        });
        expect(res.success).toBe(false);
      });

      it('rejects unbounded lineItems array in OrderSchema exceeding maximum bound (> 500 items)', () => {
        const giantLineItems = Array.from({ length: 1000 }, (_, i) => ({
          id: `li_${i}`,
          productId: `prod_${i}`,
          variantId: `var_${i}`,
          title: `Item ${i}`,
          skuCode: `SKU-${i}`,
          unitPriceCents: 100,
          quantity: 1,
          totalCents: 100,
          itemType: 'PHYSICAL' as const,
        }));

        const res = OrderSchema.safeParse({
          id: 'ord_giant',
          storeId: 's1',
          orderNumber: 'YW-GIANT',
          customerEmail: 'test@example.com',
          lineItems: giantLineItems,
          subtotalCents: 100000,
          totalCents: 100000,
          currency: 'USD',
        });
        expect(res.success).toBe(false);
      });
    });

    describe('1.5 Prototype Pollution & Injection Fuzzing', () => {
      it('prevents prototype pollution via __proto__ in SkuVariant options record', () => {
        const poisonedPayload = JSON.parse('{"id":"var_proto","productId":"p1","skuCode":"SKU-PROTO","options":{"__proto__":{"polluted":true},"size":"XL"}}');
        const res = SkuVariantSchema.safeParse(poisonedPayload);
        expect(res.success).toBe(true);
        // The poisoned key is stripped from the parsed output; legitimate keys survive
        expect(Object.prototype.hasOwnProperty.call(res.data!.options, '__proto__')).toBe(false);
        expect((res.data!.options as any).polluted).toBeUndefined();
        expect(res.data!.options).toEqual({ size: 'XL' });

        // Verify global Object.prototype was NOT polluted
        const testObj: any = {};
        expect(testObj.polluted).toBeUndefined();
      });

      it('prevents prototype pollution via constructor and prototype keys in metadata', () => {
        const poisonedMetadata = JSON.parse('{"id":"p_proto","storeId":"s1","title":"Proto","slug":"proto","description":"d","productType":"PHYSICAL","basePriceCents":100,"category":"c","metadata":{"constructor":{"prototype":{"injected":true}}}}');
        const res = ProductSchema.safeParse(poisonedMetadata);
        expect(res.success).toBe(true);

        const testObj: any = {};
        expect(testObj.injected).toBeUndefined();
      });
    });
  });

  // ==========================================================================
  // SECTION 2: HIGH-CONCURRENCY SQLITE DATABASE OPERATIONS
  // ==========================================================================
  describe('2. SQLite Database High-Concurrency Stress', () => {
    let client: ReturnType<typeof createDatabaseClient>;
    let db: any;
    const testDbPath = path.resolve(process.cwd(), './data/test_concurrency.db');

    beforeAll(async () => {
      // Use file-based SQLite database with WAL mode to stress real lock/concurrency dynamics
      if (fs.existsSync(testDbPath)) {
        fs.unlinkSync(testDbPath);
      }
      client = createDatabaseClient({
        dialect: 'sqlite',
        sqlitePath: testDbPath,
      });
      db = client.db;
      await runMigrations(client);

      // Seed parent store
      await db.insert(sqliteSchema.stores).values({
        id: 'store_stress_01',
        name: 'Stress Test Store',
        slug: 'stress-store',
        ownerWalletAddress: '0x1234567890123456789012345678901234567890',
        currency: 'USD',
        settingsJson: { feeExtractionPercentage: 0 },
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    });

    afterAll(async () => {
      if (client) {
        await client.close();
      }
      // Cleanup temporary test files
      const dir = path.dirname(testDbPath);
      ['test_concurrency.db', 'test_concurrency.db-wal', 'test_concurrency.db-shm'].forEach((f) => {
        const p = path.join(dir, f);
        if (fs.existsSync(p)) {
          try { fs.unlinkSync(p); } catch {}
        }
      });
    });

    it('survives 100 concurrent asynchronous product insertions without locking failure', async () => {
      const count = 100;
      const insertions = Array.from({ length: count }, (_, i) => {
        return db.insert(sqliteSchema.products).values({
          id: `prod_concurrent_${i}`,
          storeId: 'store_stress_01',
          title: `Concurrent Product ${i}`,
          slug: `concurrent-product-${i}`,
          description: `Description ${i}`,
          productType: 'PHYSICAL',
          status: 'ACTIVE',
          basePriceCents: 1000 + i,
          category: 'Hardware',
          tagsJson: [`tag_${i}`],
          createdAt: new Date(),
          updatedAt: new Date(),
        });
      });

      // Fire all 100 promises concurrently
      const results = await Promise.allSettled(insertions);
      const rejected = results.filter((r) => r.status === 'rejected');
      expect(rejected.length).toBe(0);

      // Verify row count
      const allProducts = await db.query.products.findMany({
        where: eq(sqliteSchema.products.storeId, 'store_stress_01'),
      });
      expect(allProducts.length).toBe(count);
    });

    it('survives multi-connection file contention (2 separate SQLite clients writing simultaneously)', async () => {
      const client2 = createDatabaseClient({
        dialect: 'sqlite',
        sqlitePath: testDbPath,
      });

      const writesClient1 = Array.from({ length: 25 }, (_, i) =>
        db.insert(sqliteSchema.productVariants).values({
          id: `var_c1_${i}`,
          productId: 'prod_concurrent_0',
          skuCode: `SKU-C1-${i}`,
          optionsJson: { batch: '1' },
          priceDeltaCents: 0,
          inventoryQuantity: 100,
          createdAt: new Date(),
          updatedAt: new Date(),
        })
      );

      const writesClient2 = Array.from({ length: 25 }, (_, i) =>
        client2.db.insert(sqliteSchema.productVariants).values({
          id: `var_c2_${i}`,
          productId: 'prod_concurrent_0',
          skuCode: `SKU-C2-${i}`,
          optionsJson: { batch: '2' },
          priceDeltaCents: 0,
          inventoryQuantity: 100,
          createdAt: new Date(),
          updatedAt: new Date(),
        })
      );

      const combined = await Promise.allSettled([...writesClient1, ...writesClient2]);
      const failures = combined.filter((r) => r.status === 'rejected');
      expect(failures.length).toBe(0);

      await client2.close();
    });

    it('strictly enforces unique constraints under concurrent identical insertions', async () => {
      // 10 concurrent tasks trying to insert the EXACT SAME unique SKU code
      const duplicateSkuTasks = Array.from({ length: 10 }, (_, i) =>
        db.insert(sqliteSchema.productVariants).values({
          id: `var_dup_${i}`,
          productId: 'prod_concurrent_0',
          skuCode: 'UNIQUE-COLLISION-SKU',
          optionsJson: { attempt: `${i}` },
          createdAt: new Date(),
          updatedAt: new Date(),
        })
      );

      const results = await Promise.allSettled(duplicateSkuTasks);
      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected');

      // Exactly 1 must succeed, exactly 9 must fail with unique constraint violation
      expect(fulfilled.length).toBe(1);
      expect(rejected.length).toBe(9);
    });

    it('enforces foreign key cascading integrity under concurrent delete and write', async () => {
      // Create a dedicated product for deletion
      await db.insert(sqliteSchema.products).values({
        id: 'prod_to_delete',
        storeId: 'store_stress_01',
        title: 'Doomed Product',
        slug: 'doomed-product',
        description: 'About to be deleted',
        productType: 'PHYSICAL',
        basePriceCents: 500,
        category: 'Test',
        tagsJson: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      // Insert dependent variant
      await db.insert(sqliteSchema.productVariants).values({
        id: 'var_doomed',
        productId: 'prod_to_delete',
        skuCode: 'DOOMED-SKU',
        optionsJson: {},
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      // Delete parent product
      await db.delete(sqliteSchema.products).where(eq(sqliteSchema.products.id, 'prod_to_delete'));

      // Verify cascading deletion of child variant
      const orphanVariant = await db.query.productVariants.findFirst({
        where: eq(sqliteSchema.productVariants.id, 'var_doomed'),
      });
      expect(orphanVariant).toBeUndefined();
    });
  });

  // ==========================================================================
  // SECTION 3: ESCROW BALANCE EQUATION INVARIANT ACROSS BOUNDARY CASES
  // ==========================================================================
  describe('3. Escrow Balance Equation Invariant Across Boundaries', () => {
    const validEscrowBase = {
      id: 'esc_stress_001',
      orderId: 'ord_stress_001',
      chainId: 15000, // Quai Orchard / Boltevm
      contractAddress: '0x1111111111111111111111111111111111111111',
      onChainEscrowId: 1,
      escrowType: 'PHYSICAL_SHIPMENT' as const,
      state: 'DEPOSITED' as const,
      tokenAddress: '0x0000000000000000000000000000000000000000', // Native gas token
      buyerAddress: '0x2222222222222222222222222222222222222222',
      merchantAddress: '0x3333333333333333333333333333333333333333',
      timeoutTimestamp: 1800000000,
    };

    it('preserves invariant at lower boundary: exactly 1 wei', () => {
      const escrow1Wei = {
        ...validEscrowBase,
        totalAmountUnits: '1',
        releasedAmountUnits: '0',
        remainingBalanceUnits: '1',
      };

      const parsed = EscrowRecordSchema.safeParse(escrow1Wei);
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        const total = BigInt(parsed.data.totalAmountUnits);
        const released = BigInt(parsed.data.releasedAmountUnits);
        const remaining = BigInt(parsed.data.remainingBalanceUnits);
        expect(total).toBe(1n);
        expect(total).toBe(released + remaining);
      }
    });

    it('preserves invariant at upper boundary: extreme 10^30 wei', () => {
      // 10^30 wei = 1,000,000,000,000 BOLT tokens
      const val10to30 = '1000000000000000000000000000000'; // 31 digits
      const valPart1 = '300000000000000000000000000000';  // 0.3 * 10^30
      const valPart2 = '700000000000000000000000000000';  // 0.7 * 10^30

      const escrow10to30 = {
        ...validEscrowBase,
        totalAmountUnits: val10to30,
        releasedAmountUnits: valPart1,
        remainingBalanceUnits: valPart2,
      };

      const parsed = EscrowRecordSchema.safeParse(escrow10to30);
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        const total = BigInt(parsed.data.totalAmountUnits);
        const released = BigInt(parsed.data.releasedAmountUnits);
        const remaining = BigInt(parsed.data.remainingBalanceUnits);
        expect(total).toBe(BigInt(val10to30));
        expect(total).toBe(released + remaining);
      }
    });

    it('preserves invariant at maximum EVM uint256 boundary (2^256 - 1)', () => {
      const maxUint256 = (2n ** 256n - 1n).toString();
      const halfUint256 = (2n ** 255n).toString();
      const remainingHalf = ((2n ** 256n - 1n) - 2n ** 255n).toString();

      const escrowUint256 = {
        ...validEscrowBase,
        totalAmountUnits: maxUint256,
        releasedAmountUnits: halfUint256,
        remainingBalanceUnits: remainingHalf,
      };

      const parsed = EscrowRecordSchema.safeParse(escrowUint256);
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        const total = BigInt(parsed.data.totalAmountUnits);
        const released = BigInt(parsed.data.releasedAmountUnits);
        const remaining = BigInt(parsed.data.remainingBalanceUnits);
        expect(total).toBe(released + remaining);
      }
    });

    it('enforces invariant total == released + remaining in EscrowRecordSchema', () => {
      // CORRUPT ESCROW: total is 100, released is 80, remaining is 80 (Sum = 160 != 100)
      const corruptEscrow = {
        ...validEscrowBase,
        totalAmountUnits: '100',
        releasedAmountUnits: '80',
        remainingBalanceUnits: '80',
      };

      const parsed = EscrowRecordSchema.safeParse(corruptEscrow);
      // Remediated: refine rejects invariant violation
      expect(parsed.success).toBe(false);
    });

    it('rejects when remainingBalance > totalAmount in EscrowRecordSchema', () => {
      const overRemainingEscrow = {
        ...validEscrowBase,
        totalAmountUnits: '100',
        releasedAmountUnits: '0',
        remainingBalanceUnits: '999999', // Remaining exceeds total!
      };

      const parsed = EscrowRecordSchema.safeParse(overRemainingEscrow);
      expect(parsed.success).toBe(false);
    });

    it('verifies database escrows table includes remainingBalanceUnits column', () => {
      const sqliteCols = Object.keys(sqliteSchema.escrows);
      const pgCols = Object.keys(postgresSchema.escrows);

      // Core EscrowRecordSchema defines remainingBalanceUnits as a required field
      const coreHasRemaining = 'remainingBalanceUnits' in EscrowRecordSchema.shape;
      expect(coreHasRemaining).toBe(true);

      // Both SQLite and PostgreSQL table in @yourwei/database contain remaining_balance_units
      const sqliteHasRemaining = sqliteCols.includes('remainingBalanceUnits') || sqliteCols.includes('remaining_balance_units');
      const pgHasRemaining = pgCols.includes('remainingBalanceUnits') || pgCols.includes('remaining_balance_units');

      expect(sqliteHasRemaining).toBe(true);
      expect(pgHasRemaining).toBe(true);
    });

    it('verifies database escrows table includes carrier timeout/proof columns', () => {
      const sqliteCols = Object.keys(sqliteSchema.escrows);
      const pgCols = Object.keys(postgresSchema.escrows);

      // Defined in core: carrierReleaseGraceDuration, carrierProofTimestamp, carrierOracleSigner
      expect('carrierReleaseGraceDuration' in EscrowRecordSchema.shape).toBe(true);
      expect('carrierProofTimestamp' in EscrowRecordSchema.shape).toBe(true);
      expect('carrierOracleSigner' in EscrowRecordSchema.shape).toBe(true);

      // Present in SQLite schema
      expect(sqliteCols.includes('carrierReleaseGraceDuration') || sqliteCols.includes('carrier_release_grace_duration')).toBe(true);
      expect(sqliteCols.includes('carrierProofTimestamp') || sqliteCols.includes('carrier_proof_timestamp')).toBe(true);
      expect(sqliteCols.includes('carrierOracleSigner') || sqliteCols.includes('carrier_oracle_signer')).toBe(true);

      // Present in PostgreSQL schema
      expect(pgCols.includes('carrierReleaseGraceDuration') || pgCols.includes('carrier_release_grace_duration')).toBe(true);
      expect(pgCols.includes('carrierProofTimestamp') || pgCols.includes('carrier_proof_timestamp')).toBe(true);
      expect(pgCols.includes('carrierOracleSigner') || pgCols.includes('carrier_oracle_signer')).toBe(true);
    });
  });
});
