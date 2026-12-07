/**
 * The platform administrator is invisible on the live-event feed as well as on the JSON replies (owner requirement 2026-12-03): an event it causes goes
 * to a whole office room, so its id and any name or address in the payload must not travel with it. Mutation-checked: with the mask removed from
 * payloadForOthers, the first two tests fail.
 */
const mockIdentity = jest.fn();
jest.mock('../../shared/middleware/platformAdminMask', () => ({ currentIdentity: () => mockIdentity() }));

import { payloadForOthers } from './payload-mask';
import { EventTypes, type EnterpriseEventPayload } from '../events/eventTypes';

const PA_ID = 77;
const identity = { emails: new Set(['pa-abc@platform.invalid']), names: new Set(['Hidden Owner']), ids: new Set([PA_ID]) };
const event = (over: Partial<EnterpriseEventPayload['metadata']>, extra: Record<string, unknown> = {}): EnterpriseEventPayload =>
  ({ type: EventTypes.VISIT_APPROVED, metadata: { entity_id: 5, office_id: 2, timestamp: new Date('2026-12-05T10:00:00Z'), ...over }, ...extra }) as EnterpriseEventPayload;

beforeEach(() => mockIdentity.mockResolvedValue(identity));

describe('payloadForOthers', () => {
  it('drops the actor id when the platform administrator caused the event', async () => {
    const out = await payloadForOthers(event({ actor_id: PA_ID }));
    expect(out.metadata.actor_id).toBeUndefined();
    expect(JSON.stringify(out)).not.toContain('"actor_id"');
    expect(out.metadata.entity_id).toBe(5);
    expect(out.metadata.office_id).toBe(2);
  });

  it('neutralises a user object or a field that names the account inside before/after', async () => {
    const out = await payloadForOthers(
      event(
        { actor_id: PA_ID, before: { host: { id: PA_ID, full_name: 'Hidden Owner', email: 'pa-abc@platform.invalid' } }, after: { approved_by_name: 'Hidden Owner' } },
      ),
    );
    const text = JSON.stringify(out);
    expect(text).not.toContain('platform.invalid');
    expect(text).not.toContain('Hidden Owner');
    expect(text).toContain('An administrator');
  });

  it('leaves every other person\'s event exactly as it was', async () => {
    const original = event({ actor_id: 12, after: { host_name: 'Abebe Kebede' } });
    const out = await payloadForOthers(original);
    expect(out).toEqual(original);
    expect(out.metadata.timestamp).toBeInstanceOf(Date);
  });

  it('does not change its argument', async () => {
    const original = event({ actor_id: PA_ID });
    await payloadForOthers(original);
    expect(original.metadata.actor_id).toBe(PA_ID);
  });
});
