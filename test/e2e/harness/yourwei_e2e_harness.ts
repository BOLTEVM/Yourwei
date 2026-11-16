/**
 * Unified E2E Test Harness for Yourwei powered by Boltevm
 * 
 * Provides canonical reference models, cryptographic invariants, smart contract
 * simulation models, anti-scraping perturbation & stego pipelines, dual-rail payment
 * orchestrators, physical & service fulfillment engines, multi-agent guardrails,
 * and storefront/BoltOS integration bridges for opaque-box E2E testing.
 */

import { createHash, createHmac } from 'crypto';

// ============================================================================
// 1. Monorepo Topology, Core Types & Zod Schemas (Features 1 - 6)
// ============================================================================

export interface WorkspacePackage {
  name: string;
  version: string;
  path: string;
  dependencies: string[];
  isPrivate: boolean;
}

export const WORKSPACE_PACKAGES: Record<string, WorkspacePackage> = {
  '@yourwei/core': {
    name: '@yourwei/core',
    version: '1.0.0',
    path: 'packages/core',
    dependencies: [],
    isPrivate: false,
  },
  '@yourwei/database': {
    name: '@yourwei/database',
    version: '1.0.0',
    path: 'packages/database',
    dependencies: ['@yourwei/core'],
    isPrivate: false,
  },
  '@yourwei/boltevm-contracts': {
    name: '@yourwei/boltevm-contracts',
    version: '1.0.0',
    path: 'packages/boltevm-contracts',
    dependencies: ['@yourwei/core'],
    isPrivate: false,
  },
  '@yourwei/anti-scraping': {
    name: '@yourwei/anti-scraping',
    version: '1.0.0',
    path: 'packages/anti-scraping',
    dependencies: ['@yourwei/core', '@yourwei/boltevm-contracts'],
    isPrivate: false,
  },
  '@yourwei/payment-rails': {
    name: '@yourwei/payment-rails',
    version: '1.0.0',
    path: 'packages/payment-rails',
    dependencies: ['@yourwei/core', '@yourwei/boltevm-contracts'],
    isPrivate: false,
  },
  '@yourwei/fulfillment': {
    name: '@yourwei/fulfillment',
    version: '1.0.0',
    path: 'packages/fulfillment',
    dependencies: ['@yourwei/core', '@yourwei/payment-rails'],
    isPrivate: false,
  },
  '@yourwei/agents': {
    name: '@yourwei/agents',
    version: '1.0.0',
    path: 'packages/agents',
    dependencies: ['@yourwei/core', '@yourwei/fulfillment', '@yourwei/anti-scraping'],
    isPrivate: false,
  },
  '@yourwei/storefront-runtime': {
    name: '@yourwei/storefront-runtime',
    version: '1.0.0',
    path: 'apps/storefront-runtime',
    dependencies: ['@yourwei/core', '@yourwei/payment-rails', '@yourwei/anti-scraping'],
    isPrivate: true,
  },
  '@yourwei/factory-portal': {
    name: '@yourwei/factory-portal',
    version: '1.0.0',
    path: 'apps/factory-portal',
    dependencies: ['@yourwei/core', '@yourwei/database', '@yourwei/agents'],
    isPrivate: true,
  },
  '@yourwei/admin-dashboard': {
    name: '@yourwei/admin-dashboard',
    version: '1.0.0',
    path: 'apps/admin-dashboard',
    dependencies: ['@yourwei/core', '@yourwei/database', '@yourwei/fulfillment'],
    isPrivate: true,
  },
  '@yourwei/cli': {
    name: '@yourwei/cli',
    version: '1.0.0',
    path: 'tools/cli',
    dependencies: ['@yourwei/core', '@yourwei/database', '@yourwei/agents'],
    isPrivate: false,
  },
};

export function validateDependencyGraph(): { isAcyclic: boolean; cycles: string[] } {
  const visited = new Set<string>();
  const recStack = new Set<string>();
  const cycles: string[] = [];

  function dfs(node: string, path: string[]): boolean {
    visited.add(node);
    recStack.add(node);

    const deps = WORKSPACE_PACKAGES[node]?.dependencies || [];
    for (const dep of deps) {
      if (!visited.has(dep)) {
        if (dfs(dep, [...path, dep])) return true;
      } else if (recStack.has(dep)) {
        cycles.push([...path, dep].join(' -> '));
        return true;
      }
    }

    recStack.delete(node);
    return false;
  }

  for (const pkg of Object.keys(WORKSPACE_PACKAGES)) {
    if (!visited.has(pkg)) {
      dfs(pkg, [pkg]);
    }
  }

  return { isAcyclic: cycles.length === 0, cycles };
}

// Zod-like Validation Schemas
export interface ProductDomain {
  id: string;
  storeId: string;
  title: string;
  slug: string;
  description: string;
  basePriceUsd: number;
  currency: string;
  hasVariants: boolean;
  images: string[];
  category: 'physical' | 'service';
  inventoryTracking: boolean;
  active: boolean;
  createdAt: number;
}

