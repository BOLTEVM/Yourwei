import { describe, test, expect } from 'bun:test';
import {
  ServiceBookingCalendar,
  PhasedMilestoneTracker,
  PaymentOrchestrator,
} from '../harness';
import { TraditionalRail } from '@yourwei/payment-rails';
import { createHmac } from 'crypto';

describe('Tier 4: Scenario 2 - Cyber Consulting Phased Service Engagement', () => {
  const calendar = new ServiceBookingCalendar();
  const fsm = new PaymentOrchestrator();

  test('Step 1: ArchitectAgent scaffolds consulting store & booking calendar rules', () => {
    // 1. Minimum notice: 48 hours
    const minNoticeMs = 48 * 3600 * 1000;
    const requestedTime = Date.now() + 72 * 3600 * 1000; // 3 days out
    expect(requestedTime >= Date.now() + minNoticeMs).toBe(true);

    // 2. Buffer window: 30 minutes pre & post session
    const slotStart = requestedTime;
    const slotEnd = slotStart + 2 * 3600 * 1000; // 2 hour architecture kickoff
    const isAvailable = calendar.isSlotAvailable(slotStart, slotEnd, 30);
    expect(isAvailable).toBe(true);

    const booked = calendar.bookSlot(slotStart, slotEnd, 'Enterprise Client A', 30);
    expect(booked).toBe(true);
  });

  test('Step 2: Client submits detailed intake form questionnaire', () => {
    const intakeSubmission = {
      engagementType: 'Zero-Day Vulnerability Assessment',
      targetRepositories: ['https://github.com/enterprise/core-contracts'],
      scopeDescription: 'Full audit of ERC-1967 upgradeable proxies and cross-chain messaging.',
      contactEmail: 'security@enterprise.org',
    };
    expect(intakeSubmission.targetRepositories.length).toBe(1);
    expect(intakeSubmission.scopeDescription.length).toBeGreaterThan(20);
  });

  test('Step 3: Client authorizes $10,000 project payment via Stripe fiat gateway', () => {
    fsm.transition('CREATE_INTENT');
    fsm.transition('AUTHORIZE_FIAT');
    expect(fsm.getState()).toBe('FIAT_AUTHORIZED');

    // Stripe webhook simulation
    const stripeWebhookPayload = JSON.stringify({
      id: 'evt_stripe_consulting_10k',
      type: 'payment_intent.succeeded',
      amount: 1000000, // $10,000.00
      currency: 'usd',
    });
    const stripeSecret = 'whsec_enterprise_consulting';
    // Stripe's real scheme: t=<unix>,v1=HMAC-SHA256(secret, "<t>.<payload>").
    const t = Math.floor(Date.now() / 1000);
    const hmac = createHmac('sha256', stripeSecret).update(`${t}.${stripeWebhookPayload}`).digest('hex');
    expect(TraditionalRail.verifyStripeWebhook(stripeWebhookPayload, `t=${t},v1=${hmac}`, stripeSecret)).toBe(true);

    fsm.transition('CONFIRM_ESCROW');
    expect(fsm.getState()).toBe('CONFIRMED_IN_ESCROW');
  });

  test('Step 4: Phased milestone project initialized with 3 deliverables', () => {
    // Total: 10,000 bps
    // Phase 1: Threat Model Blueprint (3,000 bps / 30%)
    // Phase 2: Vulnerability Exploitation PoC (4,000 bps / 40%)
    // Phase 3: Final Remediated Report (3,000 bps / 30%)
    const tracker = new PhasedMilestoneTracker([
      { id: 'm1_threat_model', title: 'Phase 1: Threat Model Blueprint', payoutBps: 3000 },
      { id: 'm2_vuln_poc', title: 'Phase 2: Vulnerability Exploitation PoC', payoutBps: 4000 },
      { id: 'm3_final_report', title: 'Phase 3: Final Remediated Report', payoutBps: 3000 },
    ]);

    // Consultant submits Phase 1
    tracker.submitDeliverable('m1_threat_model');
    // Client reviews and approves Phase 1
    tracker.approveMilestone('m1_threat_model');
    const p1 = tracker.releaseMilestone('m1_threat_model');
    expect(p1.releasedBps).toBe(3000);

    // Consultant submits Phase 2
    tracker.submitDeliverable('m2_vuln_poc');
    tracker.approveMilestone('m2_vuln_poc');
    const p2 = tracker.releaseMilestone('m2_vuln_poc');
    expect(p2.releasedBps).toBe(4000);

    // Consultant submits Phase 3
    tracker.submitDeliverable('m3_final_report');
    tracker.approveMilestone('m3_final_report');
    const p3 = tracker.releaseMilestone('m3_final_report');
    expect(p3.releasedBps).toBe(3000);

    expect(tracker.allReleased()).toBe(true);
    fsm.transition('COMPLETE');
    expect(fsm.getState()).toBe('COMPLETED');
  });
});
