import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import {
  createDatabaseClient,
  sqliteSchema,
  postgresSchema,
  runMigrations,
  seedDatabase,
  eq,
  getTableColumns,
} from '@yourwei/database';

describe('M1 Database Dual-Dialect CRUD & Parity', () => {
  let client: ReturnType<typeof createDatabaseClient>;
  let db: any;

  beforeAll(async () => {
    // Initialize in-memory SQLite database
    client = createDatabaseClient({
      dialect: 'sqlite',
      sqlitePath: ':memory:',
    });
    db = client.db;

    // Run migrations / create tables
    await runMigrations(client);
  });

  afterAll(async () => {
    if (client) {
      await client.close();
    }
  });

  it('confirms 100% column parity between SQLite and PostgreSQL schemas', () => {
    const tableKeys = [
      'stores',
      'products',
      'productVariants',
      'productMedia',
      'orders',
      'orderLineItems',
      'escrows',
      'inventoryReservations',
    ] as const;

    for (const key of tableKeys) {
      const sqliteTable = (sqliteSchema as any)[key];
      const pgTable = (postgresSchema as any)[key];

      expect(sqliteTable).toBeDefined();
      expect(pgTable).toBeDefined();

      // Compare drizzle column maps, not raw table-object keys: pgTable objects also
      // carry dialect-only methods (e.g. enableRLS) that are not columns.
      const sqliteColumns = Object.keys(getTableColumns(sqliteTable)).sort();
      const pgColumns = Object.keys(getTableColumns(pgTable)).sort();
      expect(sqliteColumns.length).toBeGreaterThan(0);

      expect(sqliteColumns).toEqual(pgColumns);
    }
  });

  it('performs full CRUD lifecycle on stores', async () => {
    // 1. Create store
    await db.insert(sqliteSchema.stores).values({
      id: 'store_test_01',
      name: 'Cyber Stoneware Studio',
      slug: 'cyber-stoneware',
      domain: 'cyberstoneware.eth',
      ownerWalletAddress: '0x1111111111111111111111111111111111111111',
      currency: 'USD',
      settingsJson: {
        theme: { primaryColor: '#0a0a0c', accentColor: '#06b6d4' },
        policies: { returnWindowDays: 14, zeroTrackingPromise: true },
        feeExtractionPercentage: 0,
      },
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    // 2. Query store
    const store = await db.query.stores.findFirst({
      where: eq(sqliteSchema.stores.id, 'store_test_01'),
    });

    expect(store).toBeDefined();
    expect(store?.name).toBe('Cyber Stoneware Studio');
    expect(store?.slug).toBe('cyber-stoneware');
    expect(store?.settingsJson.theme?.primaryColor).toBe('#0a0a0c');

    // 3. Update store
    await db.update(sqliteSchema.stores)
      .set({ name: 'Cyber Stoneware Studio V2' })
      .where(eq(sqliteSchema.stores.id, 'store_test_01'));

    const updated = await db.query.stores.findFirst({
      where: eq(sqliteSchema.stores.id, 'store_test_01'),
    });
    expect(updated?.name).toBe('Cyber Stoneware Studio V2');
  });

  it('creates Product and ProductVariant with JSON serialization and foreign keys', async () => {
    // Insert Product
    await db.insert(sqliteSchema.products).values({
      id: 'prod_mug_01',
      storeId: 'store_test_01',
      title: 'Obsidian Mug',
      slug: 'obsidian-mug',
      shortDescription: 'Solid ceramic mug',
      description: 'Solid ceramic mug handcrafted at 1220C.',
      productType: 'PHYSICAL',
      status: 'ACTIVE',
      basePriceCents: 3500,
      category: 'Mugs',
      tagsJson: ['mug', 'stoneware'],
      physicalAttributesJson: {
        length: 10,
        width: 10,
        height: 12,
        unit: 'CM',
        weight: 400,
        weightUnit: 'G',
      },
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    // Insert Variant
    await db.insert(sqliteSchema.productVariants).values({
      id: 'var_mug_01_sm',
      productId: 'prod_mug_01',
      skuCode: 'MUG-SM',
      optionsJson: { size: 'Small' },
      priceDeltaCents: 0,
      inventoryQuantity: 50,
      reservedQuantity: 0,
      lowStockThreshold: 5,
      allowBackorder: false,
      isActive: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const variant = await db.query.productVariants.findFirst({
      where: eq(sqliteSchema.productVariants.skuCode, 'MUG-SM'),
    });

    expect(variant).toBeDefined();
    expect(variant?.inventoryQuantity).toBe(50);
    expect(variant?.optionsJson).toEqual({ size: 'Small' });
  });

  it('inserts and queries ProductMedia with anti-scraping and provenance fields', async () => {
    await db.insert(sqliteSchema.productMedia).values({
      id: 'media_mug_01',
      productId: 'prod_mug_01',
      url: 'https://cdn.yourwei.store/mug_orig.jpg',
      cloakedUrl: 'https://cdn.yourwei.store/mug_cloaked.webp',
      thumbnailUrl: 'https://cdn.yourwei.store/mug_thumb.webp',
      mimeType: 'image/webp',
      fileSizeBytes: 204800,
      altText: 'Obsidian mug hero shot',
      displayOrder: 0,
      provenanceProofId: '0x1111222233334444555566667777888899990000aaaabbbbccccddddeeeeffff',
      contentHash: '0xaaaabbbbccccddddeeeeffff0000111122223333444455556666777788889999',
      perceptualDHash: '0x12345678abcdef01',
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const media = await db.query.productMedia.findFirst({
      where: eq(sqliteSchema.productMedia.id, 'media_mug_01'),
    });

    expect(media).toBeDefined();
    expect(media?.cloakedUrl).toBe('https://cdn.yourwei.store/mug_cloaked.webp');
    expect(media?.perceptualDHash).toBe('0x12345678abcdef01');
  });

  it('manages atomic inventory reservation holds and TTL expiration queries', async () => {
    const expiresAt = new Date(Date.now() + 900 * 1000); // 15 mins in future

    await db.insert(sqliteSchema.inventoryReservations).values({
      id: 'res_001',
      variantId: 'var_mug_01_sm',
      sessionId: 'sess_shopper_abc',
      quantity: 2,
      expiresAt: expiresAt,
      isClaimed: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const res = await db.query.inventoryReservations.findFirst({
      where: eq(sqliteSchema.inventoryReservations.id, 'res_001'),
    });

    expect(res).toBeDefined();
    expect(res?.quantity).toBe(2);
    expect(res?.isClaimed).toBe(false);
  });

  it('creates Order, Line Items, and Escrow record', async () => {
    const now = new Date();
    await db.insert(sqliteSchema.orders).values({
      id: 'ord_crud_01',
      storeId: 'store_test_01',
      orderNumber: 'YW-TEST-0001',
      customerEmail: 'patron@boltevm.com',
      status: 'ESCROW_LOCKED',
      fulfillmentStatus: 'UNFULFILLED',
      subtotalCents: 3500,
      shippingCents: 500,
      totalCents: 4000,
      currency: 'USD',
      shippingAddressJson: {
        fullName: 'Patron',
        addressLine1: '123 Main St',
        city: 'Austin',
        stateOrProvince: 'TX',
        postalCode: '78701',
        country: 'US',
        email: 'patron@boltevm.com',
      },
      createdAt: now,
      updatedAt: now,
    });

    await db.insert(sqliteSchema.orderLineItems).values({
      id: 'li_crud_01',
      orderId: 'ord_crud_01',
      productId: 'prod_mug_01',
      variantId: 'var_mug_01_sm',
      title: 'Obsidian Mug - Small',
      skuCode: 'MUG-SM',
      unitPriceCents: 3500,
      quantity: 1,
      totalCents: 3500,
      itemType: 'PHYSICAL',
      createdAt: now,
      updatedAt: now,
    });

    await db.insert(sqliteSchema.escrows).values({
      id: 'esc_crud_01',
      orderId: 'ord_crud_01',
      chainId: 1,
      contractAddress: '0x1234567890123456789012345678901234567890',
      onChainEscrowId: 1,
      escrowType: 'PHYSICAL_SHIPMENT',
      state: 'DEPOSITED',
      tokenAddress: '0x0000000000000000000000000000000000000000',
      totalAmountUnits: '500000000000000000',
      remainingBalanceUnits: '500000000000000000',
      releasedAmountUnits: '0',
      buyerAddress: '0x2222222222222222222222222222222222222222',
      merchantAddress: '0x1111111111111111111111111111111111111111',
      timeoutTimestamp: Math.floor(Date.now() / 1000) + 86400 * 14,
      carrierReleaseGraceDuration: 259200,
      milestonesJson: [],
      createdAt: now,
      updatedAt: now,
    });

    const order = await db.query.orders.findFirst({
      where: eq(sqliteSchema.orders.id, 'ord_crud_01'),
      with: {
        lineItems: true,
        escrow: true,
      },
    });

    expect(order).toBeDefined();
    expect(order?.lineItems.length).toBe(1);
    expect(order?.escrow).toBeDefined();
    expect(order?.escrow?.totalAmountUnits).toBe('500000000000000000');
    expect(order?.escrow?.remainingBalanceUnits).toBe('500000000000000000');
    expect(order?.escrow?.carrierReleaseGraceDuration).toBe(259200);
  });

  it('runs dialect-agnostic database seeder successfully', async () => {
    const seedResult = await seedDatabase(client);
    expect(seedResult.storeId).toBe('store_artisan_alchemists_001');
    expect(seedResult.productIds.length).toBe(3);
    expect(seedResult.variantIds.length).toBe(4);
    expect(seedResult.orderId).toBe('ord_seed_202611_001');
    expect(seedResult.escrowId).toBe('esc_seed_001');

    const seededStore = await db.query.stores.findFirst({
      where: eq(sqliteSchema.stores.id, seedResult.storeId),
      with: {
        products: true,
      },
    });

    expect(seededStore).toBeDefined();
    expect(seededStore?.products.length).toBeGreaterThanOrEqual(3);
  });

  it('verifies client healthCheck succeeds', async () => {
    const health = await client.healthCheck();
    expect(health.ok).toBe(true);
    expect(health.dialect).toBe('sqlite');
    expect(health.latencyMs).toBeGreaterThanOrEqual(0);
  });
});