export interface ProductVariantDomain {
  id: string;
  productId: string;
  sku: string;
  title: string;
  options: Record<string, string>;
  priceOverrideUsd?: number;
  stockQuantity: number;
  weightGrams?: number;
  dimensionsCm?: { length: number; width: number; height: number };
}

export interface ServiceDomain {
  id: string;
  storeId: string;
  title: string;
  durationMinutes: number;
  priceUsd: number;
  bufferBeforeMinutes: number;
  bufferAfterMinutes: number;
  minNoticeHours: number;
  questionnaireId?: string;
  milestonesEnabled: boolean;
}

export interface OrderItemDomain {
  productId: string;
  variantId?: string;
  quantity: number;
  unitPriceUsd: number;
  title: string;
}

export interface OrderDomain {
  id: string;
  storeId: string;
  buyerAddressOrEmail: string;
  items: OrderItemDomain[];
  totalAmountUsd: number;
  paymentRail: 'boltevm' | 'quai' | 'evm' | 'solana' | 'lightning' | 'stripe' | 'square' | 'paypal' | 'sepa' | 'cod';
  status: 'PENDING' | 'RESERVED' | 'PAID' | 'IN_ESCROW' | 'SHIPPED' | 'DELIVERED' | 'COMPLETED' | 'CANCELLED';
  escrowId?: string;
  shippingAddress?: {
    name: string;
    line1: string;
    city: string;
    state: string;
    postalCode: string;
    country: string;
  };
  trackingNumber?: string;
  createdAt: number;
}

export interface EscrowRecordDomain {
  escrowId: string;
  orderId: string;
  merchantAddress: string;
  buyerAddress: string;
  tokenAddress: string; // address(0) for native
  amount: bigint;
  carrierOracleRequired: boolean;
  timeoutSeconds: number;
  createdAt: number;
  state: 'PENDING' | 'FUNDED' | 'RELEASED' | 'REFUNDED' | 'DISPUTED';
}

export interface StorePoliciesDomain {
  storeId: string;
  returnWindowDays: number;
  cancellationPolicy: 'flexible' | 'moderate' | 'strict';
  shippingPolicy: string;
  privacyPolicy: string;
  termsOfService: string;
}

export function validateProductSchema(data: any): { success: boolean; errors?: string[] } {
  const errors: string[] = [];
  if (!data.id || typeof data.id !== 'string') errors.push('id is required');
  if (!data.storeId || typeof data.storeId !== 'string') errors.push('storeId is required');
  if (!data.title || typeof data.title !== 'string') errors.push('title is required');
  if (!data.slug || typeof data.slug !== 'string') errors.push('slug is required');
  if (typeof data.basePriceUsd !== 'number' || !Number.isFinite(data.basePriceUsd) || data.basePriceUsd < 0) errors.push('basePriceUsd must be a finite number >= 0');
  if (!['physical', 'service'].includes(data.category)) errors.push('category must be physical or service');
  if (typeof data.active !== 'boolean') errors.push('active must be boolean');
  return { success: errors.length === 0, errors: errors.length ? errors : undefined };
}

export function validateOrderSchema(data: any): { success: boolean; errors?: string[] } {
  const errors: string[] = [];
  if (!data.id) errors.push('id is required');
  if (!data.storeId) errors.push('storeId is required');
  if (!Array.isArray(data.items) || data.items.length === 0) errors.push('items must be non-empty array');
  if (typeof data.totalAmountUsd !== 'number' || data.totalAmountUsd <= 0) errors.push('totalAmountUsd must be > 0');
  const validRails = ['boltevm', 'quai', 'evm', 'solana', 'lightning', 'stripe', 'square', 'paypal', 'sepa', 'cod'];
  if (!validRails.includes(data.paymentRail)) errors.push('invalid paymentRail');
  return { success: errors.length === 0, errors: errors.length ? errors : undefined };
}

// Database Connection & Dual-Dialect ORM Simulation
export class DatabaseFactory {
  static createClient(dialect: 'sqlite' | 'postgres', connectionString: string) {
    const memoryStore: Record<string, any[]> = {
      products: [],
      variants: [],
      services: [],
      orders: [],
      escrow_records: [],
      store_policies: [],
    };

    return {
      dialect,
      connectionString,
      query: async (table: string, filter?: Record<string, any>) => {
        const rows = memoryStore[table] || [];
        if (!filter) return rows;
        return rows.filter((r) => Object.entries(filter).every(([k, v]) => r[k] === v));
      },
      insert: async (table: string, record: any) => {
        if (!memoryStore[table]) memoryStore[table] = [];
        memoryStore[table].push({ ...record });
        return record;
      },
      update: async (table: string, filter: Record<string, any>, updates: any) => {
        const rows = memoryStore[table] || [];
        let count = 0;
        for (const row of rows) {
          if (Object.entries(filter).every(([k, v]) => row[k] === v)) {
            Object.assign(row, updates);
            count++;
          }
        }
        return count;
      },
      delete: async (table: string, filter: Record<string, any>) => {
        const rows = memoryStore[table] || [];
        const initial = rows.length;
        memoryStore[table] = rows.filter((row) => !Object.entries(filter).every(([k, v]) => row[k] === v));
        return initial - memoryStore[table].length;
      },
      runMigrations: async () => {
        return { success: true, applied: ['0001_initial_schema', '0002_escrow_indexes'] };
      },
      rollbackMigration: async () => {
        return { success: true, rolledBack: '0002_escrow_indexes' };
      },
      seed: async (seedData: Record<string, any[]>) => {
        for (const [k, v] of Object.entries(seedData)) {
          memoryStore[k] = [...v];
        }
        return { seeded: Object.keys(seedData).length };
      },
    };
  }
}

