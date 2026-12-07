import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { VisitCommandService } from '../modules/visits/visit.command.service';
import { NotificationDomainService } from '../modules/notifications/notification.service';
import * as outboxService from '../infrastructure/events/outbox.service';
import * as auditService from '../shared/services/audit.service';

/**
 * A guest who declines a proposed reschedule sends the visit to reception. The notices that follow (to the guest, to reception) used to be
 * sent INSIDE the transaction without it, which takes a second pooled connection while the first is held (the pool starvation the GMS notes
 * describe), and the reception notice went to EVERY reception account in every office. Both are pinned here.
 */
const state = { inside: false };
jest.mock('../core/db/transaction', () => ({
  withTransaction: async (callback: (transaction: unknown) => Promise<unknown>) => {
    state.inside = true;
    try {
      return await callback({ id: 'tx-1' });
    } finally {
      state.inside = false;
    }
  },
}));

describe('VisitCommandService.processGuestDecision, decline', () => {
  beforeEach(() => {
    state.inside = false;
    jest.spyOn(outboxService, 'enqueueJob').mockResolvedValue(undefined as any);
    jest.spyOn(outboxService, 'publishEvent').mockResolvedValue(undefined as any);
    jest.spyOn(auditService, 'logAudit').mockResolvedValue(undefined as any);
  });
  afterEach(() => { jest.restoreAllMocks(); });

  function build() {
    const visit = { id: 7, guest_id: 21, office_id: 3, status: 'RESCHEDULED', guest_decision_status: 'PENDING_GUEST', toJSON: () => ({}) };
    const repository: any = {
      findById: jest.fn(async () => visit),
      updateVisit: jest.fn(async () => [1, [{ ...visit, status: 'ESCALATED' }]]),
    };
    const service = new VisitCommandService(repository, {} as any, {} as any);
    const calls: { name: string; inside: boolean; args: unknown[] }[] = [];
    jest.spyOn(NotificationDomainService.prototype, 'createNotification').mockImplementation((async (...args: unknown[]) => {
      calls.push({ name: 'createNotification', inside: state.inside, args });
    }) as any);
    jest.spyOn(NotificationDomainService.prototype, 'notifyRoles').mockImplementation((async (...args: unknown[]) => {
      calls.push({ name: 'notifyRoles', inside: state.inside, args });
    }) as any);
    return { service, calls };
  }

  it('sends every notice after the commit, never inside the transaction', async () => {
    const { service, calls } = build();
    await service.processGuestDecision(7, 21, 'DECLINED' as any);
    expect(calls.length).toBeGreaterThanOrEqual(3);
    expect(calls.filter((c) => c.inside)).toEqual([]);
  });

  it("pages only this visit's office reception, plus the global Super Reception, never every office", async () => {
    const { service, calls } = build();
    await service.processGuestDecision(7, 21, 'DECLINED' as any);
    const roleCalls = calls.filter((c) => c.name === 'notifyRoles');
    const reception = roleCalls.find((c) => (c.args[0] as string[]).includes('reception'));
    expect(reception).toBeDefined();
    expect(reception!.args[4]).toBe(3); // the office id: an unscoped page reached every office
    const superReception = roleCalls.find((c) => (c.args[0] as string[]).includes('super_reception'));
    expect(superReception).toBeDefined();
    expect(superReception!.args[4]).toBeUndefined();
  });

  it('a failing notice never undoes the recorded decline', async () => {
    const { service } = build();
    (NotificationDomainService.prototype.createNotification as any).mockRejectedValue(new Error('push down'));
    await expect(service.processGuestDecision(7, 21, 'DECLINED' as any)).resolves.toBeDefined();
  });
});
