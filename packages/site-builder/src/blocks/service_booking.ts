import { z } from 'zod';
import { escapeHtml, sanitizeAttr } from '../compiler/sanitize.js';
import { BlockResponsiveVisibilitySchema, BlockStyleOverridesSchema } from './hero.js';
import type { RenderContext } from '../types.js';

export const ServiceMilestoneItemSchema = z.object({
  index: z.number().int().nonnegative(),
  title: z.string().min(1),
  percentageOfFee: z.number().min(1).max(100),
  description: z.string().optional(),
});
export type ServiceMilestoneItem = z.infer<typeof ServiceMilestoneItemSchema>;

export const ServiceBookingBlockPropsSchema = z.object({
  serviceId: z.string().min(1),
  title: z.string().min(1),
  description: z.string().default(''),
  durationMinutes: z.number().int().positive().default(60),
  bufferMinutesBefore: z.number().int().nonnegative().default(15),
  bufferMinutesAfter: z.number().int().nonnegative().default(15),
  minNoticeHours: z.number().int().nonnegative().default(24),
  maxNoticeDays: z.number().int().positive().default(60),
  baseFeeCents: z.number().int().nonnegative(),
  currency: z.string().default('USD'),
  milestoneDepositBps: z.number().int().min(0).max(10000).default(3000),
  milestones: z.array(ServiceMilestoneItemSchema).default([
    { index: 0, title: 'Initial Project Deposit', percentageOfFee: 30, description: 'Secures calendar slot and material acquisition' },
    { index: 1, title: 'Atelier Midpoint Review', percentageOfFee: 40, description: 'Review work-in-progress drafts and prototypes' },
    { index: 2, title: 'Final Handover & Release', percentageOfFee: 30, description: 'Delivery of completed artisan assets' },
  ]),
  timezoneDropdown: z.boolean().default(true),
  defaultTimezone: z.string().default('America/New_York'),
  availableDaysOfWeek: z.array(z.number().int().min(0).max(6)).default([1, 2, 3, 4, 5]),
  dailyStartHour: z.number().int().min(0).max(23).default(9),
  dailyEndHour: z.number().int().min(1).max(24).default(17),
  intakeQuestionsCount: z.number().int().nonnegative().default(0),
  directEscrowDeposit: z.boolean().default(true),
  mountPointId: z.string().default('yourwei-booking-scheduler'),
});
export type ServiceBookingBlockProps = z.infer<typeof ServiceBookingBlockPropsSchema>;

export const ServiceBookingBlockSchema = z.object({
  id: z.string().min(1),
  type: z.literal('SERVICE_BOOKING'),
  order: z.number().int().nonnegative(),
  visible: z.boolean().default(true),
  visibility: BlockResponsiveVisibilitySchema.default({ desktop: true, tablet: true, mobile: true }),
  styles: BlockStyleOverridesSchema.default({}),
  props: ServiceBookingBlockPropsSchema,
});
export type ServiceBookingBlock = z.infer<typeof ServiceBookingBlockSchema>;