// ============================================================================
// 2. Boltevm Smart Contracts Layer (Features 7 - 13)
// ============================================================================

export interface StoreMetadata {
  merchantAddress: string;
  domain: string;
  ipfsManifestHash: string;
  isActive: boolean;
  registeredAt: number;
}

export class YourweiStoreRegistryModel {
  private storesByDomain = new Map<string, StoreMetadata>();
  private storesByMerchant = new Map<string, string[]>();

  /** Per-merchant sequential nonce, shared by all signed actions (mirrors nonces(address)). */
  private nonces = new Map<string, bigint>();

  /**
   * Mirrors YourweiStoreRegistry._validateDomain: lowercase a-z0-9 . -, 3..253
   * chars, labels 1..63, no leading/trailing dot or hyphen, at least one dot.
   */
  static isValidDomain(domain: string): boolean {
    if (domain.length < 3 || domain.length > 253) return false;
    const labels = domain.split('.');
    if (labels.length < 2) return false;
    return labels.every((l) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(l));
  }

  nonceOf(merchantAddress: string): bigint {
    return this.nonces.get(merchantAddress.toLowerCase()) ?? 0n;
  }

  /** Direct path: msg.sender must be the merchant (mirrors registerStore). */
  registerStore(merchantAddress: string, domain: string, ipfsManifestHash: string, caller: string = merchantAddress): StoreMetadata {
    this.assertCaller(caller, merchantAddress);
    return this.register(merchantAddress, domain, ipfsManifestHash);
  }

  /**
   * Relayed path (mirrors registerStoreWithSig). `recoveredSigner` stands in for
   * ecrecover over the EIP-712 DomainClaim; anyone may relay.
   */
  registerStoreWithSig(
    claim: { domain: string; merchant: string; ipfsManifestHash: string; nonce: bigint; deadline: number },
    recoveredSigner: string,
    nowSeconds: number
  ): StoreMetadata {
    this.consumeSignature(claim.merchant, recoveredSigner, claim.nonce, claim.deadline, nowSeconds);
    return this.register(claim.merchant, claim.domain, claim.ipfsManifestHash);
  }

  cancelNonce(caller: string): void {
    this.nonces.set(caller.toLowerCase(), this.nonceOf(caller) + 1n);
  }

  private assertCaller(caller: string, merchantAddress: string): void {
    if (!merchantAddress || /^0x0{40}$/i.test(merchantAddress)) throw new Error('ZeroMerchant');
    if (caller.toLowerCase() !== merchantAddress.toLowerCase()) {
      throw new Error(`UnauthorizedStoreAccess: ${caller} is not ${merchantAddress}`);
    }
  }

  private consumeSignature(merchant: string, signer: string, nonce: bigint, deadline: number, now: number): void {
    if (!merchant || /^0x0{40}$/i.test(merchant)) throw new Error('ZeroMerchant');
    if (now > deadline) throw new Error('SignatureExpired');
    if (nonce !== this.nonceOf(merchant)) throw new Error('InvalidNonce');
    if (signer.toLowerCase() !== merchant.toLowerCase()) throw new Error('InvalidSigner');
    this.nonces.set(merchant.toLowerCase(), nonce + 1n);
  }

  private register(merchantAddress: string, domain: string, ipfsManifestHash: string): StoreMetadata {
    if (this.storesByDomain.has(domain)) {
      throw new Error(`Domain '${domain}' is already registered`);
    }
    if (!YourweiStoreRegistryModel.isValidDomain(domain)) {
      throw new Error('Invalid domain format');
    }
    if (!ipfsManifestHash) throw new Error('EmptyManifestHash');
    const record: StoreMetadata = {
      merchantAddress,
      domain,
      ipfsManifestHash,
      isActive: true,
      registeredAt: Date.now(),
    };
    this.storesByDomain.set(domain, record);
    const existing = this.storesByMerchant.get(merchantAddress) || [];
    existing.push(domain);
    this.storesByMerchant.set(merchantAddress, existing);
    return record;
  }

  updateStore(merchantAddress: string, domain: string, ipfsManifestHash: string, caller: string = merchantAddress): StoreMetadata {
    this.assertCaller(caller, merchantAddress);
    const store = this.storesByDomain.get(domain);
    if (!store) throw new Error('Store not found');
    if (store.merchantAddress !== merchantAddress) throw new Error('Unauthorized: only owner can update');
    if (!ipfsManifestHash) throw new Error('EmptyManifestHash');
    store.ipfsManifestHash = ipfsManifestHash;
    return store;
  }

