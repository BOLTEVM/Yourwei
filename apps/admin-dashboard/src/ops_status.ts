import { maskEmailsIn } from './notifications.js';

/**
 * Server-side reader for the ops-worker's /__healthz and /__metrics. The
 * browser only ever sees the summary this module builds, never raw metrics
 * or the metrics token.
 */

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** Default intervals of the ops-worker jobs, used when /__healthz is unavailable. */
export const DEFAULT_JOB_INTERVALS_MS: Readonly<Record<string, number>> = {
  recheckDomains: 15 * 60_000,
  renewCertificates: 60 * 60_000,
  backupDatabase: 6 * 60 * 60_000,
  drainNotifications: 60_000,
};
/** Certificates with fewer days left than this are flagged. Matches the ops-worker README alert. */
export const CERT_WARN_DAYS = 14;

export interface PromSample {
  name: string;
  labels: Record<string, string>;
  value: number;
}

function unescapeLabel(v: string): string {
  return v.replace(/\\(["\\n])/g, (_, c: string) => (c === 'n' ? '\n' : c));
}

/** Parses Prometheus text format 0.0.4 samples. Comments and malformed lines are skipped. */
export function parsePrometheus(text: string): PromSample[] {
  const out: PromSample[] = [];
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('#')) continue;
    const m = /^([a-zA-Z_:][a-zA-Z0-9_:]*)(\{(.*)\})?\s+(\S+)(?:\s+-?\d+)?$/.exec(line);
    if (!m) continue;
    const labels: Record<string, string> = {};
    if (m[3]) {
      const re = /([a-zA-Z_][a-zA-Z0-9_]*)="((?:[^"\\]|\\.)*)"\s*,?\s*/g;
      let lm: RegExpExecArray | null;
      while ((lm = re.exec(m[3])) !== null) labels[lm[1]!] = unescapeLabel(lm[2]!);
    }
    const rawValue = m[4]!;
    const value = rawValue === '+Inf' ? Infinity : rawValue === '-Inf' ? -Infinity : Number(rawValue);
    if (Number.isNaN(value) && rawValue !== 'NaN') continue;
    out.push({ name: m[1]!, labels, value });
  }
  return out;
}

function sample(samples: PromSample[], name: string, labels: Record<string, string> = {}): number | null {
  const s = samples.find((x) => x.name === name && Object.entries(labels).every(([k, v]) => x.labels[k] === v));
  return s && Number.isFinite(s.value) ? s.value : null;
}

export interface OpsJobStatus {
  name: string;
  intervalMs: number;
  running: boolean;
  lastOutcome: string | null;
  lastError: string | null;
  lastSuccessAt: number | null;
  /** True when the last success is older than 2x the interval, or there has been none. */
  stale: boolean;
}

export interface OpsStatus {
  configured: boolean;
  reachable: boolean;
  checkedAt: number;
  health: { httpStatus: number; status: string } | null;
  metricsAvailable: boolean;
  jobs: OpsJobStatus[];
  certMinDaysRemaining: number | null;
  certWarn: boolean;
  backup: { lastSuccessAt: number | null; intervalMs: number; stale: boolean };
  deadLetters: number | null;
  errors: string[];
}

export interface OpsStatusSourceOptions {
  /** Base URL of the ops-worker, e.g. http://127.0.0.1:3024. Unset = not configured. */
  baseUrl?: string;
  metricsToken?: string;
  fetch?: FetchLike;
  now?: () => number;
  timeoutMs?: number;
}

export interface OpsStatusSource {
  read(): Promise<OpsStatus>;
}

/** Validates YOURWEI_OPS_URL: http(s), no credentials, no query or fragment. */
export function parseOpsUrl(raw: string | undefined): string | undefined {
  if (raw === undefined || raw.trim() === '') return undefined;
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new Error('YOURWEI_OPS_URL is not a valid URL');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('YOURWEI_OPS_URL must be http(s)');
  if (u.username || u.password || u.search || u.hash) throw new Error('YOURWEI_OPS_URL must not carry credentials, a query or a fragment');
  return u.origin + u.pathname.replace(/\/+$/, '');
}

