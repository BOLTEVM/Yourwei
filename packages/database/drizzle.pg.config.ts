import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  schema: './src/schema/postgres.ts',
  out: './drizzle/migrations/postgres',
  dialect: 'postgresql',
  dbCredentials: {
    url: process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/yourwei',
  },
  verbose: true,
  strict: true,
});