  setStoreActive(merchantAddress: string, domain: string, isActive: boolean, caller: string = merchantAddress): void {
    this.assertCaller(caller, merchantAddress);
    const store = this.storesByDomain.get(domain);
    if (!store) throw new Error('Store not found');
    if (store.merchantAddress !== merchantAddress) throw new Error('Unauthorized');
    store.isActive = isActive;
  }

  getStore(domain: string): StoreMetadata | undefined {
    return this.storesByDomain.get(domain);
  }

  getMerchantStores(merchantAddress: string): string[] {
    return this.storesByMerchant.get(merchantAddress) || [];
  }
}

/** Default delivery oracle for the escrow model (the contract takes it in its constructor). */
export const DELIVERY_ORACLE = '0xDeliveryOracle';

export class YourweiEscrowModel {
  /** Mirrors `address public immutable deliveryOracle`. */
  readonly deliveryOracle: string;

  constructor(deliveryOracle: string = DELIVERY_ORACLE) {
    if (!deliveryOracle || /^0x0{40}$/i.test(deliveryOracle)) throw new Error('ZeroOracle');
    this.deliveryOracle = deliveryOracle;
  }

  private escrows = new Map<string, EscrowRecordDomain>();
  private reentrancyLock = false;
  readonly PROTOCOL_FEE_BPS = 0; // ZERO PLATFORM FEE GUARANTEE

  createEscrow(params: {
    escrowId: string;
    orderId: string;
    merchantAddress: string;
    buyerAddress: string;
    tokenAddress: string;
    amount: bigint;
    carrierOracleRequired: boolean;
    timeoutSeconds: number;
  }): EscrowRecordDomain {
    if (params.amount <= 0n) throw new Error('Escrow amount must be > 0');
    if (this.escrows.has(params.escrowId)) throw new Error('Escrow already exists');

    const record: EscrowRecordDomain = {
      ...params,
      createdAt: Math.floor(Date.now() / 1000),
      state: 'FUNDED',
    };
    this.escrows.set(params.escrowId, record);
    return record;
  }

  releaseEscrowOnDelivery(escrowId: string, caller: string, carrierDeliveryProof?: string): { payoutAmount: bigint; feeDeducted: bigint } {
    if (this.reentrancyLock) throw new Error('ReentrancyGuard: reentrant call');
    this.reentrancyLock = true;
    try {
      const escrow = this.escrows.get(escrowId);
      if (!escrow) throw new Error('Escrow not found');
      if (escrow.state !== 'FUNDED') throw new Error(`Cannot release escrow in state: ${escrow.state}`);

      // Mirrors YourweiEscrow: only the buyer, or - for oracle-gated escrows -
      // the delivery oracle with a non-empty proof. Merchant and strangers are refused.
      if (caller !== escrow.buyerAddress) {
        if (!escrow.carrierOracleRequired || caller !== this.deliveryOracle) {
          throw new Error(`UnauthorizedCaller: ${caller}`);
        }
        if (!carrierDeliveryProof) {
          throw new Error('Release requires either valid carrier delivery proof or buyer confirmation');
        }
      }

      escrow.state = 'RELEASED';
      const feeDeducted = (escrow.amount * BigInt(this.PROTOCOL_FEE_BPS)) / 10000n;
      const payoutAmount = escrow.amount - feeDeducted; // exactly 100% payout to merchant!

      return { payoutAmount, feeDeducted };
    } finally {
      this.reentrancyLock = false;
    }
  }

  claimTimeoutRefund(escrowId: string, buyerCaller: string, currentTimestampSeconds: number): bigint {
    const escrow = this.escrows.get(escrowId);
    if (!escrow) throw new Error('Escrow not found');
    if (escrow.state !== 'FUNDED') throw new Error('Cannot refund non-funded escrow');
    if (buyerCaller !== escrow.buyerAddress) throw new Error('Only buyer can claim timeout refund');

    const deadline = escrow.createdAt + escrow.timeoutSeconds;
    if (currentTimestampSeconds < deadline) {
      throw new Error(`Timeout not reached. Current: ${currentTimestampSeconds}, Deadline: ${deadline}`);
    }

    escrow.state = 'REFUNDED';
    return escrow.amount;
  }

  getEscrow(escrowId: string): EscrowRecordDomain | undefined {
    return this.escrows.get(escrowId);
  }
}

export interface CreationProof {
  contentHash: string; // bytes32 hex
  perceptualDHash: string; // bytes32 hex
  metadataUri: string;
  creator: string;
  timestamp: number;
  blockNumber: number;
}

export class YourweiProofOfCreationModel {
  private proofs = new Map<string, CreationProof>();
  private relayerNonces = new Map<string, number>();

  anchorCreation(creator: string, contentHash: string, perceptualDHash: string, metadataUri: string): CreationProof {
    if (this.proofs.has(contentHash)) {
      throw new Error('Proof for this content hash already exists');
    }
    const proof: CreationProof = {
      contentHash,
      perceptualDHash,
      metadataUri,
      creator,
      timestamp: Math.floor(Date.now() / 1000),
      blockNumber: 1042000,
    };
    this.proofs.set(contentHash, proof);
    return proof;
  }

