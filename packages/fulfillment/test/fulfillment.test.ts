import { describe, test, expect } from 'bun:test';
import {
  generateVariantMatrix,
  PhysicalInventoryManager,
  ShippingCalculator,
  ServiceBookingCalendar,
  PhasedMilestoneTracker,
} from '../src';
import { createHmac } from 'crypto';

describe('packages/fulfillment Unit Tests', () => {
  test('generateVariantMatrix computes Cartesian product for variants', () => {
    const matrix = generateVariantMatrix({
      Size: ['S', 'M'],
      Color: ['Red', 'Blue'],
    });
    expect(matrix.length).toBe(4);
    expect(matrix).toContain('Size:S | Color:Red');
  });

  test('PhysicalInventoryManager manages stock, hold TTLs, and sweeper', () => {
    const inv = new PhysicalInventoryManager();
    inv.setStock('SKU-100', 5);
    const holdRes = inv.reserveHold('hold_1', 'SKU-100', 2);
    expect(holdRes.success).toBe(true);
    expect(inv.getStock('SKU-100')).toBe(3);

    // Sweep expired hold
    const futureTime = Date.now() + 901 * 1000;
    const swept = inv.sweepExpiredHolds(futureTime);
    expect(swept).toBe(1);
    expect(inv.getStock('SKU-100')).toBe(5);
  });

  test('ShippingCalculator computes dimensional weight with domestic and international divisors', () => {
    const domestic = ShippingCalculator.calculateDimensionalWeight(10, 10, 10, 2.0, false);
    expect(domestic.divisorUsed).toBe(139);
    expect(domestic.billableWeightLbs).toBe(8);

    const intl = ShippingCalculator.calculateDimensionalWeight(10, 10, 10, 2.0, true);
    expect(intl.divisorUsed).toBe(166);
    expect(intl.billableWeightLbs).toBe(7);
  });

  test('ShippingCalculator verifies carrier webhook HMAC', () => {
    const payload = JSON.stringify({ status: 'DELIVERED', tracking: '1Z999' });
    const secret = 'carrier_secret';
    const sig = createHmac('sha256', secret).update(payload).digest('hex');
    expect(ShippingCalculator.verifyWebhookSignature(payload, sig, secret)).toBe(true);
  });

  test('ServiceBookingCalendar prevents overlapping bookings within buffer window', () => {
    const cal = new ServiceBookingCalendar();
    const start = 1762680000000;
    const end = start + 3600 * 1000; // 1 hour

    expect(cal.bookSlot(start, end, 'Alice', 15)).toBe(true);
    // Overlapping attempt
    expect(cal.bookSlot(start + 1800 * 1000, end + 1800 * 1000, 'Bob', 15)).toBe(false);
  });

  test('PhasedMilestoneTracker enforces 10000 bps sum and linear progression', () => {
    const tracker = new PhasedMilestoneTracker([
      { id: 'm1', title: 'Phase 1', payoutBps: 5000 },
      { id: 'm2', title: 'Phase 2', payoutBps: 5000 },
    ]);

    expect(() => tracker.releaseMilestone('m1')).toThrow('Cannot release unapproved milestone');
    tracker.submitDeliverable('m1');
    tracker.approveMilestone('m1');
    const res = tracker.releaseMilestone('m1');
    expect(res.releasedBps).toBe(5000);
    expect(tracker.allReleased()).toBe(false);
  });
});
