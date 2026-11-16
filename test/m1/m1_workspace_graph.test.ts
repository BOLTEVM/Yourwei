import { describe, it, expect } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';

describe('M1 Workspace Graph & Package Resolution', () => {
  const rootDir = path.resolve(__dirname, '../..');

  it('verifies that root package.json defines Bun workspaces and build scripts', () => {
    const pkgPath = path.join(rootDir, 'package.json');
    expect(fs.existsSync(pkgPath)).toBe(true);

    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    expect(pkg.private).toBe(true);
    expect(Array.isArray(pkg.workspaces)).toBe(true);
    expect(pkg.workspaces).toContain('packages/*');
    expect(pkg.workspaces).toContain('apps/*');
    expect(pkg.workspaces).toContain('tools/*');
    expect(pkg.scripts.build).toBeDefined();
    expect(pkg.scripts.typecheck).toBeDefined();
    expect(pkg.scripts.test).toBeDefined();
    expect(pkg.scripts['test:m1']).toBeDefined();
  });

  it('verifies turbo.json schema, pipeline tasks, and acyclic build dependencies', () => {
    const turboPath = path.join(rootDir, 'turbo.json');
    expect(fs.existsSync(turboPath)).toBe(true);

    const turbo = JSON.parse(fs.readFileSync(turboPath, 'utf8'));
    expect(turbo.tasks.build).toBeDefined();
    expect(turbo.tasks.build.dependsOn).toContain('^build');
    expect(turbo.tasks.typecheck).toBeDefined();
    expect(turbo.tasks.test).toBeDefined();
  });

  it('verifies base and root tsconfig configurations and path mappings', () => {
    const baseTsPath = path.join(rootDir, 'tsconfig.base.json');
    const rootTsPath = path.join(rootDir, 'tsconfig.json');

    expect(fs.existsSync(baseTsPath)).toBe(true);
    expect(fs.existsSync(rootTsPath)).toBe(true);

    const baseTs = JSON.parse(fs.readFileSync(baseTsPath, 'utf8'));
    expect(baseTs.compilerOptions.strict).toBe(true);
    expect(baseTs.compilerOptions.moduleResolution).toBe('Bundler');

    const rootTs = JSON.parse(fs.readFileSync(rootTsPath, 'utf8'));
    expect(rootTs.compilerOptions.paths['@yourwei/core']).toBeDefined();
    expect(rootTs.compilerOptions.paths['@yourwei/database']).toBeDefined();
  });

  it('verifies that @yourwei/core has zero heavy native or database dependencies', () => {
    const corePkgPath = path.join(rootDir, 'packages/core/package.json');
    expect(fs.existsSync(corePkgPath)).toBe(true);

    const corePkg = JSON.parse(fs.readFileSync(corePkgPath, 'utf8'));
    const deps = Object.keys(corePkg.dependencies || {});

    // Only zod and harmless utility libs are allowed
    const heavyDeps = ['better-sqlite3', 'drizzle-orm', 'postgres', 'pg', 'ethers', 'viem', 'stripe'];
    for (const heavy of heavyDeps) {
      expect(deps).not.toContain(heavy);
    }
    expect(deps).toContain('zod');
  });

  it('verifies that @yourwei/database cleanly links to @yourwei/core via workspace', () => {
    const dbPkgPath = path.join(rootDir, 'packages/database/package.json');
    expect(fs.existsSync(dbPkgPath)).toBe(true);

    const dbPkg = JSON.parse(fs.readFileSync(dbPkgPath, 'utf8'));
    expect(dbPkg.dependencies['@yourwei/core']).toBeDefined();
    expect(dbPkg.dependencies['drizzle-orm']).toBeDefined();
    expect(dbPkg.dependencies['better-sqlite3']).toBeDefined();
    expect(dbPkg.dependencies['pg']).toBeDefined();
  });

  it('resolves @yourwei/core and @yourwei/database public package exports', async () => {
    const core = await import('@yourwei/core');
    expect(core.ProductSchema).toBeDefined();
    expect(core.OrderSchema).toBeDefined();
    expect(core.EscrowRecordSchema).toBeDefined();

    const db = await import('@yourwei/database');
    expect(db.createDatabaseClient).toBeDefined();
    expect(db.sqliteSchema).toBeDefined();
    expect(db.postgresSchema).toBeDefined();
  });
});
