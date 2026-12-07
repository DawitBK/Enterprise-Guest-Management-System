import type { EnterpriseEventPayload } from '../events/eventTypes';
import { maskPlatformAdminDeep } from '../../shared/auth/platform-admin';
import { currentIdentity } from '../../shared/middleware/platformAdminMask';

/**
 * The platform administrator is invisible to everyone else (shared/auth/platform-admin.ts), and that has to hold on the live-event feed as well as on the
 * JSON replies: an event the platform administrator causes (it approves, reassigns or cancels a visit) is broadcast to a whole office room, and its
 * `actor_id` would tell every receptionist and host that somebody who is in no list did it. Every payload that leaves for a socket room passes through
 * here: any user object or field that names the account is neutralised, and when the account is the actor its id is dropped from the metadata.
 * Never changes its argument. If the identity cannot be read the last known one is used, as on the JSON replies.
 */
export async function payloadForOthers(payload: EnterpriseEventPayload): Promise<EnterpriseEventPayload> {
  const identity = await currentIdentity();
  const masked = maskPlatformAdminDeep(payload, identity);
  const actor = payload.metadata?.actor_id;
  if (actor !== undefined && actor !== null && identity.ids.has(Number(actor))) {
    return { ...masked, metadata: { ...masked.metadata, actor_id: undefined } };
  }
  return masked;
}
