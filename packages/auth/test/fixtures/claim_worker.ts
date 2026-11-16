// Spawned by auth.test.ts: opens its own connection to a shared file and races a claim.
import { createSqliteAuthService } from '../../src/index.js';

const [dbPath, storeId, address] = process.argv.slice(2) as [string, string, string];
const auth = createSqliteAuthService({
  dbPath,
  cookieSecret: 'x'.repeat(32),
  allowedDomains: ['studio.yourwei.store'],
  allowedChainIds: [1],
});
const won = await auth.claimStore(storeId, address);
auth.close();
process.stdout.write(won ? 'won' : 'lost');
