import type { YourweiDatabaseClient, SqliteRawClient } from './client.js';
import type pkg from 'pg';

/**
 * Creates all 8 tables and indices directly using raw DDL.
 * Safe fallback for standalone edge or testing environments.
 */
export async function ensureTablesCreated(client: YourweiDatabaseClient): Promise<void> {
  if (client.dialect === 'sqlite') {
    const sqlite = client.rawClient as SqliteRawClient;
    sqlite.exec(`
      CREATE TABLE IF NOT EXISTS stores (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        slug TEXT NOT NULL UNIQUE,
        domain TEXT UNIQUE,
        owner_wallet_address TEXT NOT NULL,
        manifest_uri TEXT,
        manifest_hash TEXT,
        currency TEXT NOT NULL DEFAULT 'USD',
        settings_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_stores_slug ON stores(slug);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_stores_domain ON stores(domain);
      CREATE INDEX IF NOT EXISTS idx_stores_owner ON stores(owner_wallet_address);

      CREATE TABLE IF NOT EXISTS products (
        id TEXT PRIMARY KEY,
        store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        slug TEXT NOT NULL,
        short_description TEXT,
        description TEXT NOT NULL,
        product_type TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'DRAFT',
        base_price_cents INTEGER NOT NULL,
        category TEXT NOT NULL,
        tags_json TEXT NOT NULL,
        physical_attributes_json TEXT,
        seo_metadata_json TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_products_store_id ON products(store_id);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_products_store_slug ON products(store_id, slug);

      CREATE TABLE IF NOT EXISTS product_variants (
        id TEXT PRIMARY KEY,
        product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
        sku_code TEXT NOT NULL UNIQUE,
        barcode TEXT,
        options_json TEXT NOT NULL,
        price_delta_cents INTEGER NOT NULL DEFAULT 0,
        cost_price_cents INTEGER,
        inventory_quantity INTEGER NOT NULL DEFAULT 0,
        reserved_quantity INTEGER NOT NULL DEFAULT 0,
        low_stock_threshold INTEGER NOT NULL DEFAULT 5,
        allow_backorder INTEGER NOT NULL DEFAULT 0,
        weight_offset_grams INTEGER NOT NULL DEFAULT 0,
        cloaked_image_url TEXT,
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_variants_product_id ON product_variants(product_id);

      CREATE TABLE IF NOT EXISTS product_media (
        id TEXT PRIMARY KEY,
        product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
        url TEXT NOT NULL,
        cloaked_url TEXT,
        thumbnail_url TEXT,
        mime_type TEXT NOT NULL,
        file_size_bytes INTEGER NOT NULL DEFAULT 0,
        alt_text TEXT NOT NULL DEFAULT '',
        display_order INTEGER NOT NULL DEFAULT 0,
        provenance_proof_id TEXT,
        content_hash TEXT,
        perceptual_dhash TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_media_product_id ON product_media(product_id);

      CREATE TABLE IF NOT EXISTS orders (
        id TEXT PRIMARY KEY,
        store_id TEXT NOT NULL REFERENCES stores(id),
        order_number TEXT NOT NULL UNIQUE,
        customer_id TEXT,
        customer_email TEXT NOT NULL,
        customer_wallet TEXT,
        status TEXT NOT NULL DEFAULT 'DRAFT',
        fulfillment_status TEXT NOT NULL DEFAULT 'UNFULFILLED',
        subtotal_cents INTEGER NOT NULL,
        shipping_cents INTEGER NOT NULL DEFAULT 0,
        tax_cents INTEGER NOT NULL DEFAULT 0,
        discount_cents INTEGER NOT NULL DEFAULT 0,
        total_cents INTEGER NOT NULL,
        currency TEXT NOT NULL DEFAULT 'USD',
        shipping_address_json TEXT,
        billing_address_json TEXT,
        payment_rail TEXT,
        payment_method TEXT,
        payment_intent_id TEXT,
        escrow_id TEXT,
        carrier TEXT,
        tracking_number TEXT,
        tracking_url TEXT,
        delivered_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_orders_store_id ON orders(store_id);

      CREATE TABLE IF NOT EXISTS order_line_items (
        id TEXT PRIMARY KEY,
        order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        product_id TEXT NOT NULL REFERENCES products(id),
        variant_id TEXT NOT NULL REFERENCES product_variants(id),
        title TEXT NOT NULL,
        sku_code TEXT NOT NULL,
        unit_price_cents INTEGER NOT NULL,
        quantity INTEGER NOT NULL,
        total_discount_cents INTEGER NOT NULL DEFAULT 0,
        total_cents INTEGER NOT NULL,
        item_type TEXT NOT NULL DEFAULT 'PHYSICAL',
        booking_slot_id TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_line_items_order_id ON order_line_items(order_id);

      CREATE TABLE IF NOT EXISTS escrows (
        id TEXT PRIMARY KEY,
        order_id TEXT NOT NULL UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
        chain_id INTEGER NOT NULL,
        contract_address TEXT NOT NULL,
        on_chain_escrow_id INTEGER NOT NULL,
        escrow_type TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'INITIALIZED',
        token_address TEXT NOT NULL,
        total_amount_units TEXT NOT NULL,
        remaining_balance_units TEXT NOT NULL,
        released_amount_units TEXT NOT NULL DEFAULT '0',
        buyer_address TEXT NOT NULL,
        merchant_address TEXT NOT NULL,
        carrier_oracle_required INTEGER NOT NULL DEFAULT 1,
        carrier_oracle_signer TEXT,
        tracking_hash TEXT,
        carrier_id TEXT,
        tracking_number TEXT,
        timeout_timestamp INTEGER NOT NULL,
        carrier_release_grace_duration INTEGER NOT NULL DEFAULT 259200,
        carrier_proof_timestamp INTEGER,
        milestones_json TEXT NOT NULL DEFAULT '[]',
        deposit_tx_hash TEXT,
        release_tx_hash TEXT,
        refund_tx_hash TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_escrows_order_id ON escrows(order_id);

      CREATE TABLE IF NOT EXISTS inventory_reservations (
        id TEXT PRIMARY KEY,
        variant_id TEXT NOT NULL REFERENCES product_variants(id) ON DELETE CASCADE,
        session_id TEXT NOT NULL,
        order_id TEXT,
        quantity INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        is_claimed INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_reservations_variant_id ON inventory_reservations(variant_id);
      CREATE INDEX IF NOT EXISTS idx_reservations_session_id ON inventory_reservations(session_id);
      CREATE INDEX IF NOT EXISTS idx_reservations_expires_at ON inventory_reservations (expires_at);
    `);
    return;
  }

  // PostgreSQL DDL fallback
  const pool = client.rawClient as pkg.Pool;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS stores (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      slug TEXT NOT NULL UNIQUE,
      domain TEXT UNIQUE,
      owner_wallet_address TEXT NOT NULL,
      manifest_uri TEXT,
      manifest_hash TEXT,
      currency TEXT NOT NULL DEFAULT 'USD',
      settings_json JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_pg_stores_slug ON stores(slug);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_pg_stores_domain ON stores(domain);
    CREATE INDEX IF NOT EXISTS idx_pg_stores_owner ON stores(owner_wallet_address);

    CREATE TABLE IF NOT EXISTS products (
      id TEXT PRIMARY KEY,
      store_id TEXT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      slug TEXT NOT NULL,
      short_description TEXT,
      description TEXT NOT NULL,
      product_type TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'DRAFT',
      base_price_cents INTEGER NOT NULL,
      category TEXT NOT NULL,
      tags_json JSONB NOT NULL DEFAULT '[]'::jsonb,
      physical_attributes_json JSONB,
      seo_metadata_json JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_pg_products_store_id ON products(store_id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_pg_products_store_slug ON products(store_id, slug);

    CREATE TABLE IF NOT EXISTS product_variants (
      id TEXT PRIMARY KEY,
      product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      sku_code TEXT NOT NULL UNIQUE,
      barcode TEXT,
      options_json JSONB NOT NULL,
      price_delta_cents INTEGER NOT NULL DEFAULT 0,
      cost_price_cents INTEGER,
      inventory_quantity INTEGER NOT NULL DEFAULT 0,
      reserved_quantity INTEGER NOT NULL DEFAULT 0,
      low_stock_threshold INTEGER NOT NULL DEFAULT 5,
      allow_backorder BOOLEAN NOT NULL DEFAULT FALSE,
      weight_offset_grams INTEGER NOT NULL DEFAULT 0,
      cloaked_image_url TEXT,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_pg_variants_product_id ON product_variants(product_id);

    CREATE TABLE IF NOT EXISTS product_media (
      id TEXT PRIMARY KEY,
      product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      url TEXT NOT NULL,
      cloaked_url TEXT,
      thumbnail_url TEXT,
      mime_type TEXT NOT NULL,
      file_size_bytes INTEGER NOT NULL DEFAULT 0,
      alt_text TEXT NOT NULL DEFAULT '',
      display_order INTEGER NOT NULL DEFAULT 0,
      provenance_proof_id TEXT,
      content_hash TEXT,
      perceptual_dhash TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_pg_media_product_id ON product_media(product_id);

    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      store_id TEXT NOT NULL REFERENCES stores(id),
      order_number TEXT NOT NULL UNIQUE,
      customer_id TEXT,
      customer_email TEXT NOT NULL,
      customer_wallet TEXT,
      status TEXT NOT NULL DEFAULT 'DRAFT',
      fulfillment_status TEXT NOT NULL DEFAULT 'UNFULFILLED',
      subtotal_cents INTEGER NOT NULL,
      shipping_cents INTEGER NOT NULL DEFAULT 0,
      tax_cents INTEGER NOT NULL DEFAULT 0,
      discount_cents INTEGER NOT NULL DEFAULT 0,
      total_cents INTEGER NOT NULL,
      currency TEXT NOT NULL DEFAULT 'USD',
      shipping_address_json JSONB,
      billing_address_json JSONB,
      payment_rail TEXT,
      payment_method TEXT,
      payment_intent_id TEXT,
      escrow_id TEXT,
      carrier TEXT,
      tracking_number TEXT,
      tracking_url TEXT,
      delivered_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_pg_orders_store_id ON orders(store_id);

    CREATE TABLE IF NOT EXISTS order_line_items (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      product_id TEXT NOT NULL REFERENCES products(id),
      variant_id TEXT NOT NULL REFERENCES product_variants(id),
      title TEXT NOT NULL,
      sku_code TEXT NOT NULL,
      unit_price_cents INTEGER NOT NULL,
      quantity INTEGER NOT NULL,
      total_discount_cents INTEGER NOT NULL DEFAULT 0,
      total_cents INTEGER NOT NULL,
      item_type TEXT NOT NULL DEFAULT 'PHYSICAL',
      booking_slot_id TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_pg_line_items_order_id ON order_line_items(order_id);

    CREATE TABLE IF NOT EXISTS escrows (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
      chain_id INTEGER NOT NULL,
      contract_address TEXT NOT NULL,
      on_chain_escrow_id INTEGER NOT NULL,
      escrow_type TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'INITIALIZED',
      token_address TEXT NOT NULL,
      total_amount_units TEXT NOT NULL,
      remaining_balance_units TEXT NOT NULL,
      released_amount_units TEXT NOT NULL DEFAULT '0',
      buyer_address TEXT NOT NULL,
      merchant_address TEXT NOT NULL,
      carrier_oracle_required BOOLEAN NOT NULL DEFAULT TRUE,
      carrier_oracle_signer TEXT,
      tracking_hash TEXT,
      carrier_id TEXT,
      tracking_number TEXT,
      timeout_timestamp INTEGER NOT NULL,
      carrier_release_grace_duration INTEGER NOT NULL DEFAULT 259200,
      carrier_proof_timestamp INTEGER,
      milestones_json JSONB NOT NULL DEFAULT '[]'::jsonb,
      deposit_tx_hash TEXT,
      release_tx_hash TEXT,
      refund_tx_hash TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_pg_escrows_order_id ON escrows(order_id);

    CREATE TABLE IF NOT EXISTS inventory_reservations (
      id TEXT PRIMARY KEY,
      variant_id TEXT NOT NULL REFERENCES product_variants(id) ON DELETE CASCADE,
      session_id TEXT NOT NULL,
      order_id TEXT,
      quantity INTEGER NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      is_claimed BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_pg_reservations_variant_id ON inventory_reservations(variant_id);
    CREATE INDEX IF NOT EXISTS idx_pg_reservations_session_id ON inventory_reservations(session_id);
    CREATE INDEX IF NOT EXISTS idx_pg_reservations_expires_at ON inventory_reservations (expires_at);
  `);
}
