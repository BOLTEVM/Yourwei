import type { YourweiDatabaseClient } from './client.js';

export interface SeedResult {
  storeId: string;
  productIds: string[];
  variantIds: string[];
  orderId: string;
  escrowId: string;
}

export async function seedDatabase(client: YourweiDatabaseClient): Promise<SeedResult> {
  const now = new Date();
  const schema = client.schema as any;
  const db = client.db as any;

  // 1. Seed Store: Artisan Alchemists
  const storeId = 'store_artisan_alchemists_001';
  await db.insert(schema.stores).values({
    id: storeId,
    name: 'Artisan Alchemists Sovereign Studio',
    slug: 'artisan-alchemists',
    domain: 'artisan.yourwei.store',
    ownerWalletAddress: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
    manifestUri: 'ipfs://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi',
    manifestHash: '0x1c8aff950685c2ed4bc3174f3472287b56d9517b9c948127319a09a7a36deac8',
    currency: 'USD',
    settingsJson: {
      theme: { primaryColor: '#0a0a0c', accentColor: '#06b6d4', logoUrl: 'https://cdn.yourwei.store/artisan/logo.png' },
      policies: { returnWindowDays: 14, zeroTrackingPromise: true, shippingCarriers: ['USPS', 'UPS'] },
      notifications: { orderAlertEmail: 'merchant@artisanalchemists.io' },
      feeExtractionPercentage: 0,
    },
    createdAt: now,
    updatedAt: now,
  }).onConflictDoNothing();

  // 2. Seed Products (Physical, Digital, Service)
  const prodPhysicalId = 'prod_ceramic_mug_001';
  const prodDigitalId = 'prod_storefront_blueprint_002';
  const prodServiceId = 'prod_contract_audit_003';

  await db.insert(schema.products).values([
    {
      id: prodPhysicalId,
      storeId,
      title: 'Cyber Obsidian Ceramic Mug',
      slug: 'cyber-obsidian-ceramic-mug',
      shortDescription: 'Hand-thrown obsidian clay mug with reactive teal glaze.',
      description: 'Handcrafted stoneware fired at 1220C with thermal retention and ergonomic thumb rest.',
      productType: 'PHYSICAL',
      status: 'ACTIVE',
      basePriceCents: 3800, // $38.00
      category: 'Home & Kitchen',
      tagsJson: ['stoneware', 'obsidian', 'artisan', 'cyberpunk'],
      physicalAttributesJson: {
        length: 10, width: 10, height: 12, unit: 'CM',
        weight: 420, weightUnit: 'G', hsTariffCode: '6912.00', countryOfOrigin: 'US',
        requiresShipping: true,
      },
      seoMetadataJson: {
        metaTitle: 'Cyber Obsidian Ceramic Mug | Artisan Alchemists',
        metaDescription: 'Handcrafted artisan ceramic mug fired at 1220C.',
      },
      createdAt: now,
      updatedAt: now,
    },
    {
      id: prodDigitalId,
      storeId,
      title: 'Sovereign Storefront Blueprint PDF',
      slug: 'sovereign-storefront-blueprint',
      shortDescription: 'Comprehensive guide to edge deployment and zero-fee escrows.',
      description: '45-page technical manual covering self-hosted storefront architecture.',
      productType: 'DIGITAL',
      status: 'ACTIVE',
      basePriceCents: 1900, // $19.00
      category: 'Digital Goods',
      tagsJson: ['ebook', 'blueprint', 'boltevm', 'sovereign'],
      physicalAttributesJson: null,
      seoMetadataJson: {
        metaTitle: 'Sovereign Storefront Blueprint | PDF',
        metaDescription: 'Complete architecture guide for decentralized edge storefronts.',
      },
      createdAt: now,
      updatedAt: now,
    },
    {
      id: prodServiceId,
      storeId,
      title: 'Smart Contract & Store Security Audit',
      slug: 'smart-contract-store-security-audit',
      shortDescription: 'Comprehensive architectural and adversarial audit for storefronts.',
      description: 'Full inspection of payment rails, honeypots, and escrow parameters.',
      productType: 'SERVICE',
      status: 'ACTIVE',
      basePriceCents: 45000, // $450.00
      category: 'Professional Services',
      tagsJson: ['audit', 'security', 'solidity', 'escrow'],
      physicalAttributesJson: null,
      seoMetadataJson: {
        metaTitle: 'Security Audit Service | Artisan Alchemists',
        metaDescription: 'Professional security audit for smart contracts and storefronts.',
      },
      createdAt: now,
      updatedAt: now,
    },
  ]).onConflictDoNothing();

  // 3. Seed Product Variants
  const varMugLg = 'var_mug_large_matte_001';
  const varMugStd = 'var_mug_std_gloss_002';
  const varBlueprint = 'var_blueprint_single_001';
  const varAudit = 'var_audit_sprint_001';

  await db.insert(schema.productVariants).values([
    {
      id: varMugLg,
      productId: prodPhysicalId,
      skuCode: 'MUG-OBS-LG-MATTE',
      barcode: '850012345678',
      optionsJson: { size: 'Large (450ml)', finish: 'Matte Obsidian' },
      priceDeltaCents: 400,
      costPriceCents: 1200,
      inventoryQuantity: 25,
      reservedQuantity: 2,
      lowStockThreshold: 5,
      allowBackorder: false,
      weightOffsetGrams: 50,
      cloakedImageUrl: 'https://cdn.yourwei.store/artisan/mug_large_cloaked.webp',
      isActive: true,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: varMugStd,
      productId: prodPhysicalId,
      skuCode: 'MUG-OBS-STD-GLOSS',
      barcode: '850012345679',
      optionsJson: { size: 'Standard (350ml)', finish: 'Gloss Obsidian' },
      priceDeltaCents: 0,
      costPriceCents: 1000,
      inventoryQuantity: 50,
      reservedQuantity: 0,
      lowStockThreshold: 5,
      allowBackorder: false,
      weightOffsetGrams: 0,
      cloakedImageUrl: 'https://cdn.yourwei.store/artisan/mug_std_cloaked.webp',
      isActive: true,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: varBlueprint,
      productId: prodDigitalId,
      skuCode: 'BP-SOV-PDF',
      optionsJson: { format: 'PDF + ePub' },
      priceDeltaCents: 0,
      inventoryQuantity: 9999,
      reservedQuantity: 0,
      lowStockThreshold: 10,
      allowBackorder: true,
      isActive: true,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: varAudit,
      productId: prodServiceId,
      skuCode: 'AUDIT-SPRINT-5D',
      optionsJson: { timeline: '5 Business Days' },
      priceDeltaCents: 0,
      inventoryQuantity: 3,
      reservedQuantity: 0,
      lowStockThreshold: 1,
      allowBackorder: false,
      isActive: true,
      createdAt: now,
      updatedAt: now,
    },
  ]).onConflictDoNothing();

  // 4. Seed Product Media
  await db.insert(schema.productMedia).values([
    {
      id: 'media_mug_hero_001',
      productId: prodPhysicalId,
      url: 'https://cdn.yourwei.store/artisan/mug_hero_original.jpg',
      cloakedUrl: 'https://cdn.yourwei.store/artisan/mug_hero_cloaked.webp',
      thumbnailUrl: 'https://cdn.yourwei.store/artisan/mug_hero_thumb.webp',
      mimeType: 'image/webp',
      fileSizeBytes: 428190,
      altText: 'Obsidian ceramic mug on reclaimed wood workbench',
      displayOrder: 0,
      provenanceProofId: '0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef',
      contentHash: '0xabcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890',
      perceptualDHash: '0x8f9c1e2d3b4a5061',
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'media_mug_detail_002',
      productId: prodPhysicalId,
      url: 'https://cdn.yourwei.store/artisan/mug_detail_original.jpg',
      cloakedUrl: 'https://cdn.yourwei.store/artisan/mug_detail_cloaked.webp',
      thumbnailUrl: 'https://cdn.yourwei.store/artisan/mug_detail_thumb.webp',
      mimeType: 'image/webp',
      fileSizeBytes: 312450,
      altText: 'Macro glaze detail showing electric teal crystalline bloom',
      displayOrder: 1,
      provenanceProofId: '0x2234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef',
      contentHash: '0xbbcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890',
      perceptualDHash: '0x7e8d2c3b4a5f6172',
      createdAt: now,
      updatedAt: now,
    },
  ]).onConflictDoNothing();

  // 5. Seed Order
  const orderId = 'ord_seed_202611_001';
  await db.insert(schema.orders).values({
    id: orderId,
    storeId,
    orderNumber: 'YW-202611-0001',
    customerEmail: 'collector@boltevm.com',
    customerWallet: '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC',
    status: 'ESCROW_LOCKED',
    fulfillmentStatus: 'UNFULFILLED',
    subtotalCents: 8400, // 2 x ($38.00 + $4.00) = $84.00
    shippingCents: 1200, // $12.00
    taxCents: 0,
    discountCents: 0,
    totalCents: 9600, // $96.00
    currency: 'USD',
    shippingAddressJson: {
      fullName: 'Sovereign Patron',
      company: 'Bolt Ecosystem Labs',
      addressLine1: '402 Decentralized Way',
      city: 'Austin',
      stateOrProvince: 'TX',
      postalCode: '78701',
      country: 'US',
      email: 'collector@boltevm.com',
    },
    paymentRail: 'BOLTEVM_NATIVE',
    paymentMethod: 'BOLT',
    paymentIntentId: '0x9876543210fedcba9876543210fedcba9876543210fedcba9876543210fedcba',
    escrowId: 'esc_seed_001',
    carrier: 'USPS',
    trackingNumber: '9400111899562537684920',
    createdAt: now,
    updatedAt: now,
  }).onConflictDoNothing();

  // 6. Seed Order Line Item
  await db.insert(schema.orderLineItems).values({
    id: 'li_seed_001',
    orderId,
    productId: prodPhysicalId,
    variantId: varMugLg,
    title: 'Cyber Obsidian Ceramic Mug - Large (450ml)',
    skuCode: 'MUG-OBS-LG-MATTE',
    unitPriceCents: 4200,
    quantity: 2,
    totalDiscountCents: 0,
    totalCents: 8400,
    itemType: 'PHYSICAL',
    createdAt: now,
    updatedAt: now,
  }).onConflictDoNothing();

  // 7. Seed Escrow
  const escrowId = 'esc_seed_001';
  await db.insert(schema.escrows).values({
    id: escrowId,
    orderId,
    chainId: 1, // Boltevm L1
    contractAddress: '0x5FbDB2315678afecb367f032d93F642f64180aa3',
    onChainEscrowId: 1,
    escrowType: 'PHYSICAL_SHIPMENT',
    state: 'DEPOSITED',
    tokenAddress: '0x0000000000000000000000000000000000000000', // Native BOLT
    totalAmountUnits: '1000000000000000000', // 1.0 BOLT
    remainingBalanceUnits: '1000000000000000000',
    releasedAmountUnits: '0',
    buyerAddress: '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC',
    merchantAddress: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
    carrierOracleRequired: true,
    carrierOracleSigner: null,
    trackingHash: '0x5566778899aabbccddeeff00112233445566778899aabbccddeeff0011223344',
    carrierId: 'USPS',
    trackingNumber: '9400111899562537684920',
    timeoutTimestamp: Math.floor(Date.now() / 1000) + 14 * 86400,
    carrierReleaseGraceDuration: 259200,
    carrierProofTimestamp: null,
    milestonesJson: [],
    depositTxHash: '0x9876543210fedcba9876543210fedcba9876543210fedcba9876543210fedcba',
    createdAt: now,
    updatedAt: now,
  }).onConflictDoNothing();

  // 8. Seed Inventory Reservation
  await db.insert(schema.inventoryReservations).values({
    id: 'res_seed_001',
    variantId: varMugLg,
    sessionId: 'sess_shopper_live_001',
    orderId,
    quantity: 2,
    expiresAt: new Date(Date.now() + 900 * 1000),
    isClaimed: true,
    createdAt: now,
    updatedAt: now,
  }).onConflictDoNothing();

  return {
    storeId,
    productIds: [prodPhysicalId, prodDigitalId, prodServiceId],
    variantIds: [varMugLg, varMugStd, varBlueprint, varAudit],
    orderId,
    escrowId,
  };
}