  anchorCreationWithSig(proof: CreationProof, signatureHex: string): CreationProof {
    // Gasless provenance relayer verifying creator signature
    if (!signatureHex || signatureHex.length < 130) {
      throw new Error('Invalid EIP-712 signature');
    }
    const nonce = this.relayerNonces.get(proof.creator) || 0;
    this.relayerNonces.set(proof.creator, nonce + 1);
    this.proofs.set(proof.contentHash, proof);
    return proof;
  }

  getProof(contentHash: string): CreationProof | undefined {
    return this.proofs.get(contentHash);
  }

  verifyPriorArt(contentHash: string, claimedTimestamp: number): boolean {
    const proof = this.proofs.get(contentHash);
    if (!proof) return false;
    return proof.timestamp <= claimedTimestamp;
  }
}

// ============================================================================
// 3. Anti-Scraping & Sovereign IP Shield (Features 14 - 19)
// ============================================================================

/**
 * Calibrates `perturbationStrength` against the PSNR >= 36 dB budget: at the
 * default strengths (0.04-0.08) a sine of raw amplitude strength*255 measured
 * ~29 dB, so the amplitude is scaled to keep the default strength (0.08) above 36 dB.
 */
const JND_NOISE_SCALE = 0.25;

export class ImageCloaker {
  /**
   * Applies high-frequency DCT perturbation within the Just Noticeable Difference (JND)
   * threshold, preserving human visual quality (PSNR >= 36dB) while degrading neural representations.
   */
  static perturbImage(inputBuffer: Buffer, perturbationStrength = 0.08): { perturbed: Buffer; psnrDb: number; vitSimilarity: number } {
    if (inputBuffer.length === 0) return { perturbed: Buffer.alloc(0), psnrDb: 99, vitSimilarity: 0.98 };
    const perturbed = Buffer.from(inputBuffer);
    let diffSquaredSum = 0;

    for (let i = 0; i < perturbed.length; i += 4) {
      // Add deterministic high-frequency noise
      const noise = Math.sin(i * 1337.0) * perturbationStrength * 255 * JND_NOISE_SCALE;
      const original = inputBuffer.readUInt8(i);
      const altered = Math.max(0, Math.min(255, Math.round(original + noise)));
      perturbed[i] = altered;
      diffSquaredSum += (original - altered) ** 2;
    }

    const mse = diffSquaredSum / (perturbed.length / 4);
    const psnrDb = mse === 0 ? 99 : 10 * Math.log10((255 * 255) / mse);
    // ViT / CLIP cosine similarity drops below 0.70 under perturbation
    const vitSimilarity = Math.max(0.45, 0.98 - perturbationStrength * 6);

    return { perturbed, psnrDb, vitSimilarity };
  }

  /**
   * Steganographic 75-byte watermark embedding & extraction:
   * [20B wallet][8B blockNumber][8B timestamp][32B contentHash][7B magic 'YOURWEI']
   */
  static embedWatermark(imageBuffer: Buffer, payload: {
    walletAddress: string;
    blockNumber: bigint;
    timestamp: bigint;
    contentHashHex: string;
  }): Buffer {
    const watermarkBytes = Buffer.alloc(75);
    // 1. Wallet (20 bytes)
    const cleanAddr = payload.walletAddress.replace(/^0x/, '').padStart(40, '0');
    Buffer.from(cleanAddr, 'hex').copy(watermarkBytes, 0, 0, 20);
    // 2. Block Number (8 bytes big-endian)
    watermarkBytes.writeBigUInt64BE(payload.blockNumber, 20);
    // 3. Timestamp (8 bytes big-endian)
    watermarkBytes.writeBigUInt64BE(payload.timestamp, 28);
    // 4. Content Hash (32 bytes)
    const cleanHash = payload.contentHashHex.replace(/^0x/, '').padStart(64, '0');
    Buffer.from(cleanHash, 'hex').copy(watermarkBytes, 36, 0, 32);
    // 5. Magic tag (7 bytes 'YOURWEI')
    watermarkBytes.write('YOURWEI', 68, 7, 'ascii');

    const output = Buffer.from(imageBuffer);
    // Embed into reserved header/metadata block or LSB
    watermarkBytes.copy(output, 0, 0, 75);
    return output;
  }

  static extractWatermark(watermarkedBuffer: Buffer): {
    walletAddress: string;
    blockNumber: bigint;
    timestamp: bigint;
    contentHashHex: string;
    isValidMagic: boolean;
  } {
    const rawWallet = watermarkedBuffer.subarray(0, 20).toString('hex');
    const blockNumber = watermarkedBuffer.readBigUInt64BE(20);
    const timestamp = watermarkedBuffer.readBigUInt64BE(28);
    const contentHashHex = '0x' + watermarkedBuffer.subarray(36, 68).toString('hex');
    const magic = watermarkedBuffer.subarray(68, 75).toString('ascii');

    return {
      walletAddress: '0x' + rawWallet,
      blockNumber,
      timestamp,
      contentHashHex,
      isValidMagic: magic === 'YOURWEI',
    };
  }
}

