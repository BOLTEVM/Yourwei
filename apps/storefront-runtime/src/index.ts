export * from './ecosystem';
export * from './edge_handler';
export * from './rate_limiter';
export * from './file_layout_store';
export * from './site_store';

/**
 * Storefront Runtime App: Edge SSR/SSG rendering with zero trackers and dual-rail checkout drawer.
 */

export interface StorefrontRenderOptions {
  title: string;
  category: 'physical' | 'service';
  products: Array<{ id: string; title: string; priceUsd: number; imageSeed?: string }>;
  merchantAddress: string;
}

export class StorefrontRuntime {
  /**
   * Renders static HTML page with zero third-party tracking scripts.
   */
  static renderPage(options: StorefrontRenderOptions): string {
    const productsHtml = options.products
      .map(
        (p) => `
      <div class="product-card" id="${p.id}">
        <h2>${p.title}</h2>
        <p class="price">$${p.priceUsd.toFixed(2)} USD</p>
        <canvas id="canvas-${p.id}" width="512" height="512" data-seed="${p.imageSeed || 'seed_default'}"></canvas>
        <button onclick="openCheckoutDrawer('${p.id}')">Add to Cart</button>
      </div>`
      )
      .join('\n');

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${options.title} | Sovereign Store</title>
  <meta name="generator" content="Yourwei powered by Boltevm">
</head>
<body>
  <header>
    <h1>${options.title}</h1>
    <nav>
      <a href="/catalog">Catalog</a>
      <a href="/policies">Policies</a>
      <a href="/cart">Cart</a>
    </nav>
  </header>
  <main>
    ${productsHtml}
  </main>
  <footer>
    <p>&copy; ${new Date().getFullYear()} Sovereign Storefront. 0% Platform Extraction Guarantee.</p>
  </footer>
</body>
</html>`;
  }

  static getEdgeHeaders(): Record<string, string> {
    return {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'public, max-age=3600, s-maxage=86400',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'SAMEORIGIN',
    };
  }
}
export * from './order_link';
export * from './commerce';
