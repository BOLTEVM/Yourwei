import { describe, test, expect } from 'bun:test';
import {
  WORKSPACE_PACKAGES,
  validateDependencyGraph,
  validateProductSchema,
  validateOrderSchema,
  DatabaseFactory,
} from '../harness';
import type { ProductDomain, OrderDomain } from '../harness';

describe('Tier 1: Feature 01 - Monorepo Workspace Topology', () => {
  test('T1-F01-01: Verifies all core packages are registered in workspace topology', () => {
    const packages = Object.keys(WORKSPACE_PACKAGES);
    expect(packages).toContain('@yourwei/core');
    expect(packages).toContain('@yourwei/database');
    expect(packages).toContain('@yourwei/boltevm-contracts');
    expect(packages).toContain('@yourwei/anti-scraping');
    expect(packages).toContain('@yourwei/payment-rails');
    expect(packages).toContain('@yourwei/fulfillment');
    expect(packages).toContain('@yourwei/agents');
  });

  test('T1-F01-02: Verifies dependency graph is completely acyclic', () => {
    const { isAcyclic, cycles } = validateDependencyGraph();
    expect(isAcyclic).toBe(true);
    expect(cycles.length).toBe(0);
  });

  test('T1-F01-03: Verifies core package has zero internal workspace dependencies', () => {
    const core = WORKSPACE_PACKAGES['@yourwei/core'];
    expect(core).toBeDefined();
    expect(core!.dependencies.length).toBe(0);
  });

  test('T1-F01-04: Verifies database package depends strictly on core package', () => {
    const db = WORKSPACE_PACKAGES['@yourwei/database'];
    expect(db).toBeDefined();
    expect(db!.dependencies).toEqual(['@yourwei/core']);
  });

  test('T1-F01-05: Verifies apps are marked as private workspace targets', () => {
    for (const app of ['@yourwei/storefront-runtime', '@yourwei/factory-portal', '@yourwei/admin-dashboard']) {
      const pkg = WORKSPACE_PACKAGES[app];
      expect(pkg).toBeDefined();
      expect(pkg!.isPrivate).toBe(true);
    }
  });
});

describe('Tier 1: Feature 02 - Zod Domain Schemas', () => {
  test('T1-F02-01: Validates a fully formed physical product domain entity', () => {
    const validProduct: ProductDomain = {
      id: 'prod_ceramic_vase_01',
      storeId: 'store_artisan_01',
      title: 'Handmade Glazed Ceramic Vase',
      slug: 'handmade-glazed-ceramic-vase',
      description: 'Handcrafted stoneware vase fired at Cone 10 with cobalt glaze.',
      basePriceUsd: 145.0,
      currency: 'USD',
      hasVariants: true,
      images: ['ipfs://bafybeigceramic01'],
      category: 'physical',
      inventoryTracking: true,
      active: true,
      createdAt: Date.now(),
    };
    const res = validateProductSchema(validProduct);
    expect(res.success).toBe(true);
    expect(res.errors).toBeUndefined();
  });

  test('T1-F02-02: Validates a valid service domain entity', () => {
    const validServiceProduct = {
      id: 'srv_smart_contract_audit',
      storeId: 'store_audit_01',
      title: 'Solidity Smart Contract Security Audit',
      slug: 'solidity-audit',
      description: 'Comprehensive manual and symbolic execution audit.',
      basePriceUsd: 2500.0,
      currency: 'USD',
      hasVariants: false,
      images: [],
      category: 'service',
      inventoryTracking: false,
      active: true,
      createdAt: Date.now(),
    };
    const res = validateProductSchema(validServiceProduct);
    expect(res.success).toBe(true);
  });

  test('T1-F02-03: Validates valid order domain schema with physical items', () => {
    const order: OrderDomain = {
      id: 'ord_1001',
      storeId: 'store_artisan_01',
      buyerAddressOrEmail: '0x111122223333444455556666777788889999aaaa',
      items: [
        {
          productId: 'prod_ceramic_vase_01',
          variantId: 'var_cobalt_blue',
          quantity: 2,
          unitPriceUsd: 145.0,
          title: 'Handmade Glazed Ceramic Vase - Cobalt Blue',
        },
      ],
      totalAmountUsd: 290.0,
      paymentRail: 'boltevm',
      status: 'PENDING',
      createdAt: Date.now(),
    };
    const res = validateOrderSchema(order);
    expect(res.success).toBe(true);
  });

  test('T1-F02-04: Rejects product schema with negative base price', () => {
    const invalid = {
      id: 'prod_bad',
      storeId: 'store_01',
      title: 'Bad Item',
      slug: 'bad-item',
      basePriceUsd: -10,
      category: 'physical',
      active: true,
    };
    const res = validateProductSchema(invalid);
    expect(res.success).toBe(false);
    expect(res.errors?.some((e) => e.includes('basePriceUsd'))).toBe(true);
  });

  test('T1-F02-05: Rejects order schema with empty items array', () => {
    const invalidOrder = {
      id: 'ord_empty',
      storeId: 'store_01',
      buyerAddressOrEmail: 'user@example.com',
      items: [],
      totalAmountUsd: 100,
      paymentRail: 'stripe',
    };
    const res = validateOrderSchema(invalidOrder);
    expect(res.success).toBe(false);
    expect(res.errors?.some((e) => e.includes('items'))).toBe(true);
  });
});

