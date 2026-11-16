import type { DomainConfig } from '@yourwei/domain-manager/types';
import { needsRenewal } from '@yourwei/domain-manager/ssl_manager';
import type { Metrics } from '@yourwei/observability';
import type { ContactDirectory } from '../contacts.js';
import type { Job } from '../scheduler.js';
import type { DomainLister, Enqueuer } from './recheck_domains.js';

export interface DomainProvisioner {
  provision(domain: string): Promise<DomainConfig>;
}

export interface RenewCertificatesDeps {
  store: DomainLister;
  /** A DomainService constructed WITH a CertificateProvider (e.g. CaddyCertificateProvider). */
  service: DomainProvisioner;
  contacts: ContactDirectory;
  notifier: Enqueuer;
  metrics: Metrics;
  /**
   * Also issue the first certificate for dns_verified domains, and retry
   * domains left in `error` by a failed issuance (DNS verified earlier).
   * Default true. With false only active domains inside the window are renewed.
   */
  issueInitial?: boolean;
  dashboardUrl?: (cfg: DomainConfig) => string | undefined;
  now?: () => number;
  intervalMs?: number;
}

const DAY_MS = 86_400_000;

/** Which domains this run should (re)provision. */
export function dueForCertificate(cfg: DomainConfig, now: number, issueInitial: boolean): boolean {
  if (cfg.status === 'active') return needsRenewal(cfg.certificate, now);
  if (!issueInitial) return false;
  if (cfg.status === 'dns_verified') return true;
  return cfg.status === 'error' && cfg.verifiedAt !== undefined;
}

/**
 * Hourly: DomainService.provision for every active domain inside the renewal
 * window (ssl_manager.RENEWAL_WINDOW_MS, 30 days). A failed renewal leaves the
 * domain in `error` with the reason (that is what provisionCertificate does),
 * increments ops_cert_renewals_total{outcome="error"} and emails
 * `cert_renewal_failed`, at most once per domain per UTC day (idempotency key
 * includes the day; the outbox dedupes repeats).
 */
export function renewCertificatesJob(deps: RenewCertificatesDeps): Job {
  const now = deps.now ?? Date.now;
  const issueInitial = deps.issueInitial ?? true;
  const renewals = deps.metrics.counter('ops_cert_renewals_total', 'Certificate issuance/renewal attempts by outcome.', ['outcome']);
  const daysLeft = deps.metrics.gauge('ops_cert_min_days_remaining', 'Fewest days left on any active certificate.');

  return {
    name: 'renewCertificates',
    intervalMs: deps.intervalMs ?? 60 * 60 * 1000,
    async run({ signal, logger }) {
      const all = await deps.store.all();
      const t = now();
      const summary = { due: 0, renewed: 0, failed: 0, notified: 0 };
      let minDays = Infinity;
      for (const cfg of all) {
        if (cfg.status === 'active' && cfg.certificate) {
          minDays = Math.min(minDays, Math.floor((cfg.certificate.expiresAt - t) / DAY_MS));
        }
      }
      if (Number.isFinite(minDays)) daysLeft.set(undefined, minDays);

      for (const cfg of all) {
        if (signal.aborted) break;
        if (!dueForCertificate(cfg, t, issueInitial)) continue;
        summary.due++;
        let next: DomainConfig | undefined;
        let failure: string | undefined;
        try {
          next = await deps.service.provision(cfg.domain);
          if (next.status !== 'active') failure = next.lastError ?? `domain ended in ${next.status}`;
        } catch (e) {
          failure = e instanceof Error ? e.message : String(e);
        }
        if (!failure) {
          summary.renewed++;
          renewals.inc({ outcome: 'ok' });
          logger.info('certificate issued', { domain: cfg.domain, expiresAt: next?.certificate?.expiresAt });
          continue;
        }
        summary.failed++;
        renewals.inc({ outcome: 'error' });
        logger.error('certificate renewal failed', { domain: cfg.domain, reason: failure });
        const contact = await deps.contacts.contactFor(cfg.storeId);
        if (!contact) {
          logger.warn('no contact for store; renewal failure not emailed', { domain: cfg.domain, storeId: cfg.storeId });
          continue;
        }
        const data: Record<string, unknown> = { storeName: contact.storeName ?? cfg.domain, domain: cfg.domain, reason: failure.slice(0, 1000) };
        if (cfg.certificate) data.expiresAt = cfg.certificate.expiresAt;
        const link = deps.dashboardUrl?.(cfg);
        if (link) data.dashboardUrl = link;
        try {
          const day = new Date(t).toISOString().slice(0, 10);
          const { deduped } = await deps.notifier.enqueue({
            to: contact.email, template: 'cert_renewal_failed', data,
            idempotencyKey: `cert_renewal_failed:${cfg.domain}:${day}`,
          });
          if (!deduped) summary.notified++;
        } catch (e) {
          logger.error('could not enqueue renewal-failure notification', { domain: cfg.domain, error: e });
        }
      }
      return summary;
    },
  };
}
