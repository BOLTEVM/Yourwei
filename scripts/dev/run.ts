/**
 * Starts one app of the local stack with the dev environment:
 *   bun scripts/dev/run.ts <edge|studio|admin|cdn|ops>
 * The edge seeds the demo store first. Values already exported in your shell win.
 */
import { join } from 'node:path';
import { ENTRY, PORTS, ROOT, devEnv, type App } from './env';

const app = process.argv[2] as App | undefined;
if (!app || !(app in PORTS)) {
  console.error(`usage: bun scripts/dev/run.ts <${Object.keys(PORTS).join('|')}>`);
  process.exit(2);
}
const env = { ...devEnv(app), ...process.env } as Record<string, string>;
if (app === 'edge') {
  const seed = Bun.spawnSync(['bun', join(ROOT, 'scripts/dev/seed.ts')], { cwd: ROOT, env, stdout: 'inherit', stderr: 'inherit' });
  if (seed.exitCode !== 0) process.exit(seed.exitCode ?? 1);
}
const child = Bun.spawn(['bun', join(ROOT, ENTRY[app])], { cwd: ROOT, env, stdout: 'inherit', stderr: 'inherit' });
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => child.kill(sig));
process.exit(await child.exited);
