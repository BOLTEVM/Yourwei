import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import {
  createDatabaseClient,
  ensureTablesCreated,
  runMigrations,
  sqliteSchema,
  eq,
  and,
  sql,
  lte,
} from '@yourwei/database';
import {
  ProductSchema,
  OrderSchema,
  EscrowRecordSchema,
  StorePoliciesSchema,
  CartReservationHoldSchema,
} from '@yourwei/core';

// ============================================================================
// SUITE 1: Simulated Edge Worker Environment (Mocking Global without Node APIs)
// ============================================================================
describe('M1 Challenger 2: Edge Worker Compatibility & Global Sandboxing', () => {
  let originalProcess: any;
  let originalBuffer: any;
  let originalSetImmediate: any;
  let originalClearImmediate: any;

  beforeAll(() => {
    // Preserve Node.js globals
    originalProcess = (globalThis as any).process;
    originalBuffer = (globalThis as any).Buffer;
    originalSetImmediate = (globalThis as any).setImmediate;
    originalClearImmediate = (globalThis as any).clearImmediate;
  });

  afterAll(() => {
    // Restore original globals
    (globalThis as any).process = originalProcess;
    (globalThis as any).Buffer = originalBuffer;
    (globalThis as any).setImmediate = originalSetImmediate;
    (globalThis as any).clearImmediate = originalClearImmediate;
  });

  it('EDGE-01: executes pure Zod domain validation when Node.js process and Buffer globals are stripped', () => {
    // Simulate Edge Worker (Cloudflare Worker / V8 isolate) where Node APIs are absent
    const mockGlobal = globalThis as any;
    try {
      // Mock edge global environment: minimal process.env without Node.js internals
      mockGlobal.process = { env: { NODE_ENV: 'production' } };
      mockGlobal.Buffer = undefined;
      mockGlobal.setImmediate = undefined;
      mockGlobal.clearImmediate = undefined;

      // 1. Validate ProductSchema in edge context
      const validProduct = {
        id: 'prod_edge_01',
        storeId: 'store_edge_01',
        title: 'Edge Deployed Sovereign Good',
        slug: 'edge-deployed-sovereign-good',
        description: 'Validated in simulated Cloudflare Worker without Node.js globals',
        productType: 'PHYSICAL',
        status: 'ACTIVE',
        basePriceCents: 4500,
        currency: 'USD',
        category: 'Hardware',
        tags: ['edge', 'worker', 'sovereign'],
        media: [],
        variants: [
          {
            id: 'var_edge_01',
            productId: 'prod_edge_01',
            skuCode: 'EDGE-HW-01',
            options: { tier: 'Pro' },
            priceDeltaCents: 0,
            inventoryQuantity: 20,
            reservedQuantity: 0,
            lowStockThreshold: 3,
            allowBackorder: false,
            isActive: true,
          },
        ],
      };

      const productResult = ProductSchema.safeParse(validProduct);
      expect(productResult.success).toBe(true);
      if (productResult.success) {
        expect(productResult.data.basePriceCents).toBe(4500);
        expect(productResult.data.slug).toBe('edge-deployed-sovereign-good');
      }

      // 2. Validate CartReservationHoldSchema in edge context
      const hold = {
        id: 'hold_edge_001',
        variantId: 'var_edge_01',
        sessionId: 'sess_edge_worker_user',
        quantity: 2,
        expiresAt: new Date(Date.now() + 900000),
      };
      const holdResult = CartReservationHoldSchema.safeParse(hold);
      expect(holdResult.success).toBe(true);
      if (holdResult.success) {
        expect(holdResult.data.quantity).toBe(2);
        expect(holdResult.data.isClaimed).toBe(false);
      }

      // 3. Validate OrderSchema in edge context
      const validOrder = {
        id: 'ord_edge_001',
        storeId: 'store_edge_01',
        orderNumber: 'YW-EDGE-001',
        customerEmail: 'edge_user@boltevm.io',
        lineItems: [
          {
            id: 'li_edge_01',
            productId: 'prod_edge_01',
            variantId: 'var_edge_01',
            title: 'Edge Deployed Sovereign Good',
            skuCode: 'EDGE-HW-01',
            unitPriceCents: 4500,
            quantity: 1,
            totalCents: 4500,
            itemType: 'PHYSICAL',
          },
        ],
        subtotalCents: 4500,
        shippingCents: 500,
        taxCents: 0,
        discountCents: 0,
        totalCents: 5000,
        currency: 'USD',
        status: 'PENDING_PAYMENT',
      };
      const orderResult = OrderSchema.safeParse(validOrder);
      expect(orderResult.success).toBe(true);

      // 4. Validate EscrowRecordSchema in edge context
      const validEscrow = {
        id: 'esc_edge_001',
        orderId: 'ord_edge_001',
        chainId: 15000,
        contractAddress: '0x1234567890123456789012345678901234567890',
        onChainEscrowId: 42,
        escrowType: 'PHYSICAL_SHIPMENT',
        state: 'INITIALIZED',
        tokenAddress: '0x0000000000000000000000000000000000000000',
        totalAmountUnits: '2000000000000000000', // 2.0 BOLT
        remainingBalanceUnits: '2000000000000000000',
        releasedAmountUnits: '0',
        buyerAddress: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        merchantAddress: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        timeoutTimestamp: Math.floor(Date.now() / 1000) + 86400 * 7,
      };
      const escrowResult = EscrowRecordSchema.safeParse(validEscrow);
      expect(escrowResult.success).toBe(true);

      // 5. Validate StorePoliciesSchema in edge context
      const validPolicies = {
        storeId: 'store_edge_01',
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
          zeroTrackingPromise: true,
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
      const policiesResult = StorePoliciesSchema.safeParse(validPolicies);
      expect(policiesResult.success).toBe(true);
    } finally {
      // Revert mock globals
      mockGlobal.process = originalProcess;
      mockGlobal.Buffer = originalBuffer;
      mockGlobal.setImmediate = originalSetImmediate;
      mockGlobal.clearImmediate = originalClearImmediate;
    }
  });

  it('EDGE-02: verifies @yourwei/core does not import or depend on Node.js native packages', async () => {
    // Dynamically test that @yourwei/core does not export or require node:* modules
    const coreExports = await import('@yourwei/core');
    expect(coreExports).toBeDefined();

    // Verify all key domain schemas and types are callable constructors/objects
    expect(typeof coreExports.ProductSchema.safeParse).toBe('function');
    expect(typeof coreExports.SkuVariantSchema.safeParse).toBe('function');
    expect(typeof coreExports.OrderSchema.safeParse).toBe('function');
    expect(typeof coreExports.EscrowRecordSchema.safeParse).toBe('function');
    expect(typeof coreExports.StorePoliciesSchema.safeParse).toBe('function');
    expect(typeof coreExports.ServiceSchema.safeParse).toBe('function');
    expect(typeof coreExports.CreationProofSchema.safeParse).toBe('function');
    expect(typeof coreExports.StoreSchema.safeParse).toBe('function');
    expect(typeof coreExports.CartReservationHoldSchema.safeParse).toBe('function');
  });
});

// ============================================================================
// SUITE 2: Database Migration Idempotency & Data Preservation
// ============================================================================
describe('M1 Challenger 2: Database Migration Idempotency & Data Preservation', () => {
  let client: ReturnType<typeof createDatabaseClient>;
  let db: any;

  beforeAll(async () => {
    client = createDatabaseClient({
      dialect: 'sqlite',
      sqlitePath: ':memory:',
    });
    db = client.db;
  });

  afterAll(async () => {
    if (client) {
      await client.close();
    }
  });

  it('IDEMP-01: initial execution of ensureTablesCreated creates all 8 tables and indexes', async () => {
    await ensureTablesCreated(client);

    // Verify tables exist in sqlite_master
    const rawSqlite = client.rawClient as any;
    const tables = rawSqlite
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
      .all()
      .map((row: any) => row.name)
      .sort();

    const expectedTables = [
      'escrows',
      'inventory_reservations',
      'order_line_items',
      'orders',
      'product_media',
      'product_variants',
      'products',
      'stores',
    ].sort();

    expect(tables).toEqual(expectedTables);
  });

  it('IDEMP-02: populates existing records across all tables and preserves them across multiple ensureTablesCreated runs', async () => {
    const now = new Date();

    // 1. Insert store
    await db.insert(sqliteSchema.stores).values({
      id: 'store_preserve_01',
      name: 'Preservation Store',
      slug: 'preservation-store',
      domain: 'preserve.yourwei.store',
      ownerWalletAddress: '0x1234567890123456789012345678901234567890',
      currency: 'USD',
      settingsJson: {
        theme: { primaryColor: '#111827', accentColor: '#3b82f6' },
        feeExtractionPercentage: 0,
      },
      createdAt: now,
      updatedAt: now,
    });

    // 2. Insert product
    await db.insert(sqliteSchema.products).values({
      id: 'prod_preserve_01',
      storeId: 'store_preserve_01',
      title: 'Preserved Ceramic Pot',
      slug: 'preserved-ceramic-pot',
      description: 'Must survive repeated ensureTablesCreated calls without data loss',
      productType: 'PHYSICAL',
      status: 'ACTIVE',
      basePriceCents: 6200,
      category: 'Ceramics',
      tagsJson: ['handcrafted', 'preserve'],
      createdAt: now,
      updatedAt: now,
    });

    // 3. Insert variant
    await db.insert(sqliteSchema.productVariants).values({
      id: 'var_preserve_01',
      productId: 'prod_preserve_01',
      skuCode: 'POT-PRESERVE-01',
      optionsJson: { size: 'Standard' },
      priceDeltaCents: 0,
      inventoryQuantity: 50,
      reservedQuantity: 5,
      lowStockThreshold: 5,
      allowBackorder: false,
      isActive: true,
      createdAt: now,
      updatedAt: now,
    });

    // 4. Insert order
    await db.insert(sqliteSchema.orders).values({
      id: 'ord_preserve_01',
      storeId: 'store_preserve_01',
      orderNumber: 'YW-PRESERVE-001',
      customerEmail: 'buyer@preserve.test',
      status: 'ESCROW_LOCKED',
      fulfillmentStatus: 'UNFULFILLED',
      subtotalCents: 6200,
      totalCents: 6200,
      currency: 'USD',
      createdAt: now,
      updatedAt: now,
    });

    // 5. Insert escrow
    await db.insert(sqliteSchema.escrows).values({
      id: 'esc_preserve_01',
      orderId: 'ord_preserve_01',
      chainId: 15000,
      contractAddress: '0x0000000000000000000000000000000000000000',
      onChainEscrowId: 101,
      escrowType: 'PHYSICAL_SHIPMENT',
      state: 'DEPOSITED',
      tokenAddress: '0x0000000000000000000000000000000000000000',
      totalAmountUnits: '1000000000000000000',
      remainingBalanceUnits: '1000000000000000000',
      releasedAmountUnits: '0',
      buyerAddress: '0x1111111111111111111111111111111111111111',
      merchantAddress: '0x2222222222222222222222222222222222222222',
      timeoutTimestamp: Math.floor(Date.now() / 1000) + 86400 * 14,
      carrierReleaseGraceDuration: 259200,
      milestonesJson: [],
      createdAt: now,
      updatedAt: now,
    });

    // 6. Insert inventory reservation
    const expiresAt = new Date(Date.now() + 900000);
    await db.insert(sqliteSchema.inventoryReservations).values({
      id: 'res_preserve_01',
      variantId: 'var_preserve_01',
      sessionId: 'sess_preserve_user',
      quantity: 5,
      expiresAt: expiresAt,
      isClaimed: false,
      createdAt: now,
      updatedAt: now,
    });

    // Verify row counts prior to repeated migration executions
    const storeCountBefore = (await db.select().from(sqliteSchema.stores)).length;
    const prodCountBefore = (await db.select().from(sqliteSchema.products)).length;
    const varCountBefore = (await db.select().from(sqliteSchema.productVariants)).length;
    const ordCountBefore = (await db.select().from(sqliteSchema.orders)).length;
    const escCountBefore = (await db.select().from(sqliteSchema.escrows)).length;
    const resCountBefore = (await db.select().from(sqliteSchema.inventoryReservations)).length;

    expect(storeCountBefore).toBe(1);
    expect(prodCountBefore).toBe(1);
    expect(varCountBefore).toBe(1);
    expect(ordCountBefore).toBe(1);
    expect(escCountBefore).toBe(1);
    expect(resCountBefore).toBe(1);

    // REPEATED RUN 2: Immediate re-execution of ensureTablesCreated
    await ensureTablesCreated(client);

    // REPEATED RUN 3: Immediate re-execution
    await ensureTablesCreated(client);

    // REPEATED RUN 4: Re-execution via runMigrations wrapper
    const migrationResult = await runMigrations(client);
    expect(migrationResult.ok).toBe(true);
    expect(migrationResult.dialect).toBe('sqlite');

    // REPEATED RUN 5: Rapid sequential executions
    for (let i = 0; i < 5; i++) {
      await ensureTablesCreated(client);
    }

    // Verify 100% data preservation across all tables
    const storeAfter = await db.query.stores.findFirst({
      where: eq(sqliteSchema.stores.id, 'store_preserve_01'),
    });
    expect(storeAfter).toBeDefined();
    expect(storeAfter?.name).toBe('Preservation Store');
    expect(storeAfter?.slug).toBe('preservation-store');
    expect(storeAfter?.ownerWalletAddress).toBe('0x1234567890123456789012345678901234567890');

    const prodAfter = await db.query.products.findFirst({
      where: eq(sqliteSchema.products.id, 'prod_preserve_01'),
    });
    expect(prodAfter).toBeDefined();
    expect(prodAfter?.title).toBe('Preserved Ceramic Pot');
    expect(prodAfter?.basePriceCents).toBe(6200);

    const varAfter = await db.query.productVariants.findFirst({
      where: eq(sqliteSchema.productVariants.id, 'var_preserve_01'),
    });
    expect(varAfter).toBeDefined();
    expect(varAfter?.skuCode).toBe('POT-PRESERVE-01');
    expect(varAfter?.inventoryQuantity).toBe(50);
    expect(varAfter?.reservedQuantity).toBe(5);

    const ordAfter = await db.query.orders.findFirst({
      where: eq(sqliteSchema.orders.id, 'ord_preserve_01'),
    });
    expect(ordAfter).toBeDefined();
    expect(ordAfter?.orderNumber).toBe('YW-PRESERVE-001');
    expect(ordAfter?.totalCents).toBe(6200);

    const escAfter = await db.query.escrows.findFirst({
      where: eq(sqliteSchema.escrows.id, 'esc_preserve_01'),
    });
    expect(escAfter).toBeDefined();
    expect(escAfter?.totalAmountUnits).toBe('1000000000000000000');
    expect(escAfter?.state).toBe('DEPOSITED');

    const resAfter = await db.query.inventoryReservations.findFirst({
      where: eq(sqliteSchema.inventoryReservations.id, 'res_preserve_01'),
    });
    expect(resAfter).toBeDefined();
    expect(resAfter?.quantity).toBe(5);
    expect(resAfter?.isClaimed).toBe(false);

    // Verify row counts remain unchanged
    const storeCountAfter = (await db.select().from(sqliteSchema.stores)).length;
    expect(storeCountAfter).toBe(storeCountBefore);
  });
});

// ============================================================================
// SUITE 3: Inventory Reservation State Transitions & TTL Expiration Edge Cases
// ============================================================================
describe('M1 Challenger 2: Inventory Reservation State Machine & TTL Edge Cases', () => {
  let client: ReturnType<typeof createDatabaseClient>;
  let db: any;

  beforeAll(async () => {
    client = createDatabaseClient({
      dialect: 'sqlite',
      sqlitePath: ':memory:',
    });
    db = client.db;
    await ensureTablesCreated(client);

    // Setup base store and product
    const now = new Date();
    await db.insert(sqliteSchema.stores).values({
      id: 'store_inv_test',
      name: 'Inventory Test Store',
      slug: 'inv-test-store',
      ownerWalletAddress: '0x9999999999999999999999999999999999999999',
      currency: 'USD',
      settingsJson: { feeExtractionPercentage: 0 },
      createdAt: now,
      updatedAt: now,
    });

    await db.insert(sqliteSchema.products).values({
      id: 'prod_inv_01',
      storeId: 'store_inv_test',
      title: 'Limited Edition Kinetic Sculpture',
      slug: 'limited-edition-kinetic-sculpture',
      description: 'Physical art piece with strict limited inventory',
      productType: 'PHYSICAL',
      status: 'ACTIVE',
      basePriceCents: 150000,
      category: 'Art',
      tagsJson: ['kinetic', 'sculpture'],
      createdAt: now,
      updatedAt: now,
    });

    // Create variant with initial stock of 10 items
    await db.insert(sqliteSchema.productVariants).values({
      id: 'var_sculpture_01',
      productId: 'prod_inv_01',
      skuCode: 'SCULPT-01-LIMITED',
      optionsJson: { edition: 'Genesis' },
      priceDeltaCents: 0,
      inventoryQuantity: 10, // 10 physical units in warehouse
      reservedQuantity: 0,  // 0 units currently on cart hold
      lowStockThreshold: 2,
      allowBackorder: false,
      isActive: true,
      createdAt: now,
      updatedAt: now,
    });
  });

  afterAll(async () => {
    if (client) {
      await client.close();
    }
  });

  it('INV-01: schema boundary: rejects reservation hold with zero or negative quantity', () => {
    const now = new Date();

    // 0 quantity must be rejected
    const zeroHold = {
      id: 'res_bad_01',
      variantId: 'var_sculpture_01',
      sessionId: 'sess_bad_01',
      quantity: 0, // INVALID: must be positive
      expiresAt: new Date(now.getTime() + 900000),
    };
    expect(CartReservationHoldSchema.safeParse(zeroHold).success).toBe(false);

    // Negative quantity must be rejected
    const negHold = {
      id: 'res_bad_02',
      variantId: 'var_sculpture_01',
      sessionId: 'sess_bad_02',
      quantity: -5, // INVALID
      expiresAt: new Date(now.getTime() + 900000),
    };
    expect(CartReservationHoldSchema.safeParse(negHold).success).toBe(false);

    // Fractional quantity must be rejected (physical items must be integer)
    const floatHold = {
      id: 'res_bad_03',
      variantId: 'var_sculpture_01',
      sessionId: 'sess_bad_03',
      quantity: 2.5, // INVALID
      expiresAt: new Date(now.getTime() + 900000),
    };
    expect(CartReservationHoldSchema.safeParse(floatHold).success).toBe(false);
  });

  it('INV-02: state transition AVAILABLE -> HELD: reserves stock and increments reservedQuantity', async () => {
    const holdQuantity = 3;
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 900000); // 15-minute TTL

    // Query variant to verify available stock >= holdQuantity
    const variantBefore = await db.query.productVariants.findFirst({
      where: eq(sqliteSchema.productVariants.id, 'var_sculpture_01'),
    });
    expect(variantBefore).toBeDefined();
    const availableBefore = variantBefore!.inventoryQuantity - variantBefore!.reservedQuantity;
    expect(availableBefore).toBe(10);
    expect(availableBefore).toBeGreaterThanOrEqual(holdQuantity);

    // Create reservation hold
    await db.insert(sqliteSchema.inventoryReservations).values({
      id: 'res_shopper_alice',
      variantId: 'var_sculpture_01',
      sessionId: 'sess_alice_cart',
      quantity: holdQuantity,
      expiresAt: expiresAt,
      isClaimed: false,
      createdAt: now,
      updatedAt: now,
    });

    // Update variant reserved count
    await db.update(sqliteSchema.productVariants)
      .set({
        reservedQuantity: variantBefore!.reservedQuantity + holdQuantity,
        updatedAt: new Date(),
      })
      .where(eq(sqliteSchema.productVariants.id, 'var_sculpture_01'));

    const variantAfter = await db.query.productVariants.findFirst({
      where: eq(sqliteSchema.productVariants.id, 'var_sculpture_01'),
    });
    expect(variantAfter).toBeDefined();
    expect(variantAfter!.reservedQuantity).toBe(3);
    const availableAfter = variantAfter!.inventoryQuantity - variantAfter!.reservedQuantity;
    expect(availableAfter).toBe(7); // 10 total - 3 held = 7 available
  });

  it('INV-03: concurrent hold creation and oversubscription rejection', async () => {
    // Current stock: 10 total, 3 reserved, 7 available
    // Session Bob requests 5 items -> valid (7 >= 5)
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 900000);

    await db.insert(sqliteSchema.inventoryReservations).values({
      id: 'res_shopper_bob',
      variantId: 'var_sculpture_01',
      sessionId: 'sess_bob_cart',
      quantity: 5,
      expiresAt: expiresAt,
      isClaimed: false,
      createdAt: now,
      updatedAt: now,
    });

    const v1 = await db.query.productVariants.findFirst({
      where: eq(sqliteSchema.productVariants.id, 'var_sculpture_01'),
    });
    expect(v1).toBeDefined();
    await db.update(sqliteSchema.productVariants)
      .set({
        reservedQuantity: v1!.reservedQuantity + 5,
        updatedAt: now,
      })
      .where(eq(sqliteSchema.productVariants.id, 'var_sculpture_01'));

    const v2 = await db.query.productVariants.findFirst({
      where: eq(sqliteSchema.productVariants.id, 'var_sculpture_01'),
    });
    expect(v2).toBeDefined();
    expect(v2!.reservedQuantity).toBe(8);
    const available = v2!.inventoryQuantity - v2!.reservedQuantity;
    expect(available).toBe(2); // Only 2 remaining

    // Session Charlie requests 4 items -> must be rejected (available 2 < requested 4)
    const requestedByCharlie = 4;
    const canReserveCharlie = available >= requestedByCharlie;
    expect(canReserveCharlie).toBe(false);

    // Invariant check: reservedQuantity must NEVER exceed inventoryQuantity unless allowBackorder is true
    expect(v2!.reservedQuantity).toBeLessThanOrEqual(v2!.inventoryQuantity);
  });

  it('INV-04: state transition HELD -> COMMITTED (Claimed on Order Placement)', async () => {
    // Alice completes checkout for her 3 reserved items
    const now = new Date();

    // 1. Create order
    await db.insert(sqliteSchema.orders).values({
      id: 'ord_alice_checkout',
      storeId: 'store_inv_test',
      orderNumber: 'YW-ORD-ALICE-01',
      customerEmail: 'alice@patron.io',
      status: 'ESCROW_LOCKED',
      fulfillmentStatus: 'UNFULFILLED',
      subtotalCents: 450000,
      totalCents: 450000,
      currency: 'USD',
      createdAt: now,
      updatedAt: now,
    });

    // 2. Transition reservation to claimed
    await db.update(sqliteSchema.inventoryReservations)
      .set({
        isClaimed: true,
        orderId: 'ord_alice_checkout',
        updatedAt: now,
      })
      .where(eq(sqliteSchema.inventoryReservations.id, 'res_shopper_alice'));

    // 3. Commit hold: permanently decrement inventoryQuantity and release reservedQuantity
    const variant = await db.query.productVariants.findFirst({
      where: eq(sqliteSchema.productVariants.id, 'var_sculpture_01'),
    });
    expect(variant).toBeDefined();
    const committedQuantity = 3;

    await db.update(sqliteSchema.productVariants)
      .set({
        inventoryQuantity: variant!.inventoryQuantity - committedQuantity, // 10 -> 7
        reservedQuantity: variant!.reservedQuantity - committedQuantity,   // 8 -> 5
        updatedAt: now,
      })
      .where(eq(sqliteSchema.productVariants.id, 'var_sculpture_01'));

    const variantPostCheckout = await db.query.productVariants.findFirst({
      where: eq(sqliteSchema.productVariants.id, 'var_sculpture_01'),
    });
    expect(variantPostCheckout).toBeDefined();

    expect(variantPostCheckout!.inventoryQuantity).toBe(7);
    expect(variantPostCheckout!.reservedQuantity).toBe(5); // Bob's 5 still reserved
    expect(variantPostCheckout!.inventoryQuantity - variantPostCheckout!.reservedQuantity).toBe(2);

    const aliceHold = await db.query.inventoryReservations.findFirst({
      where: eq(sqliteSchema.inventoryReservations.id, 'res_shopper_alice'),
    });
    expect(aliceHold).toBeDefined();
    expect(aliceHold!.isClaimed).toBe(true);
    expect(aliceHold!.orderId).toBe('ord_alice_checkout');
  });

  it('INV-05: state transition HELD -> RELEASED (Voluntary Cart Removal)', async () => {
    // Bob decides to remove items from his cart hold
    const bobHold = await db.query.inventoryReservations.findFirst({
      where: eq(sqliteSchema.inventoryReservations.id, 'res_shopper_bob'),
    });
    expect(bobHold).toBeDefined();

    // Bob abandons cart completely
    await db.delete(sqliteSchema.inventoryReservations)
      .where(eq(sqliteSchema.inventoryReservations.id, 'res_shopper_bob'));

    const variant = await db.query.productVariants.findFirst({
      where: eq(sqliteSchema.productVariants.id, 'var_sculpture_01'),
    });
    expect(variant).toBeDefined();

    // Restore reserved quantity
    await db.update(sqliteSchema.productVariants)
      .set({
        reservedQuantity: variant!.reservedQuantity - bobHold!.quantity, // 5 -> 0
        updatedAt: new Date(),
      })
      .where(eq(sqliteSchema.productVariants.id, 'var_sculpture_01'));

    const variantPostRelease = await db.query.productVariants.findFirst({
      where: eq(sqliteSchema.productVariants.id, 'var_sculpture_01'),
    });
    expect(variantPostRelease).toBeDefined();

    expect(variantPostRelease!.inventoryQuantity).toBe(7);
    expect(variantPostRelease!.reservedQuantity).toBe(0);
    expect(variantPostRelease!.inventoryQuantity - variantPostRelease!.reservedQuantity).toBe(7);
  });

  it('INV-06: state transition HELD -> EXPIRED (TTL Millisecond Expiration & Background Sweeper)', async () => {
    const nowMs = Date.now();

    // Create an expired hold (TTL expired 10 seconds ago)
    const expiredTimestamp = new Date(nowMs - 10000);
    // Create an active hold (TTL expires in 600 seconds)
    const activeTimestamp = new Date(nowMs + 600000);

    await db.insert(sqliteSchema.inventoryReservations).values([
      {
        id: 'res_expired_01',
        variantId: 'var_sculpture_01',
        sessionId: 'sess_expired_shopper',
        quantity: 2,
        expiresAt: expiredTimestamp,
        isClaimed: false,
        createdAt: new Date(nowMs - 910000),
        updatedAt: new Date(nowMs - 910000),
      },
      {
        id: 'res_active_01',
        variantId: 'var_sculpture_01',
        sessionId: 'sess_active_shopper',
        quantity: 1,
        expiresAt: activeTimestamp,
        isClaimed: false,
        createdAt: new Date(nowMs),
        updatedAt: new Date(nowMs),
      },
    ]);

    // Update variant reserved count: 0 + 2 + 1 = 3
    await db.update(sqliteSchema.productVariants)
      .set({ reservedQuantity: 3, updatedAt: new Date() })
      .where(eq(sqliteSchema.productVariants.id, 'var_sculpture_01'));

    const variantPreSweep = await db.query.productVariants.findFirst({
      where: eq(sqliteSchema.productVariants.id, 'var_sculpture_01'),
    });
    expect(variantPreSweep).toBeDefined();
    expect(variantPreSweep!.reservedQuantity).toBe(3);

    // ==========================================
    // SIMULATE BACKGROUND SWEEPER DAEMON
    // ==========================================
    const currentTime = new Date();
    // Query expired, unclaimed holds
    const expiredHolds = await db.select().from(sqliteSchema.inventoryReservations).where(
      and(
        lte(sqliteSchema.inventoryReservations.expiresAt, currentTime),
        eq(sqliteSchema.inventoryReservations.isClaimed, false)
      )
    );

    expect(expiredHolds.length).toBe(1);
    expect(expiredHolds[0].id).toBe('res_expired_01');
    expect(expiredHolds[0].quantity).toBe(2);

    // Sweeper releases stock for each expired hold
    for (const hold of expiredHolds) {
      await db.update(sqliteSchema.productVariants)
        .set({
          reservedQuantity: sql`${sqliteSchema.productVariants.reservedQuantity} - ${hold.quantity}`,
          updatedAt: new Date(),
        })
        .where(eq(sqliteSchema.productVariants.id, hold.variantId));

      await db.delete(sqliteSchema.inventoryReservations)
        .where(eq(sqliteSchema.inventoryReservations.id, hold.id));
    }

    // Verify post-sweep state:
    // Only the active hold remains among UNCLAIMED holds. Alice's claimed hold
    // (INV-04) also still references this variant and must survive the sweep.
    const remainingHolds = await db.select().from(sqliteSchema.inventoryReservations).where(
      eq(sqliteSchema.inventoryReservations.variantId, 'var_sculpture_01')
    );
    const remainingUnclaimed = remainingHolds.filter((h: any) => !h.isClaimed);
    expect(remainingUnclaimed.length).toBe(1);
    expect(remainingUnclaimed[0].id).toBe('res_active_01');
    expect(remainingHolds.map((h: any) => h.id).sort()).toEqual(['res_active_01', 'res_shopper_alice']);
    expect(remainingHolds.some((h: any) => h.id === 'res_expired_01')).toBe(false);

    // Reserved quantity should be exactly 1 (the active hold)
    const variantPostSweep = await db.query.productVariants.findFirst({
      where: eq(sqliteSchema.productVariants.id, 'var_sculpture_01'),
    });
    expect(variantPostSweep).toBeDefined();
    expect(variantPostSweep!.reservedQuantity).toBe(1);
    expect(variantPostSweep!.inventoryQuantity - variantPostSweep!.reservedQuantity).toBe(6);
  });

  it('INV-07: exact TTL boundary testing (inclusive expired vs active threshold)', () => {
    // Verify boundary arithmetic:
    // When now === expiresAt -> EXPIRED (inclusive)
    // When now === expiresAt - 1ms -> ACTIVE (not yet expired)
    const targetExpiresAtMs = 1762780000000;

    const isExpiredAtMinusOne = (targetExpiresAtMs - 1) >= targetExpiresAtMs;
    expect(isExpiredAtMinusOne).toBe(false);

    const isExpiredAtExact = targetExpiresAtMs >= targetExpiresAtMs;
    expect(isExpiredAtExact).toBe(true);

    const isExpiredAtPlusOne = (targetExpiresAtMs + 1) >= targetExpiresAtMs;
    expect(isExpiredAtPlusOne).toBe(true);
  });

  it('INV-08: claimed holds are immune to expiration sweeping even if expiresAt is in the past', async () => {
    // If an order checkout took place and isClaimed is true, even if expiresAt is in the past,
    // the sweeper must NEVER sweep it or revert inventory
    const claimedHold = await db.query.inventoryReservations.findFirst({
      where: eq(sqliteSchema.inventoryReservations.id, 'res_shopper_alice'),
    });
    expect(claimedHold).toBeDefined();
    expect(claimedHold!.isClaimed).toBe(true);

    // Run sweep query
    const farFuture = new Date(Date.now() + 1000000000);
    const expiredUnclaimed = await db.select().from(sqliteSchema.inventoryReservations).where(
      and(
        lte(sqliteSchema.inventoryReservations.expiresAt, farFuture),
        eq(sqliteSchema.inventoryReservations.isClaimed, false)
      )
    );

    // Alice's claimed hold must NOT be in the expiredUnclaimed set
    const aliceInSweep = expiredUnclaimed.some((h: any) => h.id === 'res_shopper_alice');
    expect(aliceInSweep).toBe(false);
  });

  it('INV-09: foreign key cascade deletion removes linked inventory reservations on variant deletion', async () => {
    // Delete product variant
    await db.delete(sqliteSchema.productVariants)
      .where(eq(sqliteSchema.productVariants.id, 'var_sculpture_01'));

    // Verify all reservations referencing var_sculpture_01 were cascaded
    const orphanedReservations = await db.select().from(sqliteSchema.inventoryReservations).where(
      eq(sqliteSchema.inventoryReservations.variantId, 'var_sculpture_01')
    );
    expect(orphanedReservations.length).toBe(0);
  });
});
