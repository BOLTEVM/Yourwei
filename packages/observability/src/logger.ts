/**
 * Structured JSON-lines logger.
 *
 * One line per event: {"ts","level","logger","msg","fields"}. Field values are
 * redacted at any depth when their KEY looks sensitive (see REDACT_KEY_RE), so a
 * caller that logs a whole request or config object cannot leak a secret.
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export type LogFields = Record<string, unknown>;

export interface Logger {
  readonly name: string;
  readonly level: LogLevel;
  debug(msg: string, fields?: LogFields): void;
  info(msg: string, fields?: LogFields): void;
  warn(msg: string, fields?: LogFields): void;
  error(msg: string, fields?: LogFields): void;
  /** A logger that adds `fields` to every line (call-site fields win on key clashes). */
  child(fields: LogFields): Logger;
  isLevelEnabled(level: LogLevel): boolean;
}

export interface LoggerOptions {
  /** Minimum level. Default: env LOG_LEVEL, else 'info'. */
  level?: LogLevel;
  /** Where lines go. Default: stdout. Receives the line without a trailing newline. */
  sink?: (line: string) => void;
  /** Clock for `ts`. Default Date.now. */
  now?: () => number;
  /** Fields bound to every line. */
  fields?: LogFields;
  /** Environment to read LOG_LEVEL from. Default process.env. */
  env?: Record<string, string | undefined>;
}

export const LOG_LEVELS: readonly LogLevel[] = ['debug', 'info', 'warn', 'error'];
const RANK: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

/** Keys whose values are never written. Matched case-insensitively anywhere in the key. */
export const REDACT_KEY_RE = /secret|token|password|authorization|cookie|signature|private/i;
export const REDACTED = '[REDACTED]';
const MAX_DEPTH = 12;

export function parseLogLevel(raw: string | undefined, fallback: LogLevel = 'info'): LogLevel {
  const v = raw?.trim().toLowerCase();
  return (LOG_LEVELS as readonly string[]).includes(v ?? '') ? (v as LogLevel) : fallback;
}

/**
 * Returns a JSON-safe deep copy with sensitive keys replaced by REDACTED.
 * Handles cycles, Errors, bigint, Map/Set, Dates and Headers.
 */
export function redact(value: unknown, depth = 0, seen: WeakSet<object> = new WeakSet()): unknown {
  if (value === null || value === undefined) return value;
  const t = typeof value;
  if (t === 'string' || t === 'number' || t === 'boolean') return value;
  if (t === 'bigint') return (value as bigint).toString();
  if (t === 'function' || t === 'symbol') return `[${t}]`;
  if (depth >= MAX_DEPTH) return '[MaxDepth]';
  const obj = value as object;
  if (seen.has(obj)) return '[Circular]';
  seen.add(obj);
  try {
    if (obj instanceof Date) return Number.isNaN(obj.getTime()) ? 'Invalid Date' : obj.toISOString();
    if (obj instanceof Error) {
      const out: Record<string, unknown> = { name: obj.name, message: obj.message };
      if (obj.stack) out.stack = obj.stack;
      for (const [k, v] of Object.entries(obj)) {
        out[k] = REDACT_KEY_RE.test(k) ? REDACTED : redact(v, depth + 1, seen);
      }
      if ('cause' in obj && obj.cause !== undefined) out.cause = redact(obj.cause, depth + 1, seen);
      return out;
    }
    if (Array.isArray(obj)) return obj.map((v) => redact(v, depth + 1, seen));
    if (typeof Headers !== 'undefined' && obj instanceof Headers) {
      const out: Record<string, unknown> = {};
      obj.forEach((v, k) => { out[k] = REDACT_KEY_RE.test(k) ? REDACTED : v; });
      return out;
    }
    if (obj instanceof Map) {
      const out: Record<string, unknown> = {};
      for (const [k, v] of obj) {
        const key = String(k);
        out[key] = REDACT_KEY_RE.test(key) ? REDACTED : redact(v, depth + 1, seen);
      }
      return out;
    }
    if (obj instanceof Set) return [...obj].map((v) => redact(v, depth + 1, seen));
    if (ArrayBuffer.isView(obj) || obj instanceof ArrayBuffer) return `[binary ${(obj as ArrayBuffer).byteLength} bytes]`;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      out[k] = REDACT_KEY_RE.test(k) ? REDACTED : redact(v, depth + 1, seen);
    }
    return out;
  } finally {
    // Siblings may legitimately share a reference; only ancestors count as cycles.
    seen.delete(obj);
  }
}

const defaultSink = (line: string) => {
  process.stdout.write(`${line}\n`);
};

class JsonLogger implements Logger {
  constructor(
    readonly name: string,
    readonly level: LogLevel,
    private readonly sink: (line: string) => void,
    private readonly now: () => number,
    private readonly bound: LogFields,
  ) {}

  isLevelEnabled(level: LogLevel): boolean {
    return RANK[level] >= RANK[this.level];
  }

  private write(level: LogLevel, msg: string, fields?: LogFields): void {
    if (!this.isLevelEnabled(level)) return;
    const merged = fields ? { ...this.bound, ...fields } : this.bound;
    let line: string;
    try {
      line = JSON.stringify({
        ts: new Date(this.now()).toISOString(),
        level,
        logger: this.name,
        msg: String(msg),
        fields: redact(merged),
      });
    } catch (e) {
      line = JSON.stringify({
        ts: new Date(this.now()).toISOString(), level, logger: this.name, msg: String(msg),
        fields: { logSerializationError: e instanceof Error ? e.message : String(e) },
      });
    }
    try {
      this.sink(line);
    } catch {
      // A broken sink must never take the process down.
    }
  }

  debug(msg: string, fields?: LogFields) { this.write('debug', msg, fields); }
  info(msg: string, fields?: LogFields) { this.write('info', msg, fields); }
  warn(msg: string, fields?: LogFields) { this.write('warn', msg, fields); }
  error(msg: string, fields?: LogFields) { this.write('error', msg, fields); }

  child(fields: LogFields): Logger {
    return new JsonLogger(this.name, this.level, this.sink, this.now, { ...this.bound, ...fields });
  }
}

export function createLogger(name: string, opts: LoggerOptions = {}): Logger {
  const env = opts.env ?? process.env;
  const level = opts.level ?? parseLogLevel(env.LOG_LEVEL);
  return new JsonLogger(name, level, opts.sink ?? defaultSink, opts.now ?? Date.now, { ...(opts.fields ?? {}) });
}

/** A logger that discards everything (tests, libraries with no logger injected). */
export function createNullLogger(name = 'null'): Logger {
  return createLogger(name, { level: 'error', sink: () => {} });
}
