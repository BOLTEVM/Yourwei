import { describe, test, expect } from 'bun:test';
import {
  PhysicalInventoryManager,
  PaymentOrchestrator,
} from '../harness';

describe('Tier 4: Scenario 4 - Flash Sale High-Concurrency Inventory Contention', () => {
  const inv = new PhysicalInventoryManager();

  test('Step 1: Flash sale opens with 5 limited-edition items; concurrent shoppers place holds', () => {
    inv.setStock('SKU-LIMITED-WATCH', 5);

    // Shopper 1 reserves 2
    const h1 = inv.reserveHold('hold_shopper_1', 'SKU-LIMITED-WATCH', 2);
    expect(h1.success).toBe(true);
    expect(inv.getStock('SKU-LIMITED-WATCH')).toBe(3);

    // Shopper 2 reserves 2
    const h2 = inv.reserveHold('hold_shopper_2', 'SKU-LIMITED-WATCH', 2);
    expect(h2.success).toBe(true);
    expect(inv.getStock('SKU-LIMITED-WATCH')).toBe(1);

    // Shopper 3 reserves 1 (exhausts stock to 0)
    const h3 = inv.reserveHold('hold_shopper_3', 'SKU-LIMITED-WATCH', 1);
    expect(h3.success).toBe(true);
    expect(inv.getStock('SKU-LIMITED-WATCH')).toBe(0);

    // Shopper 4 attempts to reserve 1 -> Lockout: insufficient stock
    const h4 = inv.reserveHold('hold_shopper_4', 'SKU-LIMITED-WATCH', 1);
    expect(h4.success).toBe(false);
    expect(inv.getStock('SKU-LIMITED-WATCH')).toBe(0);
  });

  test('Step 2: Shopper 1 completes checkout; Shopper 2 abandons cart and hold expires', () => {
    // Shopper 1 completes payment
    const fsm1 = new PaymentOrchestrator();
    fsm1.transition('CREATE_INTENT');
    fsm1.transition('DETECT_CRYPTO');
    fsm1.transition('CONFIRM_ESCROW');
    fsm1.transition('COMPLETE');
    expect(fsm1.getState()).toBe('COMPLETED');
    expect(inv.commitHold('hold_shopper_1')).toBe(true);

    // Shopper 3 also completes checkout. Without this, Shopper 3's hold is just as
    // abandoned as Shopper 2's and the 900s TTL sweep correctly returns 3 units, not 2.
    const fsm3 = new PaymentOrchestrator();
    fsm3.transition('CREATE_INTENT');
    fsm3.transition('DETECT_CRYPTO');
    fsm3.transition('CONFIRM_ESCROW');
    fsm3.transition('COMPLETE');
    expect(fsm3.getState()).toBe('COMPLETED');
    expect(inv.commitHold('hold_shopper_3')).toBe(true);

    // Shopper 2 abandons cart. 901 seconds elapse.
    const now = Date.now();
    const swept = inv.sweepExpiredHolds(now + 901 * 1000);
    expect(swept).toBe(1); // exactly Shopper 2's hold expired and released
    expect(inv.getStock('SKU-LIMITED-WATCH')).toBe(2); // 2 watches returned to available pool!
  });

  test('Step 3: Waiting shopper in backorder queue snags the released inventory', () => {
    // Waiting Shopper 4 successfully claims the released inventory
    const retryHold = inv.reserveHold('hold_shopper_4_retry', 'SKU-LIMITED-WATCH', 2);
    expect(retryHold.success).toBe(true);
    expect(inv.getStock('SKU-LIMITED-WATCH')).toBe(0);
  });
});
