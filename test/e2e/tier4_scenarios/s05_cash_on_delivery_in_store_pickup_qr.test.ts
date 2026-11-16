import { describe, test, expect } from 'bun:test';
import {
  PhysicalInventoryManager,
  PaymentOrchestrator,
} from '../harness';
import { TraditionalRail } from '@yourwei/payment-rails';

describe('Tier 4: Scenario 5 - Cash on Delivery & In-Store Pickup QR Settlement', () => {
  const merchantSecret = 'store_bakery_pickup_hmac_secret_key';
  const inv = new PhysicalInventoryManager();
  const fsm = new PaymentOrchestrator();

  test('Step 1: Customer orders custom birthday cake for in-store pickup with COD payment', () => {
    inv.setStock('SKU-CAKE-CUSTOM', 1);
    const hold = inv.reserveHold('hold_cake_1', 'SKU-CAKE-CUSTOM', 1);
    expect(hold.success).toBe(true);

    fsm.transition('CREATE_INTENT');
    expect(fsm.getState()).toBe('INTENT_CREATED');
  });

  test('Step 2: System generates cryptographically signed QR pickup pass for customer', () => {
    const { qrData, signature } = TraditionalRail.generatePickupQrPayload(
      'ORD-CAKE-7721',
      'store_bakery_01',
      6_500, // integer cents
      merchantSecret
    );
    expect(signature.length).toBe(64);
    expect(qrData).toContain('ORD-CAKE-7721');
  });

  test('Step 3: Customer arrives at physical store, presents QR; merchant POS scans and settles', () => {
    // Generate valid QR
    const { qrData } = TraditionalRail.generatePickupQrPayload(
      'ORD-CAKE-7721',
      'store_bakery_01',
      6_500, // integer cents
      merchantSecret
    );

    // Merchant scans QR code
    const verification = TraditionalRail.verifyPickupQrPayload(qrData, merchantSecret);
    expect(verification.valid).toBe(true);
    expect(verification.orderId).toBe('ORD-CAKE-7721');

    // Merchant receives $65 cash, transitions payment orchestrator
    fsm.transition('AUTHORIZE_FIAT');
    fsm.transition('CONFIRM_ESCROW');
    fsm.transition('COMPLETE');
    expect(fsm.getState()).toBe('COMPLETED');

    // Inventory committed permanently
    inv.commitHold('hold_cake_1');
    expect(inv.getStock('SKU-CAKE-CUSTOM')).toBe(0);
  });
});