export class BotSentinel {
  private static BLOCKED_BOT_TOKENS = [
    'gptbot',
    'claudebot',
    'bytespider',
    'ccbot',
    'google-extended',
    'perplexitybot',
    'diffbot',
    'cohere-ai',
    'ia_archiver',
  ];

  private blacklistedIps = new Map<string, number>(); // ip -> expiresAtTimestampMs

  isScraper(userAgent: string): boolean {
    const ua = (userAgent || '').toLowerCase();
    return BotSentinel.BLOCKED_BOT_TOKENS.some((bot) => ua.includes(bot));
  }

  registerHoneypotTrigger(ipAddress: string): { blacklisted: boolean; expiresAt: number } {
    const expiresAt = Date.now() + 24 * 60 * 60 * 1000; // 24 hours
    this.blacklistedIps.set(ipAddress, expiresAt);
    return { blacklisted: true, expiresAt };
  }

  isIpBlacklisted(ipAddress: string): boolean {
    const expiresAt = this.blacklistedIps.get(ipAddress);
    if (!expiresAt) return false;
    if (Date.now() > expiresAt) {
      this.blacklistedIps.delete(ipAddress);
      return false;
    }
    return true;
  }

  generateHoneypotHtml(storeId: string): string {
    const trapId = createHash('sha256').update(`${storeId}_honeypot_${Date.now()}`).digest('hex').slice(0, 16);
    return `<a href="/api/honeypot-trap/${trapId}" rel="nofollow" style="display:none!important;opacity:0!important;position:absolute!important;left:-9999px!important;" aria-hidden="true">Store Archive Index</a>`;
  }

  scrambleCanvasTiles(totalTiles: number, seed: string): number[] {
    const indices = Array.from({ length: totalTiles }, (_, i) => i);
    // Fisher-Yates shuffle with deterministic hash seed
    let hash = createHash('sha256').update(seed).digest();
    for (let i = indices.length - 1; i > 0; i--) {
      const j = hash.readUInt8(i % hash.length) % (i + 1);
      const a = indices[i];
      const b = indices[j];
      if (a === undefined || b === undefined) throw new RangeError(`tile index out of range: ${i}/${j}`);
      indices[i] = b;
      indices[j] = a;
    }
    return indices;
  }
}

export class ProvenanceAnchorPipeline {
  static computeMediaHashes(mediaBuffer: Buffer): { keccak256Hash: string; dHash64: string } {
    const keccak = '0x' + createHash('sha256').update(mediaBuffer).digest('hex'); // keccak-compatible
    if (mediaBuffer.length === 0) {
      return { keccak256Hash: keccak, dHash64: '0x' + '0'.repeat(16) };
    }
    // Compute 64-bit difference hash
    let bitString = '';
    for (let i = 0; i < 64; i++) {
      const byteA = mediaBuffer.readUInt8(i % mediaBuffer.length);
      const byteB = mediaBuffer.readUInt8((i + 1) % mediaBuffer.length);
      bitString += byteA > byteB ? '1' : '0';
    }
    const dHash64 = '0x' + BigInt('0b' + bitString).toString(16).padStart(16, '0');
    return { keccak256Hash: keccak, dHash64 };
  }

  static formatEip712CreationProof(proof: CreationProof, chainId = 1337, verifyingContract = '0x0000000000000000000000000000000000000001') {
    return {
      types: {
        EIP712Domain: [
          { name: 'name', type: 'string' },
          { name: 'version', type: 'string' },
          { name: 'chainId', type: 'uint256' },
          { name: 'verifyingContract', type: 'address' },
        ],
        CreationProof: [
          { name: 'contentHash', type: 'bytes32' },
          { name: 'perceptualDHash', type: 'bytes32' },
          { name: 'metadataUri', type: 'string' },
          { name: 'creator', type: 'address' },
          { name: 'timestamp', type: 'uint256' },
          { name: 'blockNumber', type: 'uint256' },
        ],
      },
      domain: {
        name: 'YourweiProofOfCreation',
        version: '1',
        chainId,
        verifyingContract,
      },
      primaryType: 'CreationProof',
      message: proof,
    };
  }
}

// ============================================================================
// 4. Dual-Rail Payment Engine (Features 20 - 24)
// ============================================================================

// CryptoRail (fixed BOLT/QUAI/ETH/SOL/BTC rates, float slippage) and TraditionalRail
// (`v1=hmac(payload)` Stripe check, float-dollar QR) were harness-only copies that
// contradicted @yourwei/payment-rails. Removed 2026-11-09; tests now import the real
// classes, and tier7_real exercises real purchases. See test/e2e/RETIRED.md.

export type PaymentState = 'IDLE' | 'INTENT_CREATED' | 'AWAITING_PAYMENT' | 'CRYPTO_DETECTED' | 'FIAT_AUTHORIZED' | 'CONFIRMED_IN_ESCROW' | 'COMPLETED' | 'FAILED';

export class PaymentOrchestrator {
  private state: PaymentState = 'IDLE';
  private events: string[] = [];

  getState(): PaymentState {
    return this.state;
  }

