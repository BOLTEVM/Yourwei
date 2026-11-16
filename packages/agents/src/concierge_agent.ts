/**
 * ConciergeAgent: Shopper copilot with read-only catalog access.
 */
export class ConciergeAgent {
  static answerProductQuery(product: { title: string; dimensions?: string; stockQuantity: number }): string {
    if (product.stockQuantity <= 0) {
      return `${product.title} is currently Out of Stock.`;
    }
    const dimText = product.dimensions ? ` Dimensions: ${product.dimensions}.` : '';
    return `${product.title} is In Stock (${product.stockQuantity} available).${dimText}`;
  }

  static getShippingPolicySummary(policy: { shippingPolicy: string }): string {
    return policy.shippingPolicy;
  }
}
