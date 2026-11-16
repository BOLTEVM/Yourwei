/**
 * Entry point: `bun apps/ops-worker/src/server.ts`. All settings come from env;
 * see apps/ops-worker/README.md.
 */
import { createOpsWorker } from './worker.js';
import { installSignalHandlers } from './scheduler.js';

const worker = createOpsWorker();
const { config, logger } = worker;

const server = Bun.serve({
  hostname: config.host,
  port: config.port,
  fetch: worker.handler,
});
logger.info('ops-worker listening', { host: config.host, port: server.port, jobs: worker.scheduler.status().map((j) => j.name) });
worker.scheduler.start();

installSignalHandlers(async () => {
  await worker.close();
  server.stop(true);
  logger.info('ops-worker exited');
  process.exit(0);
}, logger);
