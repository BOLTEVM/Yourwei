import { createHmac } from 'crypto';

export interface DimWeightResult {
  dimWeightLbs: number;
  billableWeightLbs: number;
  divisorUsed: number;
}

export class ShippingCalculator {
  /**
   * Calculates dimensional weight and billable shipping weight.
   * Uses 139 divisor for domestic US, 166 for international shipments.
   */
  static calculateDimensionalWeight(
    lengthIn: number,
    widthIn: number,
    heightIn: number,
    actualLbs: number,
    isInternational = false
  ): DimWeightResult {
    const divisor = isInternational ? 166 : 139;
    const dimWeight = (lengthIn * widthIn * heightIn) / divisor;
    const billableWeight = Math.max(actualLbs, Math.ceil(dimWeight));

    return {
      dimWeightLbs: Number(dimWeight.toFixed(2)),
      billableWeightLbs: billableWeight,
      divisorUsed: divisor,
    };
  }

  /**
   * Verifies carrier delivery webhook HMAC-SHA256 signature.
   */
  static verifyWebhookSignature(payload: string, signature: string, secret: string): boolean {
    const expected = createHmac('sha256', secret).update(payload).digest('hex');
    return signature === expected;
  }

  /**
   * Identifies tracking number carrier pattern.
   */
  static detectCarrier(trackingNumber: string): 'USPS' | 'UPS' | 'FEDEX' | 'DHL' | 'UNKNOWN' {
    const t = trackingNumber.trim().toUpperCase();
    if (t.startsWith('1Z')) return 'UPS';
    if (/^9\d{21}$/.test(t) || t.startsWith('9400')) return 'USPS';
    if (/^\d{12}$/.test(t) || /^\d{15}$/.test(t)) return 'FEDEX';
    if (/^\d{10}$/.test(t)) return 'DHL';
    return 'UNKNOWN';
  }
}
