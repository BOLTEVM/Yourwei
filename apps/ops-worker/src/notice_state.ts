import type { Database } from 'bun:sqlite';
import { migrateComponent, openSharedSqlite } from '@yourwei/notifications';

/**
 * Remembers, per domain, the last health category the merchant was told about
 * ('live' or 'broken', or 'none' before either) and how many such notices were sent. The recheck job
 * notifies only when the current category differs from the remembered one, and
 * uses `seq` in the idempotency key, so a crash between enqueueing and recording
 * re-enqueues the SAME key (deduped by the outbox) instead of a second email.
 */

/** 'none' = seen but neither live nor broken yet (pending DNS); never notified. */
export type NoticeCategory = 'live' | 'broken' | 'none';

export interface NoticeRecord {
  domain: string;
  category: NoticeCategory;
  seq: number;
  updatedAt: number;
}

export interface NoticeStateStore {
  get(domain: string): NoticeRecord | undefined;
  /** Records a category. `notified` bumps seq (an email went out); a silent seed does not. */
  set(domain: string, category: NoticeCategory, notified: boolean, now: number): void;
}

const MIGRATIONS = [
  `CREATE TABLE IF NOT EXISTS ops_domain_notices (
     domain     TEXT PRIMARY KEY NOT NULL COLLATE NOCASE,
     category   TEXT NOT NULL CHECK (category IN ('live', 'broken', 'none')),
     seq        INTEGER NOT NULL DEFAULT 0,
     updated_at INTEGER NOT NULL
   ) WITHOUT ROWID;`,
];

export class SqliteNoticeStateStore implements NoticeStateStore {
  readonly db: Database;
  private closed = false;
  constructor(path: string) {
    this.db = openSharedSqlite(path);
    try {
      migrateComponent(this.db, 'ops_domain_notices', MIGRATIONS);
    } catch (e) {
      this.db.close();
      throw e;
    }
  }
  get(domain: string): NoticeRecord | undefined {
    const r = this.db.query('SELECT domain, category, seq, updated_at FROM ops_domain_notices WHERE domain = $d')
      .get({ d: domain.toLowerCase() }) as { domain: string; category: NoticeCategory; seq: number; updated_at: number } | null;
    return r ? { domain: r.domain, category: r.category, seq: r.seq, updatedAt: r.updated_at } : undefined;
  }
  set(domain: string, category: NoticeCategory, notified: boolean, now: number): void {
    this.db.query(
      `INSERT INTO ops_domain_notices (domain, category, seq, updated_at) VALUES ($d, $c, $inc, $now)
       ON CONFLICT (domain) DO UPDATE SET category = excluded.category, seq = seq + $inc, updated_at = excluded.updated_at`,
    ).run({ d: domain.toLowerCase(), c: category, inc: notified ? 1 : 0, now });
  }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }
}
