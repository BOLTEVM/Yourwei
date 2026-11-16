import { createRequire } from 'node:module';
import type { BaseSQLiteDatabase } from 'drizzle-orm/sqlite-core';
import pkg from 'pg';
const { Pool } = pkg;
import type { PoolConfig } from 'pg';
import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import * as sqliteSchema from './schema/sqlite.js';
import * as pgSchema from './schema/postgres.js';
import fs from 'node:fs';
import path from 'node:path';

// SQLite drivers are loaded lazily: `better-sqlite3` is a Node native addon that
// Bun cannot load, and `drizzle-orm/bun-sqlite` imports `bun:sqlite`, which Node
// cannot resolve. Importing either statically breaks the other runtime.
const requireDriver = createRequire(import.meta.url);

/** True when running under the Bun runtime (which ships `bun:sqlite`). */
export function isBunRuntime(): boolean {
  return typeof (globalThis as { Bun?: unknown }).Bun !== 'undefined';
}

/** Which SQLite driver backs a sqlite client. */
export type SqliteDriver = 'bun:sqlite' | 'better-sqlite3';

/**
 * The raw SQLite handle surface shared by `bun:sqlite` and `better-sqlite3`
 * that this package relies on.
 */
export interface SqliteRawClient {
  exec(sql: string): unknown;
  prepare(sql: string): {
    all(...params: unknown[]): unknown[];
    get(...params: unknown[]): unknown;
    run(...params: unknown[]): unknown;
  };
  close(): void;
}

export type SupportedDialect = 'sqlite' | 'postgres';

export interface DatabaseConfig {
  dialect?: SupportedDialect;
  connectionString?: string;
  sqlitePath?: string;
  pgPoolConfig?: PoolConfig;
  logger?: boolean;
}

export type SqliteClientInstance = BaseSQLiteDatabase<'sync', unknown, typeof sqliteSchema>;
export type PostgresClientInstance = NodePgDatabase<typeof pgSchema>;

export interface YourweiDatabaseClient {
  readonly dialect: SupportedDialect;
  readonly db: SqliteClientInstance | PostgresClientInstance;
  readonly schema: typeof sqliteSchema | typeof pgSchema;
  readonly rawClient: SqliteRawClient | pkg.Pool;
  /** Set for sqlite clients: the driver actually in use. */
  readonly sqliteDriver?: SqliteDriver;
  healthCheck(): Promise<{ ok: boolean; dialect: SupportedDialect; latencyMs: number }>;
  close(): Promise<void>;
}

/** A client created with `dialect: 'sqlite'`: `db` is the SQLite drizzle instance. */
export interface SqliteYourweiDatabaseClient extends YourweiDatabaseClient {
  readonly dialect: 'sqlite';
  readonly db: SqliteClientInstance;
  readonly schema: typeof sqliteSchema;
  readonly rawClient: SqliteRawClient;
  readonly sqliteDriver: SqliteDriver;
}

/** A client created with `dialect: 'postgres'`: `db` is the node-postgres drizzle instance. */
export interface PostgresYourweiDatabaseClient extends YourweiDatabaseClient {
  readonly dialect: 'postgres';
  readonly db: PostgresClientInstance;
  readonly schema: typeof pgSchema;
  readonly rawClient: pkg.Pool;
}

/**
 * Resolve target database dialect from config and environment.
 */
export function resolveDialect(config?: DatabaseConfig): SupportedDialect {
  if (config?.dialect) {
    return config.dialect;
  }
  const envDialect = process.env.DATABASE_DIALECT?.toLowerCase();
  if (envDialect === 'postgres' || envDialect === 'postgresql') {
    return 'postgres';
  }
  if (envDialect === 'sqlite') {
    return 'sqlite';
  }

  const conn = config?.connectionString || process.env.DATABASE_URL;
  if (conn) {
    if (conn.startsWith('postgres://') || conn.startsWith('postgresql://')) {
      return 'postgres';
    }
    if (conn.startsWith('sqlite://') || conn.endsWith('.db') || conn.endsWith('.sqlite')) {
      return 'sqlite';
    }
  }

  // Default sovereign fallback
  return 'sqlite';
}

