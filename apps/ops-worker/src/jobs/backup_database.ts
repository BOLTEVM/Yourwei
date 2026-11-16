import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Metrics } from '@yourwei/observability';
import type { Job } from '../scheduler.js';

export interface BackupFile {
  path: string;
  name: string;
  bytes: number;
  createdAt: number;
}

export interface BackupOptions {
  /** The live SQLite file (YOURWEI_DB_PATH). */
  dbPath: string;
  /** Where backups go (YOURWEI_BACKUP_DIR). */
  backupDir: string;
  /** How many backups to keep. Default 28 (7 days at 6h). */
  keep?: number;
  /** Optional off-box copy (S3, rsync, ...). A failure fails the run but keeps the local backup. */
  upload?: (file: BackupFile) => Promise<void>;
  now?: () => number;
  busyTimeoutMs?: number;
}

const PREFIX = 'yourwei-';
const SUFFIX = '.db';
/** yourwei-20261109T120000123Z.db : lexicographic order == time order. */
const NAME_RE = /^yourwei-\d{8}T\d{9}Z\.db$/;

export function backupName(t: number): string {
  const iso = new Date(t).toISOString(); // 2026-11-09T12:00:00.123Z
  return `${PREFIX}${iso.replace(/[-:.]/g, '').replace('Z', '')}Z${SUFFIX}`;
}

/** Opens a file read-only and runs PRAGMA integrity_check. Throws unless it reports ok. */
export function verifySqliteFile(path: string): { tables: number } {
  const db = new Database(path, { readonly: true, strict: true });
  try {
    const rows = db.query('PRAGMA integrity_check').all() as Array<{ integrity_check: string }>;
    const msgs = rows.map((r) => r.integrity_check);
    if (msgs.length !== 1 || msgs[0] !== 'ok') throw new Error(`integrity_check failed: ${msgs.slice(0, 5).join('; ')}`);
    const t = db.query("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table'").get() as { n: number };
    return { tables: t.n };
  } finally {
    db.close();
  }
}

export function listBackups(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((n) => NAME_RE.test(n)).sort();
}

/** Deletes the oldest backups beyond `keep`. Only touches files named like ours. */
export function pruneBackups(dir: string, keep: number): string[] {
  const names = listBackups(dir);
  const remove = names.slice(0, Math.max(0, names.length - Math.max(1, keep)));
  for (const n of remove) rmSync(join(dir, n), { force: true });
  return remove;
}

/**
 * One backup: VACUUM INTO a new timestamped file (a consistent snapshot even
 * while other processes write, WAL included), verify it opens and passes
 * integrity_check (a failed check deletes the bad file and throws), prune to
 * the newest `keep`, then hand it to `upload` if configured.
 */
export async function backupDatabase(opts: BackupOptions): Promise<BackupFile & { tables: number; pruned: string[] }> {
  const now = (opts.now ?? Date.now)();
  const dir = resolve(opts.backupDir);
  mkdirSync(dir, { recursive: true });
  if (!existsSync(opts.dbPath)) throw new Error(`Database ${opts.dbPath} does not exist`);
  const name = backupName(now);
  const path = join(dir, name);
  if (existsSync(path)) throw new Error(`Backup ${name} already exists`);

  const src = new Database(opts.dbPath, { readwrite: true, create: false, strict: true });
  try {
    src.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.floor(opts.busyTimeoutMs ?? 10_000))}`);
    src.query('VACUUM INTO $p').run({ p: path });
  } finally {
    src.close();
  }

  let tables: number;
  try {
    tables = verifySqliteFile(path).tables;
  } catch (e) {
    rmSync(path, { force: true });
    throw e;
  }
  const bytes = statSync(path).size;
  const pruned = pruneBackups(dir, opts.keep ?? 28);
  const file: BackupFile = { path, name, bytes, createdAt: now };
  if (opts.upload) await opts.upload(file);
  return { ...file, tables, pruned };
}

export function backupDatabaseJob(opts: BackupOptions & { metrics: Metrics; intervalMs?: number }): Job {
  const size = opts.metrics.gauge('ops_backup_last_size_bytes', 'Size of the newest verified backup.');
  const last = opts.metrics.gauge('ops_backup_last_success_timestamp_seconds', 'Unix time of the newest verified backup.');
  const count = opts.metrics.gauge('ops_backups_retained', 'Backups currently kept on disk.');
  return {
    name: 'backupDatabase',
    intervalMs: opts.intervalMs ?? 6 * 60 * 60 * 1000,
    async run() {
      const r = await backupDatabase(opts);
      size.set(undefined, r.bytes);
      last.set(undefined, Math.floor(r.createdAt / 1000));
      count.set(undefined, listBackups(resolve(opts.backupDir)).length);
      return { file: r.name, bytes: r.bytes, tables: r.tables, pruned: r.pruned.length, uploaded: !!opts.upload };
    },
  };
}
