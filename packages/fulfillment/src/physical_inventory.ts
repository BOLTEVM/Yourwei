/**
 * Variant SKU matrix generator and physical inventory reservation manager with TTL holds.
 */

export function generateVariantMatrix(options: Record<string, string[]>): string[] {
  const keys = Object.keys(options);
  if (keys.length === 0) return [];
  let results: string[][] = [[]];

  for (const key of keys) {
    const vals = options[key] ?? [];
    const next: string[][] = [];
    for (const res of results) {
      for (const v of vals) {
        next.push([...res, `${key}:${v}`]);
      }
    }
    results = next;
  }

  return results.map((comb) => comb.join(' | '));
}

export class PhysicalInventoryManager {
  private stock = new Map<string, number>(); // sku -> available quantity
  private holds = new Map<string, { sku: string; quantity: number; expiresAt: number }>(); // holdId -> hold
  readonly HOLD_TTL_MS = 900 * 1000; // 900 seconds (15 minutes)

  setStock(sku: string, quantity: number): void {
    this.stock.set(sku, quantity);
  }

  getStock(sku: string): number {
    return this.stock.get(sku) || 0;
  }

  reserveHold(holdId: string, sku: string, quantity: number): { success: boolean; holdExpiresAt?: number } {
    const current = this.getStock(sku);
    if (current < quantity) return { success: false };

    this.stock.set(sku, current - quantity);
    const expiresAt = Date.now() + this.HOLD_TTL_MS;
    this.holds.set(holdId, { sku, quantity, expiresAt });
    return { success: true, holdExpiresAt: expiresAt };
  }

  releaseHold(holdId: string): boolean {
    const hold = this.holds.get(holdId);
    if (!hold) return false;
    const current = this.getStock(hold.sku);
    this.stock.set(hold.sku, current + hold.quantity);
    this.holds.delete(holdId);
    return true;
  }

  commitHold(holdId: string): boolean {
    const hold = this.holds.get(holdId);
    if (!hold) return false;
    this.holds.delete(holdId);
    return true;
  }

  sweepExpiredHolds(currentTimestampMs: number): number {
    let swept = 0;
    for (const [holdId, hold] of this.holds.entries()) {
      if (currentTimestampMs >= hold.expiresAt) {
        const current = this.getStock(hold.sku);
        this.stock.set(hold.sku, current + hold.quantity);
        this.holds.delete(holdId);
        swept++;
      }
    }
    return swept;
  }

  isLowStock(sku: string, threshold = 5): boolean {
    return this.getStock(sku) <= threshold;
  }
}
