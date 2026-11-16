/**
 * In-process metrics with Prometheus text exposition (format 0.0.4).
 *
 * Every metric declares its label names up front. Each metric holds at most
 * `maxSeriesPerMetric` label combinations; observations for a new combination
 * beyond the cap are dropped and counted in
 * `yourwei_metrics_dropped_series_total{metric="..."}`, so a bug that puts an
 * unbounded value (a raw path, a user id) into a label cannot exhaust memory.
 */

export type Labels = Record<string, string | number>;

export interface Counter {
  inc(labels?: Labels, value?: number): void;
  get(labels?: Labels): number;
}
export interface Gauge {
  set(labels: Labels | undefined, value: number): void;
  inc(labels?: Labels, value?: number): void;
  dec(labels?: Labels, value?: number): void;
  get(labels?: Labels): number;
}
export interface Histogram {
  observe(labels: Labels | undefined, value: number): void;
  /** Starts a timer; calling the result observes the elapsed seconds and returns them. */
  startTimer(labels?: Labels): (extra?: Labels) => number;
  snapshot(labels?: Labels): { count: number; sum: number; buckets: number[] } | undefined;
}

export interface Metrics {
  counter(name: string, help: string, labelNames?: readonly string[]): Counter;
  gauge(name: string, help: string, labelNames?: readonly string[]): Gauge;
  histogram(name: string, help: string, labelNames?: readonly string[], buckets?: readonly number[]): Histogram;
  toPrometheus(): string;
  /** Total series dropped by the cardinality cap, across all metrics. */
  droppedSeries(): number;
}

export interface MetricsOptions {
  /** Max distinct label combinations per metric. Default 1000. */
  maxSeriesPerMetric?: number;
  /** Clock for histogram timers, in ms. Default performance.now. */
  now?: () => number;
}

export const DEFAULT_BUCKETS: readonly number[] = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];
export const DROPPED_SERIES_METRIC = 'yourwei_metrics_dropped_series_total';

const NAME_RE = /^[a-zA-Z_:][a-zA-Z0-9_:]*$/;
const LABEL_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

/** Label value escaping per the exposition format: backslash, double-quote, newline. */
export function escapeLabelValue(v: string): string {
  return v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}
/** HELP escaping: backslash and newline. */
export function escapeHelp(v: string): string {
  return v.replace(/\\/g, '\\\\').replace(/\n/g, '\\n');
}

export function formatValue(v: number): string {
  if (Number.isNaN(v)) return 'NaN';
  if (v === Infinity) return '+Inf';
  if (v === -Infinity) return '-Inf';
  return String(v);
}

type Kind = 'counter' | 'gauge' | 'histogram';

interface Series<V> {
  labels: string[]; // values in labelNames order
  value: V;
}
interface HistValue { buckets: number[]; sum: number; count: number }

abstract class BaseMetric<V> {
  readonly series = new Map<string, Series<V>>();
  constructor(
    readonly kind: Kind,
    readonly name: string,
    readonly help: string,
    readonly labelNames: readonly string[],
    private readonly registry: Registry,
  ) {}

  protected abstract initial(): V;

  /** Returns the series for `labels`, creating it, or undefined when the cap drops it. */
  protected seriesFor(labels: Labels | undefined, create: boolean): Series<V> | undefined {
    const values = this.labelValues(labels);
    const key = values.join('\u0000');
    let s = this.series.get(key);
    if (!s && create) {
      if (this.series.size >= this.registry.maxSeries) {
        this.registry.recordDrop(this.name);
        return undefined;
      }
      s = { labels: values, value: this.initial() };
      this.series.set(key, s);
    }
    return s;
  }

  private labelValues(labels: Labels | undefined): string[] {
    if (labels) {
      for (const k of Object.keys(labels)) {
        if (!this.labelNames.includes(k)) throw new Error(`Metric ${this.name} has no label '${k}'`);
      }
    }
    return this.labelNames.map((n) => {
      const v = labels?.[n];
      return v === undefined ? '' : String(v);
    });
  }

  protected labelString(values: readonly string[], extra?: [string, string]): string {
    const parts = this.labelNames.map((n, i) => `${n}="${escapeLabelValue(values[i] ?? '')}"`);
    if (extra) parts.push(`${extra[0]}="${escapeLabelValue(extra[1])}"`);
    return parts.length ? `{${parts.join(',')}}` : '';
  }

  abstract render(): string[];

  header(): string[] {
    return [`# HELP ${this.name} ${escapeHelp(this.help)}`, `# TYPE ${this.name} ${this.kind}`];
  }
}

class CounterImpl extends BaseMetric<number> implements Counter {
  protected initial() { return 0; }
  inc(labels?: Labels, value = 1): void {
    if (!Number.isFinite(value) || value < 0) throw new Error(`Counter ${this.name} can only increase by a finite amount`);
    const s = this.seriesFor(labels, true);
    if (s) s.value += value;
  }
  get(labels?: Labels): number { return this.seriesFor(labels, false)?.value ?? 0; }
  render(): string[] {
    return [...this.series.values()].map((s) => `${this.name}${this.labelString(s.labels)} ${formatValue(s.value)}`);
  }
}

class GaugeImpl extends BaseMetric<number> implements Gauge {
  protected initial() { return 0; }
  set(labels: Labels | undefined, value: number): void {
    const s = this.seriesFor(labels, true);
    if (s) s.value = value;
  }
  inc(labels?: Labels, value = 1): void {
    const s = this.seriesFor(labels, true);
    if (s) s.value += value;
  }
  dec(labels?: Labels, value = 1): void { this.inc(labels, -value); }
  get(labels?: Labels): number { return this.seriesFor(labels, false)?.value ?? 0; }
  render(): string[] {
    return [...this.series.values()].map((s) => `${this.name}${this.labelString(s.labels)} ${formatValue(s.value)}`);
  }
}

