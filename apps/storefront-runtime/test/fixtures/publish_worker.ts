// Child process for site_store.test.ts: publishes N versions of store s1 into a shared file.
import { PageLayoutTreeSchema, atelierEarthTheme } from '@yourwei/site-builder';
import { SqlitePublishedSiteStore } from '../../src/site_store';

const [path, worker, count] = process.argv.slice(2) as [string, string, string];
const store = new SqlitePublishedSiteStore(path);
try {
  for (let i = 0; i < Number(count); i++) {
    const title = `w${worker}-${i}`;
    await store.publish({
      storeId: 's1', storeName: 'Shop', products: [], services: [], legal: {}, payments: { fiat: true, crypto: false },
      pages: [PageLayoutTreeSchema.parse({
        pageId: 'p_home', storeId: 's1', slug: 'home', title, themeConfig: atelierEarthTheme,
        header: { id: 'h', type: 'HEADER', order: 0, props: { logoText: title } },
        footer: { id: 'f', type: 'FOOTER', order: 1, props: {} },
      })],
    }, `worker-${worker}`);
  }
} finally {
  store.close();
}