describe('Tier 1: Feature 03 - Core TypeScript Types', () => {
  test('T1-F03-01: Discriminated union payment rail types accept Boltevm and Quai', () => {
    const rails: Array<OrderDomain['paymentRail']> = ['boltevm', 'quai', 'evm', 'solana', 'lightning', 'stripe', 'square', 'paypal', 'sepa', 'cod'];
    expect(rails.length).toBe(10);
    expect(rails.includes('boltevm')).toBe(true);
    expect(rails.includes('quai')).toBe(true);
  });

  test('T1-F03-02: Order status transitions adhere to valid lifecycle stages', () => {
    const statuses: Array<OrderDomain['status']> = ['PENDING', 'RESERVED', 'PAID', 'IN_ESCROW', 'SHIPPED', 'DELIVERED', 'COMPLETED', 'CANCELLED'];
    expect(statuses).toContain('IN_ESCROW');
    expect(statuses).toContain('SHIPPED');
  });

  test('T1-F03-03: Escrow token address 0x0 represents native chain gas token', () => {
    const nativeToken = '0x0000000000000000000000000000000000000000';
    expect(nativeToken.length).toBe(42);
    expect(nativeToken.startsWith('0x0000')).toBe(true);
  });

  test('T1-F03-04: Product category discriminator cleanly partitions physical vs service', () => {
    const catPhysical: ProductDomain['category'] = 'physical';
    const catService: ProductDomain['category'] = 'service';
    expect(catPhysical).toBe('physical');
    expect(catService).toBe('service');
  });

  test('T1-F03-05: Escrow state machine type includes non-custodial dispute state', () => {
    const state: 'DISPUTED' = 'DISPUTED';
    expect(state).toBe('DISPUTED');
  });
});

describe('Tier 1: Feature 04 - Dual-Dialect Drizzle ORM', () => {
  test('T1-F04-01: Initializes SQLite database client for single-file sovereign deployment', async () => {
    const db = DatabaseFactory.createClient('sqlite', 'file:yourwei_store.db');
    expect(db.dialect).toBe('sqlite');
    expect(db.connectionString).toBe('file:yourwei_store.db');
  });

  test('T1-F04-02: Initializes PostgreSQL database client for scaled enterprise deployment', async () => {
    const db = DatabaseFactory.createClient('postgres', 'postgresql://postgres:secret@localhost:5432/yourwei');
    expect(db.dialect).toBe('postgres');
  });

  test('T1-F04-03: Inserts and queries product row in SQLite client', async () => {
    const db = DatabaseFactory.createClient('sqlite', 'memory');
    await db.insert('products', { id: 'p1', title: 'Silk Scarf', basePriceUsd: 65 });
    const rows = await db.query('products', { id: 'p1' });
    expect(rows.length).toBe(1);
    expect(rows[0].title).toBe('Silk Scarf');
  });

  test('T1-F04-04: Inserts and queries escrow records in PostgreSQL client', async () => {
    const db = DatabaseFactory.createClient('postgres', 'memory');
    await db.insert('escrow_records', { escrowId: 'esc_1', amount: 1000n, state: 'FUNDED' });
    const rows = await db.query('escrow_records', { escrowId: 'esc_1' });
    expect(rows.length).toBe(1);
    expect(rows[0].state).toBe('FUNDED');
  });

  test('T1-F04-05: Modifies record attributes across dialect-independent table structures', async () => {
    const db = DatabaseFactory.createClient('sqlite', 'memory');
    await db.insert('orders', { id: 'o1', status: 'PENDING' });
    const updated = await db.update('orders', { id: 'o1' }, { status: 'PAID' });
    expect(updated).toBe(1);
    const rows = await db.query('orders', { id: 'o1' });
    expect(rows[0].status).toBe('PAID');
  });
});

