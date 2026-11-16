/** Contract section 7. */
export type NotificationTemplate = 'domain_live' | 'domain_broken' | 'cert_renewal_failed' | 'order_paid' | 'booking_confirmed';

export const NOTIFICATION_TEMPLATES: readonly NotificationTemplate[] = [
  'domain_live', 'domain_broken', 'cert_renewal_failed', 'order_paid', 'booking_confirmed',
];

export interface NotificationRequest {
  to: string;
  template: NotificationTemplate;
  data: Record<string, unknown>;
}

/** Contract section 7. */
export interface Notifier {
  send(n: NotificationRequest): Promise<void>;
}

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

export interface OutgoingEmail extends RenderedEmail {
  from: string;
  to: string;
  /** Stable across retries of the same notification. Sent to providers that support it. */
  idempotencyKey: string;
  replyTo?: string;
}

export interface Transport {
  readonly name: string;
  send(email: OutgoingEmail): Promise<{ providerId?: string }>;
}

/** A failed send. `retryable` decides between a later retry and the dead-letter. */
export class TransportError extends Error {
  constructor(message: string, readonly retryable: boolean, readonly status?: number) {
    super(message);
    this.name = 'TransportError';
  }
}

export class TemplateDataError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TemplateDataError';
  }
}
