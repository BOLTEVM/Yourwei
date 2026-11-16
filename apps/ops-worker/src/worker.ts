import { DomainService } from '@yourwei/domain-manager/domain_service';
import { edgeConfigFromEnv } from '@yourwei/domain-manager/dns_instructions';
import { SqliteDomainStore } from '@yourwei/domain-manager/sqlite_domain_store';
import type { DomainConfig } from '@yourwei/domain-manager/types';
import { createNotifier, transportFromEnv, type NotifierService, type Transport } from '@yourwei/notifications';
import { createLogger, createMetrics, parseLogLevel, type Logger, type Metrics } from '@yourwei/observability';
import { CaddyCertificateProvider } from './caddy_cert_provider.js';
import { JsonFileContactDirectory, type ContactDirectory } from './contacts.js';
import { backupDatabaseJob, type BackupFile } from './jobs/backup_database.js';
import { drainNotificationsJob } from './jobs/drain_notifications.js';
import { recheckDomainsJob } from './jobs/recheck_domains.js';
import { renewCertificatesJob } from './jobs/renew_certificates.js';
import { SqliteNoticeStateStore } from './notice_state.js';
import { createOpsHandler } from './ops_server.js';
import { Scheduler } from './scheduler.js';

export const JOB_NAMES = ['recheckDomains', 'renewCertificates', 'backupDatabase', 'drainNotifications'] as const;
export type JobName = (typeof JOB_NAMES)[number];

export interface OpsWorkerConfig {
  dbPath: string;
  backupDir: string;
  backupKeep: number;
  contactsFile: string;
  host: string;
  port: number;
  metricsToken?: string;
  disabledJobs: Set<JobName>;
  dashboardUrlTemplate?: string;
  caddyTlsHost?: string;
  caddyTlsPort: number;
  shutdownGraceMs: number;
}

function int(raw: string | undefined, fallback: number, name: string, min = 0): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min) throw new Error(`${name} must be an integer >= ${min}`);
  return n;
}

