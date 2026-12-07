import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { ApprovalService } from '../modules/approvals/approval.service';
import * as outboxService from '../infrastructure/events/outbox.service';

/**
 * A decision runs inside one transaction, which holds one pooled connection. Anything inside it that reads or writes WITHOUT that transaction
 * takes a second connection while the first is still held. With more concurrent decisions than the pool has connections, every connection is
 * held by a request waiting for another one: nothing finishes, and each request ends in "Operation timeout" (500) after the 30 s acquire wait.
 * Found by chaos-engine/gms-visit-race.mjs (approve and decline racing on one visit: 38 server errors in 80 requests).
 *
 * These tests pin the rules that remove it: every read inside the transaction carries the transaction, and the in-app notification is sent
 * after the commit, never inside, and never able to undo a recorded decision.
 */
const state = { inside: false, committed: false };
jest.mock('../core/db/transaction', () => ({
  withTransaction: async (callback: (transaction: unknown) => Promise<unknown>) => {
    state.inside = true;
    state.committed = false;
    try {
      const result = await callback({ id: 'tx-1' });
      state.inside = false;
      state.committed = true;
      return result;
    } finally {
      state.inside = false;
    }
  },
}));

describe('ApprovalService.decideVisit pool usage', () => {
  beforeEach(() => {
    state.inside = false;
    state.committed = false;
    jest.spyOn(outboxService, 'enqueueJob').mockResolvedValue(undefined as any);
  });
  afterEach(() => { jest.restoreAllMocks(); });

  function build(overrides: { visitStatus?: string; notify?: () => Promise<unknown> } = {}) {
    const service = new ApprovalService();
    const calls: { name: string; inside: boolean; tx: unknown }[] = [];
    (service as any).approvalRepository = {
      findVisitForDecision: jest.fn(async (_id: number, tx: unknown) => {
        calls.push({ name: 'findVisitForDecision', inside: state.inside, tx });
        return { id: 5, status: overrides.visitStatus ?? 'PENDING', guest_id: 21 };
      }),
      findLatestByVisitId: jest.fn(async (_id: number, tx?: unknown) => {
        calls.push({ name: 'findLatestByVisitId', inside: state.inside, tx });
        return { id: 9, visit_id: 5, approver_id: 3, status: 'APPROVED', reason: null };
      }),
      create: jest.fn(async () => ({ id: 10, visit_id: 5, approver_id: 3, status: 'DECLINED', reason: 'no' })),
    };
    (service as any).visitService = {
      processStatusChange: jest.fn(async () => ({ visit: { id: 5, status: 'DECLINED' }, changed: true })),
      getVisitForActor: jest.fn(async (_id: number, _actor: unknown, tx?: unknown) => {
        calls.push({ name: 'getVisitForActor', inside: state.inside, tx });
        return { id: 5, status: 'APPROVED' };
      }),
    };
    const createNotification = jest.fn(async (..._a: unknown[]) => {
      calls.push({ name: 'createNotification', inside: state.inside, tx: undefined });
      if (overrides.notify) await overrides.notify();
    });
    (service as any).notificationService = { createNotification };
    return { service, calls, createNotification };
  }

  it('sends the declined-visit notification after the commit, not inside the transaction', async () => {
    const { service, calls, createNotification } = build();
    await service.decideVisit(5, { id: 3, roles: ['admin'] }, { decision: 'DECLINED', reason: 'no' } as any);
    expect(createNotification).toHaveBeenCalledTimes(1);
    const n = calls.find((c) => c.name === 'createNotification')!;
    expect(n.inside).toBe(false);
    expect(state.committed).toBe(true);
  });

  it('a failing notification does not fail or undo a decision that is already recorded', async () => {
    const { service } = build({ notify: async () => { throw new Error('push provider down'); } });
    const errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const result = await service.decideVisit(5, { id: 3, roles: ['admin'] }, { decision: 'DECLINED', reason: 'no' } as any);
    expect(result.approval?.status).toBe('DECLINED');
    expect(errors).toHaveBeenCalled();
  });

  it('a decision that rolls back sends no notification', async () => {
    const { service, createNotification } = build();
    (service as any).visitService.processStatusChange = jest.fn(async () => { throw new Error('boom'); });
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(service.decideVisit(5, { id: 3, roles: ['admin'] }, { decision: 'DECLINED', reason: 'no' } as any)).rejects.toThrow('boom');
    expect(createNotification).not.toHaveBeenCalled();
  });

  it('the already-decided answer reads through the same transaction (no second connection)', async () => {
    const { service, calls } = build({ visitStatus: 'APPROVED' });
    const result = await service.decideVisit(5, { id: 3, roles: ['admin'] }, { decision: 'APPROVED' } as any);
    expect((result as any).already_decided).toBe(true);
    for (const name of ['findVisitForDecision', 'findLatestByVisitId', 'getVisitForActor']) {
      const c = calls.find((x) => x.name === name)!;
      expect(c.inside).toBe(true);
      expect(c.tx).toEqual({ id: 'tx-1' });
    }
  });
});