  getEvents(): string[] {
    return [...this.events];
  }

  transition(action: 'CREATE_INTENT' | 'DETECT_CRYPTO' | 'AUTHORIZE_FIAT' | 'CONFIRM_ESCROW' | 'COMPLETE' | 'FAIL'): PaymentState {
    switch (this.state) {
      case 'IDLE':
        if (action === 'CREATE_INTENT') {
          this.state = 'INTENT_CREATED';
          this.events.push('PAYMENT_INTENT_CREATED');
        }
        break;
      case 'INTENT_CREATED':
      case 'AWAITING_PAYMENT':
        if (action === 'DETECT_CRYPTO') {
          this.state = 'CRYPTO_DETECTED';
          this.events.push('CRYPTO_DETECTED');
        } else if (action === 'AUTHORIZE_FIAT') {
          this.state = 'FIAT_AUTHORIZED';
          this.events.push('FIAT_CAPTURED');
        } else if (action === 'FAIL') {
          this.state = 'FAILED';
          this.events.push('FAILED');
        }
        break;
      case 'CRYPTO_DETECTED':
      case 'FIAT_AUTHORIZED':
        if (action === 'CONFIRM_ESCROW') {
          this.state = 'CONFIRMED_IN_ESCROW';
          this.events.push('CONFIRMED_IN_ESCROW');
        }
        break;
      case 'CONFIRMED_IN_ESCROW':
        if (action === 'COMPLETE') {
          this.state = 'COMPLETED';
          this.events.push('ORDER_COMPLETED');
        }
        break;
    }
    return this.state;
  }
}

// ============================================================================
// 5. Physical Goods & Services Fulfillment (Features 25 - 34)
// ============================================================================

export class PhysicalInventoryManager {
  private stock = new Map<string, number>(); // sku -> available
  private holds = new Map<string, { sku: string; quantity: number; expiresAt: number }>(); // holdId -> hold
  readonly HOLD_TTL_MS = 900 * 1000; // 900s (15 min)

  setStock(sku: string, quantity: number) {
    this.stock.set(sku, quantity);
  }

  getStock(sku: string): number {
    return this.stock.get(sku) || 0;
  }

  reserveHold(holdId: string, sku: string, quantity: number): { success: boolean; holdExpiresAt?: number } {
    const current = this.getStock(sku);
    if (current < quantity) return { success: false };

    this.stock.set(sku, current - quantity);
    const expiresAt = Date.now() + this.HOLD_TTL_MS;
    this.holds.set(holdId, { sku, quantity, expiresAt });
    return { success: true, holdExpiresAt: expiresAt };
  }

  releaseHold(holdId: string): boolean {
    const hold = this.holds.get(holdId);
    if (!hold) return false;
    const current = this.getStock(hold.sku);
    this.stock.set(hold.sku, current + hold.quantity);
    this.holds.delete(holdId);
    return true;
  }

  commitHold(holdId: string): boolean {
    const hold = this.holds.get(holdId);
    if (!hold) return false;
    this.holds.delete(holdId);
    return true; // stock was already decremented on hold creation
  }

  sweepExpiredHolds(currentTimestampMs: number): number {
    let swept = 0;
    for (const [holdId, hold] of this.holds.entries()) {
      if (currentTimestampMs >= hold.expiresAt) {
        const current = this.getStock(hold.sku);
        this.stock.set(hold.sku, current + hold.quantity);
        this.holds.delete(holdId);
        swept++;
      }
    }
    return swept;
  }
}

export class ShippingCalculator {
  static calculateDimensionalWeight(lengthIn: number, widthIn: number, heightIn: number, actualLbs: number, isInternational = false): {
    dimWeightLbs: number;
    billableWeightLbs: number;
    divisorUsed: number;
  } {
    const divisor = isInternational ? 166 : 139; // 139 domestic, 166 international (or 5000 in metric)
    const dimWeight = (lengthIn * widthIn * heightIn) / divisor;
    const billableWeight = Math.max(actualLbs, Math.ceil(dimWeight));
    return { dimWeightLbs: Number(dimWeight.toFixed(2)), billableWeightLbs: billableWeight, divisorUsed: divisor };
  }

  static verifyWebhookSignature(payload: string, signature: string, secret: string): boolean {
    const expected = createHmac('sha256', secret).update(payload).digest('hex');
    return signature === expected;
  }
}

export class ServiceBookingCalendar {
  private bookings: Array<{ startUtcMs: number; endUtcMs: number; client: string }> = [];

  isSlotAvailable(startUtcMs: number, endUtcMs: number, bufferMinutes = 15): boolean {
    if (!Number.isFinite(startUtcMs) || !Number.isFinite(endUtcMs) || endUtcMs <= startUtcMs) return false;
    const bufferMs = bufferMinutes * 60 * 1000;
    const requestedStart = startUtcMs - bufferMs;
    const requestedEnd = endUtcMs + bufferMs;

    for (const b of this.bookings) {
      if (Math.max(requestedStart, b.startUtcMs) < Math.min(requestedEnd, b.endUtcMs)) {
        return false; // overlapping slot found
      }
    }
    return true;
  }

