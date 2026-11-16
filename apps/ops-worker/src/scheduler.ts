import type { Counter, Gauge, Histogram, Logger, Metrics } from '@yourwei/observability';

/**
 * Interval scheduler for the ops jobs.
 *
 * - Each job ticks on setInterval(intervalMs); every tick waits a random
 *   0..jitterMs before running, so several workers (or several jobs with the
 *   same period) do not hit DNS/ACME/SQLite in lockstep.
 * - No overlap: a tick that finds the job still running is skipped and counted
 *   (ops_job_skipped_total).
 * - Every run is logged with duration and outcome, and recorded in
 *   ops_job_runs_total / ops_job_duration_seconds / ops_job_last_success_timestamp_seconds.
 * - stop() clears timers, aborts the in-flight runs' AbortSignal and waits for
 *   them (up to a grace period) so a backup or a DB write is not cut in half.
 */

export interface JobContext {
  signal: AbortSignal;
  logger: Logger;
}

/** A job returns a summary that is logged with the run (counts, sizes, ...). */
export type JobSummary = Record<string, unknown> | void;

export interface Job {
  name: string;
  intervalMs: number;
  /** Max random delay added to each tick. Default min(10% of interval, 60s). */
  jitterMs?: number;
  /** Also run once shortly after start(). Default true. */
  runOnStart?: boolean;
  run(ctx: JobContext): Promise<JobSummary>;
}

export type RunOutcome = 'ok' | 'error' | 'skipped';

export interface JobState {
  name: string;
  intervalMs: number;
  running: boolean;
  runs: number;
  lastRunAt?: number;
  lastDurationMs?: number;
  lastOutcome?: Exclude<RunOutcome, 'skipped'>;
  lastError?: string;
  lastSuccessAt?: number;
}

export interface SchedulerOptions {
  logger: Logger;
  metrics: Metrics;
  /** [0,1) source for jitter. Default Math.random. */
  random?: () => number;
  now?: () => number;
}

interface Entry {
  job: Job;
  state: JobState;
  interval?: ReturnType<typeof setInterval>;
  pending: Set<ReturnType<typeof setTimeout>>;
  inflight?: Promise<RunOutcome>;
}

export class Scheduler {
  private readonly entries = new Map<string, Entry>();
  private readonly abort = new AbortController();
  private started = false;
  private stopping = false;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly runs: Counter;
  private readonly skipped: Counter;
  private readonly duration: Histogram;
  private readonly lastSuccess: Gauge;
  private readonly runningGauge: Gauge;

  constructor(private readonly opts: SchedulerOptions) {
    this.now = opts.now ?? Date.now;
    this.random = opts.random ?? Math.random;
    const m = opts.metrics;
    this.runs = m.counter('ops_job_runs_total', 'Ops job runs by outcome.', ['job', 'outcome']);
    this.skipped = m.counter('ops_job_skipped_total', 'Ticks skipped because the previous run was still going.', ['job']);
    this.duration = m.histogram('ops_job_duration_seconds', 'Ops job run duration.', ['job'], [0.1, 0.5, 1, 5, 15, 60, 300, 900, 3600]);
    this.lastSuccess = m.gauge('ops_job_last_success_timestamp_seconds', 'Unix time of the last successful run.', ['job']);
    this.runningGauge = m.gauge('ops_job_running', '1 while the job is running.', ['job']);
  }

  add(job: Job): this {
    if (this.started) throw new Error('Add jobs before start()');
    if (this.entries.has(job.name)) throw new Error(`Duplicate job ${job.name}`);
    if (!(job.intervalMs > 0)) throw new Error(`Job ${job.name} needs a positive interval`);
    this.entries.set(job.name, { job, state: { name: job.name, intervalMs: job.intervalMs, running: false, runs: 0 }, pending: new Set() });
    return this;
  }

  get isStopping(): boolean { return this.stopping; }

  status(): JobState[] {
    return [...this.entries.values()].map((e) => ({ ...e.state }));
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    for (const e of this.entries.values()) {
      if (e.job.runOnStart !== false) this.tick(e);
      e.interval = setInterval(() => this.tick(e), e.job.intervalMs);
    }
    this.opts.logger.info('scheduler started', { jobs: [...this.entries.keys()] });
  }

