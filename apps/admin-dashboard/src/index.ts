/**
 * Platform operator console (wallet sign-in, domains, notification outbox,
 * ops status) plus the legacy backoffice helpers below.
 */

export { createAdminServer, adminRouteLabel } from './admin_server.js';
export type { AdminServerOptions, AdminFetchHandler } from './admin_server.js';
export { createDomainRoutes, domainBadge, toDomainRow, parseDomainFilter, matchesFilter } from './domains/server.js';
export type { AdminDomainStore, DomainBadge, DomainFilter, DomainRow } from './domains/server.js';
export { bearerMatches, MIN_ADMIN_TOKEN_LENGTH } from './domains/http.js';
export { createOperatorGate, parseOperatorAllowlist, toChecksumAddress, validateBreakGlassToken } from './operator_auth.js';
export type { Operator, OperatorGate } from './operator_auth.js';
export { listOutbox, maskEmail, maskEmailsIn } from './notifications.js';
export type { OutboxListing, OutboxListRow } from './notifications.js';
export { createOpsStatusSource, parseOpsUrl, parsePrometheus, summarizeOps } from './ops_status.js';
export type { OpsJobStatus, OpsStatus, OpsStatusSource } from './ops_status.js';
export { renderAdminPage } from './ui.js';

export class AdminDashboard {
  static readonly KANBAN_COLUMNS = [
    'New Orders',
    'Processing',
    'Awaiting Carrier Scan',
    'In Transit',
    'Completed',
  ] as const;

  /**
   * Generates formatted payload for 4x6 inch thermal shipping label printer.
   */
  static generateThermalLabel(params: {
    recipientName: string;
    shippingAddress: string;
    trackingNumber: string;
    carrier: string;
  }) {
    return {
      widthInches: 4,
      heightInches: 6,
      barcodeFormat: 'CODE128',
      tracking: params.trackingNumber,
      carrier: params.carrier,
      recipient: params.recipientName,
      address: params.shippingAddress,
      generatedAt: Date.now(),
    };
  }

  /**
   * Creates an audited inventory adjustment record.
   */
  static recordStockAdjustment(params: {
    sku: string;
    oldQty: number;
    newQty: number;
    reason: string;
    adjustedBy: string;
  }) {
    return {
      sku: params.sku,
      oldQty: params.oldQty,
      newQty: params.newQty,
      variance: params.newQty - params.oldQty,
      reason: params.reason,
      adjustedBy: params.adjustedBy,
      timestamp: Date.now(),
    };
  }
}
