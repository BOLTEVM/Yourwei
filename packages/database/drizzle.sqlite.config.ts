import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  schema: './src/schema/sqlite.ts',
  out: './drizzle/migrations/sqlite',
  dialect: 'sqlite',
  dbCredentials: {
    url: process.env.SQLITE_FILE || process.env.SQLITE_PATH || './data/yourwei.sqlite',
  },
  verbose: true,
  strict: true,
});
