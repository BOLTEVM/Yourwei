/**
 * Service booking calendar, buffer notice guards, and phased milestone payout tracker.
 */

export interface BookingSlot {
  startUtcMs: number;
  endUtcMs: number;
  client: string;
}

export class ServiceBookingCalendar {
  private bookings: BookingSlot[] = [];

  /**
   * Determines if a proposed time slot is available, enforcing pre- and post-buffer padding.
   */
  isSlotAvailable(startUtcMs: number, endUtcMs: number, bufferMinutes = 15): boolean {
    if (!Number.isFinite(startUtcMs) || !Number.isFinite(endUtcMs) || endUtcMs <= startUtcMs) return false;
    const bufferMs = bufferMinutes * 60 * 1000;
    const requestedStart = startUtcMs - bufferMs;
    const requestedEnd = endUtcMs + bufferMs;

    for (const b of this.bookings) {
      if (Math.max(requestedStart, b.startUtcMs) < Math.min(requestedEnd, b.endUtcMs)) {
        return false;
      }
    }
    return true;
  }

  /**
   * Books a slot if available.
   */
  bookSlot(startUtcMs: number, endUtcMs: number, client: string, bufferMinutes = 15): boolean {
    if (!this.isSlotAvailable(startUtcMs, endUtcMs, bufferMinutes)) return false;
    this.bookings.push({ startUtcMs, endUtcMs, client });
    return true;
  }

  getBookings(): BookingSlot[] {
    return [...this.bookings];
  }
}

export interface MilestoneDef {
  id: string;
  title: string;
  payoutBps: number;
}

export interface MilestoneRecord extends MilestoneDef {
  status: 'PENDING' | 'SUBMITTED' | 'APPROVED' | 'RELEASED';
}

export class PhasedMilestoneTracker {
  private milestones: MilestoneRecord[] = [];

  constructor(definitions: MilestoneDef[]) {
    const totalBps = definitions.reduce((acc, m) => acc + m.payoutBps, 0);
    if (totalBps !== 10000) {
      throw new Error('Total milestone payout must sum exactly to 10,000 bps (100%)');
    }
    this.milestones = definitions.map((m) => ({ ...m, status: 'PENDING' }));
  }

  submitDeliverable(id: string): void {
    const m = this.milestones.find((x) => x.id === id);
    if (!m) throw new Error('Milestone not found');
    m.status = 'SUBMITTED';
  }

  approveMilestone(id: string): void {
    const m = this.milestones.find((x) => x.id === id);
    if (!m) throw new Error('Milestone not found');
    m.status = 'APPROVED';
  }

  releaseMilestone(id: string): { releasedBps: number } {
    const m = this.milestones.find((x) => x.id === id);
    if (!m) throw new Error('Milestone not found');
    if (m.status !== 'APPROVED') {
      throw new Error('Cannot release unapproved milestone');
    }
    m.status = 'RELEASED';
    return { releasedBps: m.payoutBps };
  }

  allReleased(): boolean {
    return this.milestones.every((m) => m.status === 'RELEASED');
  }

  getMilestones(): MilestoneRecord[] {
    return [...this.milestones];
  }
}