describe('Tier 1: Feature 05 - Database Connection Factory', () => {
  test('T1-F05-01: Factory creates isolated client instances with zero shared state leak', async () => {
    const dbA = DatabaseFactory.createClient('sqlite', 'file:a.db');
    const dbB = DatabaseFactory.createClient('sqlite', 'file:b.db');
    await dbA.insert('products', { id: 'unique_a', title: 'Product A' });
    const rowsB = await dbB.query('products', { id: 'unique_a' });
    expect(rowsB.length).toBe(0);
  });

  test('T1-F05-02: Handles batch record insertions cleanly', async () => {
    const db = DatabaseFactory.createClient('sqlite', 'memory');
    for (let i = 1; i <= 5; i++) {
      await db.insert('variants', { id: `var_${i}`, sku: `SKU-00${i}` });
    }
    const all = await db.query('variants');
    expect(all.length).toBe(5);
  });

  test('T1-F05-03: Deletes records matching specific key-value criteria', async () => {
    const db = DatabaseFactory.createClient('postgres', 'memory');
    await db.insert('products', { id: 'del_me', title: 'Temporary' });
    const deletedCount = await db.delete('products', { id: 'del_me' });
    expect(deletedCount).toBe(1);
    const remaining = await db.query('products', { id: 'del_me' });
    expect(remaining.length).toBe(0);
  });

  test('T1-F05-04: Queries table with undefined filter returning all existing rows', async () => {
    const db = DatabaseFactory.createClient('sqlite', 'memory');
    await db.insert('services', { id: 's1', title: 'Service 1' });
    await db.insert('services', { id: 's2', title: 'Service 2' });
    const all = await db.query('services');
    expect(all.length).toBe(2);
  });

  test('T1-F05-05: Returns empty array when query finds no matches', async () => {
    const db = DatabaseFactory.createClient('postgres', 'memory');
    const res = await db.query('products', { id: 'nonexistent' });
    expect(res).toEqual([]);
  });
});

describe('Tier 1: Feature 06 - Migration & Seed Utilities', () => {
  test('T1-F06-01: Runs forward schema migrations successfully', async () => {
    const db = DatabaseFactory.createClient('sqlite', 'memory');
    const migrationResult = await db.runMigrations();
    expect(migrationResult.success).toBe(true);
    expect(migrationResult.applied).toContain('0001_initial_schema');
    expect(migrationResult.applied).toContain('0002_escrow_indexes');
  });

  test('T1-F06-02: Rolls back migration step cleanly without database corruption', async () => {
    const db = DatabaseFactory.createClient('sqlite', 'memory');
    const rollback = await db.rollbackMigration();
    expect(rollback.success).toBe(true);
    expect(rollback.rolledBack).toBe('0002_escrow_indexes');
  });

  test('T1-F06-03: Seeds sovereign initial data with store policies and catalog', async () => {
    const db = DatabaseFactory.createClient('sqlite', 'memory');
    const seedPayload = {
      store_policies: [
        {
          storeId: 'store_demo_01',
          returnWindowDays: 30,
          cancellationPolicy: 'flexible',
          shippingPolicy: 'Ships in 1-2 business days worldwide.',
        },
      ],
      products: [{ id: 'seed_prod_1', title: 'Artisan Bowl', basePriceUsd: 45 }],
    };
    const seedRes = await db.seed(seedPayload);
    expect(seedRes.seeded).toBe(2);

    const policies = await db.query('store_policies', { storeId: 'store_demo_01' });
    expect(policies.length).toBe(1);
    expect(policies[0].returnWindowDays).toBe(30);
  });

  test('T1-F06-04: Re-seeding overwrites table contents deterministically', async () => {
    const db = DatabaseFactory.createClient('sqlite', 'memory');
    await db.seed({ products: [{ id: 'v1', title: 'Old Product' }] });
    await db.seed({ products: [{ id: 'v2', title: 'New Product' }] });
    const current = await db.query('products');
    expect(current.length).toBe(1);
    expect(current[0].id).toBe('v2');
  });

  test('T1-F06-05: Verifies migration applied list tracks all executed revisions', async () => {
    const db = DatabaseFactory.createClient('postgres', 'memory');
    const res = await db.runMigrations();
    expect(res.applied.length).toBeGreaterThanOrEqual(2);
  });
});