  private jitterFor(job: Job): number {
    const max = job.jitterMs ?? Math.min(job.intervalMs * 0.1, 60_000);
    return Math.max(0, Math.floor(this.random() * max));
  }

  private tick(e: Entry): void {
    if (this.stopping) return;
    const t = setTimeout(() => {
      e.pending.delete(t);
      void this.runNow(e.job.name);
    }, this.jitterFor(e.job));
    e.pending.add(t);
  }

  /** Runs a job immediately unless it is already running (then 'skipped'). */
  async runNow(name: string): Promise<RunOutcome> {
    const e = this.entries.get(name);
    if (!e) throw new Error(`Unknown job ${name}`);
    if (this.stopping) return 'skipped';
    if (e.state.running) {
      this.skipped.inc({ job: name });
      this.opts.logger.warn('job still running; tick skipped', { job: name });
      return 'skipped';
    }
    e.state.running = true;
    this.runningGauge.set({ job: name }, 1);
    const p = this.execute(e);
    e.inflight = p;
    try {
      return await p;
    } finally {
      e.inflight = undefined;
    }
  }

  private async execute(e: Entry): Promise<RunOutcome> {
    const name = e.job.name;
    const log = this.opts.logger.child({ job: name, run: e.state.runs + 1 });
    const startedAt = this.now();
    const t0 = performance.now();
    let outcome: Exclude<RunOutcome, 'skipped'> = 'ok';
    let summary: JobSummary = undefined;
    let error: unknown;
    try {
      summary = await e.job.run({ signal: this.abort.signal, logger: log });
    } catch (err) {
      outcome = 'error';
      error = err;
    }
    const ms = performance.now() - t0;
    const st = e.state;
    st.running = false;
    st.runs++;
    st.lastRunAt = startedAt;
    st.lastDurationMs = Math.round(ms);
    st.lastOutcome = outcome;
    this.runningGauge.set({ job: name }, 0);
    this.runs.inc({ job: name, outcome });
    this.duration.observe({ job: name }, ms / 1000);
    if (outcome === 'ok') {
      st.lastSuccessAt = this.now();
      delete st.lastError;
      this.lastSuccess.set({ job: name }, Math.floor(st.lastSuccessAt / 1000));
      log.info('job finished', { outcome, durationMs: st.lastDurationMs, ...(summary ?? {}) });
    } else {
      st.lastError = error instanceof Error ? error.message : String(error);
      log.error('job failed', { outcome, durationMs: st.lastDurationMs, error });
    }
    return outcome;
  }

  /** Stops ticking, aborts in-flight runs' signal and waits up to graceMs for them. */
  async stop(graceMs = 30_000): Promise<{ timedOut: string[] }> {
    if (this.stopping) return { timedOut: [] };
    this.stopping = true;
    for (const e of this.entries.values()) {
      if (e.interval) clearInterval(e.interval);
      for (const t of e.pending) clearTimeout(t);
      e.pending.clear();
    }
    this.abort.abort(new Error('scheduler stopping'));
    const inflight = [...this.entries.values()].filter((e) => e.inflight);
    this.opts.logger.info('scheduler stopping', { waitingFor: inflight.map((e) => e.job.name), graceMs });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<'timeout'>((r) => { timer = setTimeout(() => r('timeout'), graceMs); });
    const done = await Promise.race([Promise.allSettled(inflight.map((e) => e.inflight)).then(() => 'done' as const), timeout]);
    if (timer) clearTimeout(timer);
    const timedOut = done === 'timeout' ? inflight.filter((e) => e.state.running).map((e) => e.job.name) : [];
    this.opts.logger.info('scheduler stopped', { timedOut });
    return { timedOut };
  }
}

/** SIGINT/SIGTERM -> onSignal() once. Returns an uninstaller. */
export function installSignalHandlers(onSignal: (signal: string) => Promise<void> | void, logger: Logger): () => void {
  let fired = false;
  const handler = (sig: NodeJS.Signals) => {
    if (fired) {
      logger.warn('second signal; exiting now', { signal: sig });
      process.exit(1);
    }
    fired = true;
    logger.info('signal received; shutting down', { signal: sig });
    void Promise.resolve(onSignal(sig)).catch((e) => logger.error('shutdown failed', { error: e }));
  };
  process.on('SIGINT', handler);
  process.on('SIGTERM', handler);
  return () => {
    process.off('SIGINT', handler);
    process.off('SIGTERM', handler);
  };
}