/**
 * Initialize unified database client factory for Yourwei.
 */
export function createDatabaseClient(config: DatabaseConfig & { dialect: 'sqlite' }): SqliteYourweiDatabaseClient;
export function createDatabaseClient(config: DatabaseConfig & { dialect: 'postgres' }): PostgresYourweiDatabaseClient;
export function createDatabaseClient(config?: DatabaseConfig): YourweiDatabaseClient;
export function createDatabaseClient(config?: DatabaseConfig): YourweiDatabaseClient {
  const dialect = resolveDialect(config);

  if (dialect === 'postgres') {
    const connectionString =
      config?.connectionString ||
      process.env.DATABASE_URL ||
      'postgres://postgres:postgres@localhost:5432/yourwei';

    const poolConfig: PoolConfig = {
      connectionString,
      max: Number(process.env.POSTGRES_MAX_CONNECTIONS || 10),
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000,
      ...config?.pgPoolConfig,
    };

    const pool = new Pool(poolConfig);
    const db = drizzlePg(pool, {
      schema: pgSchema,
      logger: config?.logger ?? process.env.NODE_ENV === 'development',
    });

    return {
      dialect: 'postgres',
      db,
      schema: pgSchema,
      rawClient: pool,
      async healthCheck() {
        const start = performance.now();
        const client = await pool.connect();
        try {
          await client.query('SELECT 1');
          return { ok: true, dialect: 'postgres', latencyMs: performance.now() - start };
        } finally {
          client.release();
        }
      },
      async close() {
        await pool.end();
      },
    };
  }

  // Dialect: SQLite
  const sqliteFile =
    config?.sqlitePath ||
    (config?.connectionString?.startsWith('sqlite://')
      ? config.connectionString.replace('sqlite://', '')
      : config?.connectionString) ||
    process.env.SQLITE_PATH ||
    process.env.SQLITE_FILE ||
    './data/yourwei.sqlite';

  // Ensure parent directory exists for file-based SQLite databases
  if (sqliteFile !== ':memory:') {
    const dir = path.dirname(path.resolve(sqliteFile));
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  const pragmas = [
    // Critical SQLite performance and integrity pragmas
    'PRAGMA journal_mode = WAL;',
    'PRAGMA foreign_keys = ON;',
    'PRAGMA synchronous = NORMAL;',
    'PRAGMA busy_timeout = 5000;',
  ];
  const logger = config?.logger ?? process.env.NODE_ENV === 'development';

  let sqlite: SqliteRawClient;
  let db: SqliteClientInstance;
  let sqliteDriver: SqliteDriver;

  if (isBunRuntime()) {
    const { Database: BunDatabase } = requireDriver('bun:sqlite') as {
      Database: new (filename: string, options?: { create?: boolean; strict?: boolean }) => SqliteRawClient;
    };
    const { drizzle } = requireDriver('drizzle-orm/bun-sqlite') as typeof import('drizzle-orm/bun-sqlite');
    sqlite = new BunDatabase(sqliteFile, { create: true });
    for (const pragma of pragmas) sqlite.exec(pragma);
    db = drizzle(sqlite as never, { schema: sqliteSchema, logger }) as unknown as SqliteClientInstance;
    sqliteDriver = 'bun:sqlite';
  } else {
    const BetterSqlite = requireDriver('better-sqlite3') as new (filename: string) => SqliteRawClient;
    const { drizzle } = requireDriver('drizzle-orm/better-sqlite3') as typeof import('drizzle-orm/better-sqlite3');
    sqlite = new BetterSqlite(sqliteFile);
    for (const pragma of pragmas) sqlite.exec(pragma);
    db = drizzle(sqlite as never, { schema: sqliteSchema, logger }) as unknown as SqliteClientInstance;
    sqliteDriver = 'better-sqlite3';
  }

  return {
    dialect: 'sqlite',
    db,
    schema: sqliteSchema,
    rawClient: sqlite,
    sqliteDriver,
    async healthCheck() {
      const start = performance.now();
      sqlite.prepare('SELECT 1').get();
      return { ok: true, dialect: 'sqlite', latencyMs: performance.now() - start };
    },
    async close() {
      sqlite.close();
    },
  };
}