interface HealthJob {
  name?: unknown;
  intervalMs?: unknown;
  running?: unknown;
  lastOutcome?: unknown;
  lastError?: unknown;
  lastSuccessAt?: unknown;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

/** Builds the summary from whatever was fetched. Pure; exported for tests. */
export function summarizeOps(input: {
  now: number;
  health: { httpStatus: number; body: unknown } | null;
  metricsText: string | null;
  errors: string[];
  configured?: boolean;
}): OpsStatus {
  const samples = input.metricsText === null ? [] : parsePrometheus(input.metricsText);
  const body = (input.health?.body ?? null) as { status?: unknown; jobs?: unknown } | null;
  const healthJobs: HealthJob[] = Array.isArray(body?.jobs) ? (body!.jobs as HealthJob[]) : [];

  const names = new Set<string>(Object.keys(DEFAULT_JOB_INTERVALS_MS));
  for (const j of healthJobs) if (typeof j.name === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(j.name)) names.add(j.name);
  for (const s of samples) {
    if (s.name === 'ops_job_last_success_timestamp_seconds' && s.labels.job && /^[A-Za-z0-9_-]{1,64}$/.test(s.labels.job)) names.add(s.labels.job);
  }

  const jobs: OpsJobStatus[] = [];
  for (const name of names) {
    const h = healthJobs.find((j) => j.name === name);
    if (!h && input.health && !samples.some((s) => s.labels.job === name)) continue; // job disabled on this worker
    const intervalMs = num(h?.intervalMs) ?? DEFAULT_JOB_INTERVALS_MS[name] ?? 0;
    const fromMetric = sample(samples, 'ops_job_last_success_timestamp_seconds', { job: name });
    const lastSuccessAt = num(h?.lastSuccessAt) ?? (fromMetric === null || fromMetric <= 0 ? null : fromMetric * 1000);
    const err = str(h?.lastError);
    jobs.push({
      name,
      intervalMs,
      running: h?.running === true,
      lastOutcome: str(h?.lastOutcome),
      lastError: err === null ? null : maskEmailsIn(err, 300),
      lastSuccessAt,
      stale: lastSuccessAt === null || intervalMs <= 0 || input.now - lastSuccessAt > 2 * intervalMs,
    });
  }

  const backupJob = jobs.find((j) => j.name === 'backupDatabase');
  const backupIntervalMs = backupJob?.intervalMs ?? DEFAULT_JOB_INTERVALS_MS.backupDatabase!;
  const backupMetric = sample(samples, 'ops_backup_last_success_timestamp_seconds');
  const backupAt = backupMetric !== null && backupMetric > 0 ? backupMetric * 1000 : (backupJob?.lastSuccessAt ?? null);
  const cert = sample(samples, 'ops_cert_min_days_remaining');
  const dead = sample(samples, 'ops_notification_outbox', { status: 'dead' });

  return {
    configured: input.configured ?? true,
    reachable: input.health !== null || input.metricsText !== null,
    checkedAt: input.now,
    health: input.health ? { httpStatus: input.health.httpStatus, status: str(body?.status) ?? 'unknown' } : null,
    metricsAvailable: input.metricsText !== null,
    jobs: jobs.sort((a, b) => a.name.localeCompare(b.name)),
    certMinDaysRemaining: cert,
    certWarn: cert !== null && cert < CERT_WARN_DAYS,
    backup: { lastSuccessAt: backupAt, intervalMs: backupIntervalMs, stale: backupAt === null || input.now - backupAt > 2 * backupIntervalMs },
    deadLetters: dead,
    errors: input.errors,
  };
}

function describe(e: unknown): string {
  if (e instanceof Error) return e.name === 'TimeoutError' || e.name === 'AbortError' ? 'timed out' : e.message.slice(0, 200);
  return 'request failed';
}

export function createOpsStatusSource(opts: OpsStatusSourceOptions): OpsStatusSource {
  const base = opts.baseUrl;
  const fetchImpl: FetchLike = opts.fetch ?? ((input, init) => fetch(input, init));
  const now = opts.now ?? Date.now;
  const timeoutMs = opts.timeoutMs ?? 5000;

  return {
    async read() {
      if (!base) {
        return { ...summarizeOps({ now: now(), health: null, metricsText: null, errors: ['YOURWEI_OPS_URL is not set'] }), configured: false, reachable: false, jobs: [] };
      }
      const errors: string[] = [];
      const healthP = fetchImpl(`${base}/__healthz`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) })
        .then(async (res) => {
          let body: unknown = null;
          try {
            body = await res.json();
          } catch {
            errors.push(`healthz: HTTP ${res.status} with a non-JSON body`);
          }
          if (res.status !== 200) errors.push(`healthz: HTTP ${res.status}`);
          return { httpStatus: res.status, body };
        })
        .catch((e: unknown) => {
          errors.push(`healthz unreachable: ${describe(e)}`);
          return null;
        });
      const metricsP: Promise<string | null> = opts.metricsToken
        ? fetchImpl(`${base}/__metrics`, {
            headers: { authorization: `Bearer ${opts.metricsToken}`, accept: 'text/plain' },
            signal: AbortSignal.timeout(timeoutMs),
          })
            .then(async (res) => {
              if (res.status !== 200) {
                errors.push(`metrics: HTTP ${res.status}`);
                return null;
              }
              const text = await res.text();
              return text.length > 2_000_000 ? text.slice(0, 2_000_000) : text;
            })
            .catch((e: unknown) => {
              errors.push(`metrics unreachable: ${describe(e)}`);
              return null;
            })
        : Promise.resolve(null);
      if (!opts.metricsToken) errors.push('OPS_METRICS_TOKEN is not set; certificate, backup and dead-letter metrics are unavailable');
      const [health, metricsText] = await Promise.all([healthP, metricsP]);
      return summarizeOps({ now: now(), health, metricsText, errors });
    },
  };
}