class HistogramImpl extends BaseMetric<HistValue> implements Histogram {
  constructor(kind: Kind, name: string, help: string, labelNames: readonly string[], registry: Registry,
    readonly bounds: readonly number[]) {
    super(kind, name, help, labelNames, registry);
  }
  protected initial(): HistValue { return { buckets: this.bounds.map(() => 0), sum: 0, count: 0 }; }
  observe(labels: Labels | undefined, value: number): void {
    if (Number.isNaN(value)) return;
    const s = this.seriesFor(labels, true);
    if (!s) return;
    for (let i = 0; i < this.bounds.length; i++) if (value <= this.bounds[i]!) s.value.buckets[i]!++;
    s.value.sum += value;
    s.value.count++;
  }
  startTimer(labels?: Labels): (extra?: Labels) => number {
    const start = this.clock();
    return (extra?: Labels) => {
      const secs = (this.clock() - start) / 1000;
      this.observe({ ...(labels ?? {}), ...(extra ?? {}) }, secs);
      return secs;
    };
  }
  clock: () => number = () => performance.now();
  snapshot(labels?: Labels) {
    const s = this.seriesFor(labels, false);
    return s ? { count: s.value.count, sum: s.value.sum, buckets: [...s.value.buckets] } : undefined;
  }
  render(): string[] {
    const out: string[] = [];
    for (const s of this.series.values()) {
      this.bounds.forEach((b, i) => {
        out.push(`${this.name}_bucket${this.labelString(s.labels, ['le', formatValue(b)])} ${formatValue(s.value.buckets[i]!)}`);
      });
      out.push(`${this.name}_bucket${this.labelString(s.labels, ['le', '+Inf'])} ${formatValue(s.value.count)}`);
      out.push(`${this.name}_sum${this.labelString(s.labels)} ${formatValue(s.value.sum)}`);
      out.push(`${this.name}_count${this.labelString(s.labels)} ${formatValue(s.value.count)}`);
    }
    return out;
  }
}

class Registry implements Metrics {
  readonly maxSeries: number;
  private readonly metrics = new Map<string, BaseMetric<unknown>>();
  private readonly drops = new Map<string, number>();
  private readonly now: () => number;

  constructor(opts: MetricsOptions) {
    this.maxSeries = Math.max(1, Math.floor(opts.maxSeriesPerMetric ?? 1000));
    this.now = opts.now ?? (() => performance.now());
  }

  recordDrop(metric: string): void {
    this.drops.set(metric, (this.drops.get(metric) ?? 0) + 1);
  }

  droppedSeries(): number {
    let n = 0;
    for (const v of this.drops.values()) n += v;
    return n;
  }

  private register<M extends BaseMetric<unknown>>(kind: Kind, name: string, labelNames: readonly string[], make: () => M): M {
    if (!NAME_RE.test(name)) throw new Error(`Invalid metric name '${name}'`);
    if (name === DROPPED_SERIES_METRIC) throw new Error(`${name} is reserved`);
    for (const l of labelNames) {
      if (!LABEL_RE.test(l) || l.startsWith('__')) throw new Error(`Invalid label name '${l}' on ${name}`);
      if (kind === 'histogram' && l === 'le') throw new Error(`Histogram ${name} cannot use label 'le'`);
    }
    if (new Set(labelNames).size !== labelNames.length) throw new Error(`Duplicate label names on ${name}`);
    const existing = this.metrics.get(name);
    if (existing) {
      if (existing.kind !== kind || existing.labelNames.join(',') !== labelNames.join(',')) {
        throw new Error(`Metric ${name} already registered with a different type or labels`);
      }
      return existing as M;
    }
    const m = make();
    this.metrics.set(name, m as BaseMetric<unknown>);
    return m;
  }

  counter(name: string, help: string, labelNames: readonly string[] = []): Counter {
    return this.register('counter', name, labelNames, () => new CounterImpl('counter', name, help, labelNames, this));
  }

  gauge(name: string, help: string, labelNames: readonly string[] = []): Gauge {
    return this.register('gauge', name, labelNames, () => new GaugeImpl('gauge', name, help, labelNames, this));
  }

  histogram(name: string, help: string, labelNames: readonly string[] = [], buckets: readonly number[] = DEFAULT_BUCKETS): Histogram {
    const bounds = [...buckets].filter((b) => Number.isFinite(b)).sort((a, b) => a - b);
    if (bounds.length === 0) throw new Error(`Histogram ${name} needs at least one finite bucket`);
    if (new Set(bounds).size !== bounds.length) throw new Error(`Histogram ${name} has duplicate buckets`);
    return this.register('histogram', name, labelNames, () => {
      const h = new HistogramImpl('histogram', name, help, labelNames, this, bounds);
      h.clock = this.now;
      return h;
    });
  }

  toPrometheus(): string {
    const lines: string[] = [];
    for (const m of this.metrics.values()) {
      lines.push(...m.header(), ...m.render());
    }
    lines.push(`# HELP ${DROPPED_SERIES_METRIC} Observations dropped because a metric hit its label-cardinality cap.`);
    lines.push(`# TYPE ${DROPPED_SERIES_METRIC} counter`);
    for (const [metric, n] of this.drops) {
      lines.push(`${DROPPED_SERIES_METRIC}{metric="${escapeLabelValue(metric)}"} ${n}`);
    }
    return `${lines.join('\n')}\n`;
  }
}

export function createMetrics(opts: MetricsOptions = {}): Metrics {
  return new Registry(opts);
}

export const PROMETHEUS_CONTENT_TYPE = 'text/plain; version=0.0.4; charset=utf-8';
