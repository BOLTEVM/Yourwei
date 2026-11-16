import type { DomainConfig, DomainStatus } from '@yourwei/domain-manager/types';
import type { VerificationResult } from '@yourwei/domain-manager/dns_verifier';
import type { NotifierService } from '@yourwei/notifications';
import type { Metrics } from '@yourwei/observability';
import type { ContactDirectory } from '../contacts.js';
import type { NoticeCategory, NoticeStateStore } from '../notice_state.js';
import type { Job } from '../scheduler.js';

export interface DomainLister {
  all(): DomainConfig[] | Promise<DomainConfig[]>;
}
export interface DomainVerifier {
  verifyDomain(domain: string): Promise<{ config: DomainConfig; result: VerificationResult }>;
}
export type Enqueuer = Pick<NotifierService, 'enqueue'>;

export interface RecheckDomainsDeps {
  store: DomainLister;
  service: DomainVerifier;
  notices: NoticeStateStore;
  contacts: ContactDirectory;
  notifier: Enqueuer;
  metrics: Metrics;
  /** Optional https link to the domain settings page (must be on yourwei.store). */
  dashboardUrl?: (cfg: DomainConfig) => string | undefined;
  now?: () => number;
  intervalMs?: number;
}

export function categoryOf(status: DomainStatus): NoticeCategory {
  if (status === 'active' || status === 'dns_verified' || status === 'issuing_cert') return 'live';
  if (status === 'misconfigured') return 'broken';
  return 'none';
}

/**
 * Every 15 minutes: re-verify DNS for every connected domain via
 * DomainService.verifyDomain (which persists the new status), then tell the
 * merchant about a transition into live (`domain_live`) or misconfigured
 * (`domain_broken`).
 *
 * "Never notify twice for the same transition": the last category the
 * merchant heard about is persisted (ops_domain_notices). A domain the worker
 * has never seen is seeded silently from its status BEFORE this run's check,
 * so pre-existing live domains do not get a surprise email, but a real
 * transition during the check does. Statuses that are neither live nor broken
 * (error, pending) never move the baseline, so live -> error -> live is silent.
 */
export function recheckDomainsJob(deps: RecheckDomainsDeps): Job {
  const now = deps.now ?? Date.now;
  const checks = deps.metrics.counter('ops_domain_checks_total', 'Domain DNS re-checks by result.', ['result']);
  const notices = deps.metrics.counter('ops_domain_notifications_total', 'Domain notifications enqueued.', ['template']);
  const byStatus = deps.metrics.gauge('ops_domains', 'Domains by status after the last re-check.', ['status']);

  return {
    name: 'recheckDomains',
    intervalMs: deps.intervalMs ?? 15 * 60 * 1000,
    async run({ signal, logger }) {
      const all = await deps.store.all();
      const summary = { checked: 0, notified: 0, missingContact: 0, resolverFailures: 0, errors: 0 };
      const statusCounts = new Map<DomainStatus, number>();
      for (const cfg of all) {
        if (signal.aborted) break;
        // Seed before verifying, so a crash after verifyDomain persisted a new
        // status still leaves a baseline that shows the transition next run.
        let rec = deps.notices.get(cfg.domain);
        if (!rec) {
          deps.notices.set(cfg.domain, categoryOf(cfg.status), false, now());
          rec = deps.notices.get(cfg.domain);
        }
        let after: DomainConfig;
        try {
          const r = await deps.service.verifyDomain(cfg.domain);
          after = r.config;
          summary.checked++;
          if (r.result.resolverFailure) {
            summary.resolverFailures++;
            checks.inc({ result: 'resolver_failure' });
          } else {
            checks.inc({ result: r.result.verified ? 'verified' : 'not_verified' });
          }
        } catch (e) {
          summary.errors++;
          checks.inc({ result: 'error' });
          logger.error('domain re-check failed', { domain: cfg.domain, error: e });
          continue;
        }
        statusCounts.set(after.status, (statusCounts.get(after.status) ?? 0) + 1);

        const cat = categoryOf(after.status);
        if (cat === 'none' || cat === rec?.category) continue;
        const template = cat === 'live' ? 'domain_live' : 'domain_broken';
        const contact = await deps.contacts.contactFor(after.storeId);
        if (!contact) {
          // Baseline is NOT advanced: the email goes out once a contact exists.
          summary.missingContact++;
          logger.warn('no contact for store; notification deferred', { domain: after.domain, storeId: after.storeId, template });
          continue;
        }
        const data: Record<string, unknown> = { storeName: contact.storeName ?? after.domain, domain: after.domain };
        if (template === 'domain_broken' && after.lastError) data.reason = after.lastError;
        const link = template === 'domain_broken' ? deps.dashboardUrl?.(after) : undefined;
        if (link) data.dashboardUrl = link;
        try {
          const { deduped } = await deps.notifier.enqueue({
            to: contact.email, template, data,
            idempotencyKey: `${template}:${after.domain}:${(rec?.seq ?? 0) + 1}`,
          });
          deps.notices.set(after.domain, cat, true, now());
          if (!deduped) {
            summary.notified++;
            notices.inc({ template });
          }
          logger.info('domain transition notified', { domain: after.domain, from: rec?.category, to: cat, template, deduped });
        } catch (e) {
          summary.errors++;
          logger.error('could not enqueue domain notification', { domain: after.domain, template, error: e });
        }
      }
      for (const s of ['pending_dns', 'dns_verified', 'issuing_cert', 'active', 'misconfigured', 'error'] as const) {
        byStatus.set({ status: s }, statusCounts.get(s) ?? 0);
      }
      return { domains: all.length, ...summary };
    },
  };
}