export function configFromEnv(env: Record<string, string | undefined> = process.env): OpsWorkerConfig {
  const disabled = new Set<JobName>();
  for (const j of (env.OPS_DISABLED_JOBS ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
    if (!(JOB_NAMES as readonly string[]).includes(j)) throw new Error(`OPS_DISABLED_JOBS: unknown job ${j} (${JOB_NAMES.join(', ')})`);
    disabled.add(j as JobName);
  }
  const token = env.OPS_METRICS_TOKEN?.trim();
  if (token && token.length < 16) throw new Error('OPS_METRICS_TOKEN must be at least 16 characters');
  const tpl = env.YOURWEI_DASHBOARD_DOMAIN_URL?.trim();
  if (tpl && !/^https:\/\/([a-z0-9-]+\.)*yourwei\.store(\/|$)/i.test(tpl)) {
    throw new Error('YOURWEI_DASHBOARD_DOMAIN_URL must be an https URL on yourwei.store');
  }
  return {
    dbPath: env.YOURWEI_DB_PATH?.trim() || './data/yourwei.db',
    backupDir: env.YOURWEI_BACKUP_DIR?.trim() || './data/backups',
    backupKeep: int(env.YOURWEI_BACKUP_KEEP, 28, 'YOURWEI_BACKUP_KEEP', 1),
    contactsFile: env.YOURWEI_CONTACTS_FILE?.trim() || './data/contacts.json',
    host: env.OPS_HOST?.trim() || '127.0.0.1',
    port: int(env.OPS_PORT, 3024, 'OPS_PORT'),
    ...(token ? { metricsToken: token } : {}),
    disabledJobs: disabled,
    ...(tpl ? { dashboardUrlTemplate: tpl } : {}),
    ...(env.CADDY_TLS_HOST?.trim() ? { caddyTlsHost: env.CADDY_TLS_HOST.trim() } : {}),
    caddyTlsPort: int(env.CADDY_TLS_PORT, 443, 'CADDY_TLS_PORT', 1),
    shutdownGraceMs: int(env.OPS_SHUTDOWN_GRACE_MS, 30_000, 'OPS_SHUTDOWN_GRACE_MS'),
  };
}

export interface OpsWorkerDeps {
  env?: Record<string, string | undefined>;
  logger?: Logger;
  metrics?: Metrics;
  transport?: Transport;
  contacts?: ContactDirectory;
  /** Off-box backup copy hook. */
  uploadBackup?: (file: BackupFile) => Promise<void>;
}

export interface OpsWorker {
  scheduler: Scheduler;
  handler: (req: Request) => Response;
  notifier: NotifierService;
  logger: Logger;
  metrics: Metrics;
  config: OpsWorkerConfig;
  /** Stops jobs (waiting for in-flight runs), then closes every SQLite handle. */
  close(): Promise<void>;
}

/** Wires every job from env. Does not start timers or listen; see server.ts. */
export function createOpsWorker(deps: OpsWorkerDeps = {}): OpsWorker {
  const env = deps.env ?? process.env;
  const config = configFromEnv(env);
  const logger = deps.logger ?? createLogger('ops-worker', { level: parseLogLevel(env.LOG_LEVEL) });
  const metrics = deps.metrics ?? createMetrics();
  const contacts = deps.contacts ?? new JsonFileContactDirectory(config.contactsFile);
  const sent = metrics.counter('ops_notification_send_events_total', 'Per-message outbox outcomes.', ['template', 'result']);
  const notifier = createNotifier({
    transport: deps.transport ?? transportFromEnv(env),
    outboxPath: config.dbPath,
    env,
    onSent: (row) => sent.inc({ template: row.template, result: 'sent' }),
    onFailed: (row, status, error) => {
      sent.inc({ template: row.template, result: status === 'dead' ? 'dead' : 'retry' });
      (status === 'dead' ? logger.error : logger.warn).call(logger, 'notification send failed', {
        outboxId: row.id, template: row.template, attempts: row.attempts, status, error,
      });
    },
  });

  const closers: Array<() => void> = [() => notifier.close()];
  const scheduler = new Scheduler({ logger: logger.child({ component: 'scheduler' }), metrics });
  const dashboardUrl = config.dashboardUrlTemplate
    ? (cfg: DomainConfig) => config.dashboardUrlTemplate!
        .replace('{storeId}', encodeURIComponent(cfg.storeId))
        .replace('{domain}', encodeURIComponent(cfg.domain))
    : undefined;

  const needsDomains = !config.disabledJobs.has('recheckDomains') || !config.disabledJobs.has('renewCertificates');
  if (needsDomains) {
    const edge = edgeConfigFromEnv(env);
    const store = new SqliteDomainStore(config.dbPath);
    closers.push(() => store.close());
    const service = new DomainService({
      edge,
      store,
      certificates: new CaddyCertificateProvider({
        ...(config.caddyTlsHost ? { connectHost: config.caddyTlsHost } : {}),
        port: config.caddyTlsPort,
      }),
    });
    if (!config.disabledJobs.has('recheckDomains')) {
      const notices = new SqliteNoticeStateStore(config.dbPath);
      closers.push(() => notices.close());
      scheduler.add(recheckDomainsJob({ store, service, notices, contacts, notifier, metrics, ...(dashboardUrl ? { dashboardUrl } : {}) }));
    }
    if (!config.disabledJobs.has('renewCertificates')) {
      scheduler.add(renewCertificatesJob({ store, service, contacts, notifier, metrics, ...(dashboardUrl ? { dashboardUrl } : {}) }));
    }
  }
  if (!config.disabledJobs.has('backupDatabase')) {
    scheduler.add(backupDatabaseJob({
      dbPath: config.dbPath, backupDir: config.backupDir, keep: config.backupKeep, metrics,
      ...(deps.uploadBackup ? { upload: deps.uploadBackup } : {}),
    }));
  }
  if (!config.disabledJobs.has('drainNotifications')) {
    scheduler.add(drainNotificationsJob({ notifier, metrics }));
  }

  if (!config.metricsToken) logger.warn('OPS_METRICS_TOKEN not set; /__metrics is disabled');
  const handler = createOpsHandler({ scheduler, metrics, logger, ...(config.metricsToken ? { metricsToken: config.metricsToken } : {}) });

  let closed = false;
  return {
    scheduler, handler, notifier, logger, metrics, config,
    async close() {
      if (closed) return;
      closed = true;
      await scheduler.stop(config.shutdownGraceMs);
      for (const c of closers.reverse()) {
        try { c(); } catch (e) { logger.warn('close failed', { error: e }); }
      }
    },
  };
}