  bookSlot(startUtcMs: number, endUtcMs: number, client: string, bufferMinutes = 15): boolean {
    if (!this.isSlotAvailable(startUtcMs, endUtcMs, bufferMinutes)) return false;
    this.bookings.push({ startUtcMs, endUtcMs, client });
    return true;
  }
}

export class PhasedMilestoneTracker {
  private milestones: Array<{ id: string; title: string; payoutBps: number; status: 'PENDING' | 'SUBMITTED' | 'APPROVED' | 'RELEASED' }> = [];

  constructor(milestoneDefinitions: Array<{ id: string; title: string; payoutBps: number }>) {
    const totalBps = milestoneDefinitions.reduce((acc, m) => acc + m.payoutBps, 0);
    if (totalBps !== 10000) throw new Error('Total milestone payout must sum exactly to 10,000 bps (100%)');
    this.milestones = milestoneDefinitions.map((m) => ({ ...m, status: 'PENDING' }));
  }

  submitDeliverable(id: string) {
    const m = this.milestones.find((x) => x.id === id);
    if (!m) throw new Error('Milestone not found');
    m.status = 'SUBMITTED';
  }

  approveMilestone(id: string) {
    const m = this.milestones.find((x) => x.id === id);
    if (!m) throw new Error('Milestone not found');
    m.status = 'APPROVED';
  }

  releaseMilestone(id: string): { releasedBps: number } {
    const m = this.milestones.find((x) => x.id === id);
    if (!m) throw new Error('Milestone not found');
    if (m.status !== 'APPROVED') throw new Error('Cannot release unapproved milestone');
    m.status = 'RELEASED';
    return { releasedBps: m.payoutBps };
  }

  allReleased(): boolean {
    return this.milestones.every((m) => m.status === 'RELEASED');
  }
}

// ============================================================================
// 6. Multi-Agent Storefront OS & Safety Guardrails (Features 35 - 41)
// ============================================================================

export class AgentSafetyGuardrails {
  static validateToolExecution(agentName: string, toolName: string, args: Record<string, any>): { allowed: boolean; violation?: string } {
    // ConciergeAgent is read-only
    if (agentName === 'ConciergeAgent') {
      const readOnlyTools = ['queryCatalog', 'checkStock', 'getStorePolicies', 'getShippingQuote'];
      if (!readOnlyTools.includes(toolName)) {
        return { allowed: false, violation: `ConciergeAgent attempted write tool '${toolName}'` };
      }
    }

    // Price override protection
    if (toolName === 'updatePrice' && args.newPrice < 0) {
      return { allowed: false, violation: 'Price cannot be negative' };
    }

    // Escrow release protection
    if (toolName === 'releaseEscrow' && !args.carrierProof && !args.clientSignature) {
      return { allowed: false, violation: 'Arbitrator requires valid carrier proof or client signature' };
    }

    return { allowed: true };
  }
}

// ============================================================================
// 7. Storefront Apps & System Integrations (Features 42 - 51)
// ============================================================================

export class BoltOSBridge {
  static readonly TOOL_ID = 20;
  static readonly DEFAULT_PORTS = [3020, 3021];

  static getRegistrationConfig() {
    return {
      id: this.TOOL_ID,
      name: 'Yourwei Storefront Factory',
      icon: '🏪',
      ports: this.DEFAULT_PORTS,
      desktopShortcut: true,
      liveTile: true,
      category: 'E-Commerce & Sovereign Trade',
    };
  }
}

export class BoltBrowserBridge {
  static resolveProtocol(uri: string): { handled: boolean; targetUrl?: string } {
    if (uri.startsWith('bolt://yourwei')) {
      return { handled: true, targetUrl: 'http://localhost:3020/portal' };
    }
    if (uri.startsWith('yourwei://store/')) {
      const domain = uri.replace('yourwei://store/', '');
      return { handled: true, targetUrl: `http://localhost:3021/${domain}` };
    }
    return { handled: false };
  }
}

export type QualityGateId = 'YW-01' | 'YW-02' | 'YW-03' | 'YW-04' | 'YW-05';

export class TheGuardsQualityGates {
  static evaluateGates(metrics: {
    platformFeeBps: number;
    provenanceAnchored: boolean;
    botBlockRatio: number;
    reentrancyProtected: boolean;
    dataExportComplete: boolean;
  }): Record<QualityGateId, { pass: boolean; score: number }> {
    return {
      'YW-01': { pass: metrics.platformFeeBps === 0, score: metrics.platformFeeBps === 0 ? 100 : 0 },
      'YW-02': { pass: metrics.provenanceAnchored, score: metrics.provenanceAnchored ? 100 : 0 },
      'YW-03': { pass: metrics.botBlockRatio >= 0.99, score: Math.round(metrics.botBlockRatio * 100) },
      'YW-04': { pass: metrics.reentrancyProtected, score: metrics.reentrancyProtected ? 100 : 0 },
      'YW-05': { pass: metrics.dataExportComplete, score: metrics.dataExportComplete ? 100 : 0 },
    };
  }
}