export function renderServiceBooking(block: ServiceBookingBlock, _context: RenderContext): string {
  const { props, id } = block;
  const depositPercent = (props.milestoneDepositBps / 100).toFixed(0);
  const totalFeeFormatted = `$${(props.baseFeeCents / 100).toFixed(2)} ${props.currency}`;
  const depositAmountFormatted = `$${((props.baseFeeCents * (props.milestoneDepositBps / 10000)) / 100).toFixed(2)}`;

  const milestonesHtml = props.milestones.map((m) => {
    return `
      <div class="yw-milestone-card" style="border:1px solid var(--yw-color-border-subtle);border-radius:var(--yw-radius-md);padding:1rem;margin-bottom:0.75rem;background:var(--yw-color-surface);">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <h4 style="margin:0;font-size:1rem;">Stage ${m.index + 1}: ${escapeHtml(m.title)}</h4>
          <span class="yw-badge yw-badge-primary">${m.percentageOfFee}% of fee</span>
        </div>
        ${m.description ? `<p style="margin:0.5rem 0 0 0;font-size:0.875rem;color:var(--yw-color-text-secondary);">${escapeHtml(m.description)}</p>` : ''}
      </div>
    `.trim();
  }).join('\n');

  const timezoneOptions = [
    { value: 'America/New_York', label: 'Eastern Time (US & Canada)' },
    { value: 'America/Chicago', label: 'Central Time (US & Canada)' },
    { value: 'America/Denver', label: 'Mountain Time (US & Canada)' },
    { value: 'America/Los_Angeles', label: 'Pacific Time (US & Canada)' },
    { value: 'Europe/London', label: 'London (GMT/BST)' },
    { value: 'Europe/Paris', label: 'Paris (CET/CEST)' },
    { value: 'Asia/Tokyo', label: 'Tokyo (JST)' },
    { value: 'UTC', label: 'Coordinated Universal Time (UTC)' },
  ];

  const tzOptionsHtml = timezoneOptions.map((tz) => {
    const selected = tz.value === props.defaultTimezone ? 'selected' : '';
    return `<option value="${tz.value}" ${selected}>${tz.label}</option>`;
  }).join('');

  return `
<section id="yw-block-${escapeHtml(id)}" class="yw-block yw-service-booking ${escapeHtml(block.styles?.customClass || '')}" style="${escapeHtml(block.styles?.backgroundColor ? `background-color:${block.styles.backgroundColor};` : '')}">
  <div class="yw-container">
    <div class="yw-section-header" style="text-align:center;margin-bottom:2.5rem;">
      <h2 class="yw-section-heading">${escapeHtml(props.title)}</h2>
      ${props.description ? `<p class="yw-section-subtitle">${escapeHtml(props.description)}</p>` : ''}
      <div class="yw-service-meta" style="margin-top:1rem;display:flex;justify-content:center;gap:1.5rem;flex-wrap:wrap;font-size:0.9rem;color:var(--yw-color-text-secondary);">
        <span>⏱️ Duration: <strong>${props.durationMinutes} min</strong></span>
        <span>🛡️ Buffer Window: <strong>${props.bufferMinutesBefore}m before / ${props.bufferMinutesAfter}m after</strong></span>
        <span>💰 Total Fee: <strong>${totalFeeFormatted}</strong></span>
      </div>
    </div>

    <div class="yw-booking-grid" style="display:grid;grid-template-columns:repeat(auto-fit, minmax(320px, 1fr));gap:2.5rem;align-items:start;">
      <!-- Interactive Scheduler Mount Point -->
      <div 
        id="${sanitizeAttr(props.mountPointId)}" 
        class="yourwei-scheduler-root"
        data-service-id="${sanitizeAttr(props.serviceId)}"
        data-duration="${props.durationMinutes}"
        data-buffer-before="${props.bufferMinutesBefore}"
        data-buffer-after="${props.bufferMinutesAfter}"
        data-deposit-bps="${props.milestoneDepositBps}"
        data-base-price-cents="${props.baseFeeCents}"
        style="border:1px solid var(--yw-color-border-subtle);border-radius:var(--yw-radius-lg);padding:1.5rem;background:var(--yw-color-surface);">
        
        <div class="yourwei-scheduler-header" style="margin-bottom:1.25rem;">
          <h3 style="margin-top:0;">Reserve Appointment Slot</h3>
          ${props.timezoneDropdown ? `
          <div class="yourwei-timezone-selector-wrap" style="margin-top:0.75rem;">
            <label for="yourwei-timezone-select" style="font-size:0.875rem;color:var(--yw-color-text-secondary);display:block;margin-bottom:0.25rem;">Timezone:</label>
            <select id="yourwei-timezone-select" class="yourwei-select" style="width:100%;padding:0.5rem;border-radius:var(--yw-radius-sm);border:1px solid var(--yw-color-border-subtle);background:var(--yw-color-surface-elevated);color:var(--yw-color-text-primary);">
              ${tzOptionsHtml}
            </select>
          </div>` : ''}
        </div>

        <div class="yourwei-scheduler-body">
          <div class="yourwei-calendar-grid-container" style="min-height:220px;display:flex;align-items:center;justify-content:center;background:var(--yw-color-surface-muted);border-radius:var(--yw-radius-md);">
            <div class="yourwei-calendar-loading" style="color:var(--yw-color-text-muted);font-size:0.9rem;">
              Interactive Calendar Scheduler Active
            </div>
          </div>
        </div>
      </div>

      <!-- Milestone Escrow Breakdown -->
      <div class="yw-booking-milestones-panel">
        <h3 style="margin-top:0;">Non-Custodial Milestone Schedule</h3>
        <p style="font-size:0.875rem;color:var(--yw-color-text-secondary);margin-bottom:1.5rem;">
          Protected by decentralized escrow (<code>YourweiEscrow.sol</code>). Initial ${depositPercent}% deposit (${depositAmountFormatted}) is locked on appointment confirmation.
        </p>
        <div class="yw-milestones-list">
          ${milestonesHtml}
        </div>
      </div>
    </div>
  </div>
</section>`.trim();
}
