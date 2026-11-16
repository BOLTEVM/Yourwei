/**
 * Factory Portal Web App: 60-second wizard, live preview generator, and 100% data export utility.
 */

export { createStudioServer, listTemplates, studioRouteLabel } from './studio/server.js';
export type { StudioServerOptions, FetchHandler, TemplateSummary } from './studio/server.js';
export { SqliteDraftStore, DraftTooLargeError, STUDIO_DRAFTS_SCHEMA_VERSION } from './studio/draft_store.js';
export type { DraftRecord, DraftSaveResult, DraftSummary, SqliteDraftStoreOptions } from './studio/draft_store.js';
export { generateBlockFormSchemas, blockFormSchemaFor, objectFormFields, fillDraftBookkeeping, humanizeKey } from './studio/form_schema.js';
export type { BlockFormSchema, FormField, FormFieldKind } from './studio/form_schema.js';
export {
  PREVIEW_MESSAGE_SOURCE,
  PREVIEW_MESSAGE_VERSION,
  annotateEditableText,
  buildPreviewBridgeScript,
  injectPreviewBridge,
} from './studio/preview_bridge.js';
export type { PreviewMessage } from './studio/preview_bridge.js';
export { MAX_DRAFT_BODY_BYTES, MAX_JSON_BODY_BYTES, PreviewTokens, appCsp, previewCsp } from './studio/http.js';

export interface StoreCreationWizardInput {
  name: string;
  category: 'physical' | 'service';
  walletAddress: string;
  theme: string;
}

export class FactoryPortal {
  static readonly WIZARD_STEPS = [
    'store_info',
    'select_theme',
    'add_first_product',
    'configure_payout_wallet',
    'deploy',
  ] as const;

  static validateWallet(wallet: string): boolean {
    return /^0x[0-9a-fA-F]{40}$/.test(wallet);
  }

  static getPreviewUrl(storeSlug: string, port = 3020): string {
    return `http://localhost:${port}/preview?store=${encodeURIComponent(storeSlug)}`;
  }

  static generateDnsRecords(subdomain: string, target = 'edge.yourwei.store') {
    return [
      { type: 'CNAME', host: subdomain, value: target },
      { type: 'TXT', host: `_yourwei-verify.${subdomain}`, value: `yw-verify=${Date.now()}` },
    ];
  }

  /**
   * 100% Data Export Utility: Zero vendor lock-in export of database rows and media catalog.
   */
  static exportFullStoreData(data: {
    products: any[];
    variants: any[];
    orders: any[];
    policies: any[];
    mediaCatalog?: any[];
  }) {
    return {
      version: '1.0.0',
      exportedAt: Date.now(),
      tables: {
        products: data.products,
        variants: data.variants,
        orders: data.orders,
        store_policies: data.policies,
      },
      mediaCatalog: data.mediaCatalog || [],
      sqlDump: [
        ...data.products.map((p) => `INSERT INTO products (id, title) VALUES ('${p.id}', '${p.title}');`),
        ...data.orders.map((o) => `INSERT INTO orders (id, totalAmountUsd) VALUES ('${o.id}', ${o.totalAmountUsd});`),
      ].join('\n'),
    };
  }
}
