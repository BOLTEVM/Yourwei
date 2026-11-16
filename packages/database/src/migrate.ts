import type { YourweiDatabaseClient, SqliteClientInstance, PostgresClientInstance } from './client.js';
import { isBunRuntime } from './client.js';
import { ensureTablesCreated } from './init.js';
import path from 'node:path';
import fs from 'node:fs';

export interface MigrationOptions {
  migrationsFolder?: string;
}

/**
 * Executes pending migrations for the connected database client or db instance.
 * Supports both:
 * - runMigrations(client, options?)
 * - runMigrations(db, 'sqlite' | 'postgres', options?)
 */
export async function runMigrations(
  clientOrDb: YourweiDatabaseClient | SqliteClientInstance | PostgresClientInstance | any,
  dialectOrOptions?: string | MigrationOptions,
  maybeOptions?: MigrationOptions
): Promise<{ ok: boolean; dialect: string }> {
  let client: YourweiDatabaseClient;

  if (clientOrDb && typeof clientOrDb === 'object' && 'dialect' in clientOrDb && 'rawClient' in clientOrDb) {
    client = clientOrDb as YourweiDatabaseClient;
  } else {
    // Reconstruct client wrapper from db instance
    const dialect = (typeof dialectOrOptions === 'string' ? dialectOrOptions : 'sqlite') as 'sqlite' | 'postgres';
    const rawClient = (clientOrDb as any)?.session?.client || (clientOrDb as any)?.$client;
    client = {
      dialect,
      db: clientOrDb,
      schema: {} as any,
      rawClient,
      async healthCheck() {
        return { ok: true, dialect, latencyMs: 0 };
      },
      async close() {
        if (rawClient?.close) rawClient.close();
        if (rawClient?.end) await rawClient.end();
      },
    };
  }

  const options = (typeof dialectOrOptions === 'object' ? dialectOrOptions : maybeOptions) as MigrationOptions | undefined;
  const folder = options?.migrationsFolder || path.resolve(process.cwd(), `drizzle/migrations/${client.dialect}`);

  // If local migration folder with journal exists, use drizzle migrator; otherwise use ensureTablesCreated DDL fallback
  if (fs.existsSync(folder) && fs.existsSync(path.join(folder, 'meta', '_journal.json'))) {
    if (client.dialect === 'sqlite') {
      // Use the migrator that matches the driver backing this client.
      const driver = client.sqliteDriver ?? (isBunRuntime() ? 'bun:sqlite' : 'better-sqlite3');
      if (driver === 'bun:sqlite') {
        const { migrate: migrateBunSqlite } = await import('drizzle-orm/bun-sqlite/migrator');
        migrateBunSqlite(client.db as never, { migrationsFolder: folder });
      } else {
        const { migrate: migrateSqlite } = await import('drizzle-orm/better-sqlite3/migrator');
        migrateSqlite(client.db as never, { migrationsFolder: folder });
      }
      return { ok: true, dialect: 'sqlite' };
    } else {
      const { migrate: migratePg } = await import('drizzle-orm/node-postgres/migrator');
      await migratePg(client.db as PostgresClientInstance, { migrationsFolder: folder });
      return { ok: true, dialect: 'postgres' };
    }
  }

  // Idempotent DDL creation fallback (used for in-memory DBs, testing, and edge runs)
  await ensureTablesCreated(client);
  return { ok: true, dialect: client.dialect };
}
