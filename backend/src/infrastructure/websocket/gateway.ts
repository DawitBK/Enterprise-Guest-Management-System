import { EventBus } from '../events/eventBus';
import { EnterpriseEventPayload, EventTypes } from '../events/eventTypes';
import { io } from './socket';
import { logger } from '../../core/logger/logger';
import { payloadForOthers } from './payload-mask';

export const initializeGateway = () => {
  // All service-layer EventBus emissions are proxied here to Socket.io rooms.
  // Services remain completely free of io references — clean decoupling.
  // Every payload passes through payloadForOthers first: the platform administrator is invisible on this feed too.

  const office = (p: EnterpriseEventPayload) => `office_${p.metadata.office_id}`;

  /** Send `{ type, data }` as an 'event' to the rooms the payload names. */
  const toRooms = (type: EventTypes, rooms: (p: EnterpriseEventPayload) => string[]) =>
    EventBus.subscribe(type, async (payload) => {
      try {
        const safe = await payloadForOthers(payload);
        io?.to(rooms(payload)).emit('event', { type, data: safe });
        logger.debug({ rooms: rooms(payload), type }, 'Gateway → broadcast');
      } catch (err) {
        logger.error({ err, type }, 'Gateway could not broadcast an event (dropped, not sent unmasked)');
      }
    });

  toRooms(EventTypes.VISIT_CREATED, (p) => [office(p)]);
  toRooms(EventTypes.VISIT_APPROVED, (p) => [`user_${p.metadata.actor_id}`, office(p)]);
  toRooms(EventTypes.VISIT_CREDENTIAL_ACTIVE, (p) => [office(p)]);
  toRooms(EventTypes.VISIT_CANCELLED, (p) => [office(p)]);
  toRooms(EventTypes.VISIT_RESCHEDULED, (p) => [office(p)]);
  toRooms(EventTypes.VISIT_REASSIGNED, (p) => [office(p)]);
  toRooms(EventTypes.VISIT_ESCALATED, (p) => [office(p)]);
  toRooms(EventTypes.VISIT_CHECKED_IN, (p) => [office(p)]);
  toRooms(EventTypes.VISIT_COMPLETED, (p) => [office(p)]);
  // Slot-locked: dashboards grey out the slot in real time.
  toRooms(EventTypes.SLOT_LOCKED, (p) => [office(p)]);

  EventBus.subscribe(EventTypes.NOTIFICATION_CREATED, async (payload) => {
    // Target the individual user's private room
    try {
      io?.to(`user_${payload.metadata.entity_id}`).emit('notification', await payloadForOthers(payload));
    } catch (err) {
      logger.error({ err }, 'Gateway could not send a notification (dropped, not sent unmasked)');
    }
  });

  EventBus.subscribe(EventTypes.MESSAGE_SENT, async (payload) => {
    try {
      const visitId = payload.metadata.visit_id ?? Number(payload.metadata.entity_id);
      const envelope = { type: EventTypes.MESSAGE_SENT, data: await payloadForOthers(payload) };
      if (Number.isFinite(visitId)) {
        io?.to(`visit_${visitId}`).emit('event', envelope);
      }
      const targets = payload.metadata.recipient_user_ids;
      if (Array.isArray(targets)) {
        for (const raw of targets) {
          const uid = Number(raw);
          if (Number.isFinite(uid)) {
            io?.to(`user_${uid}`).emit('event', envelope);
          }
        }
      }
    } catch (err) {
      logger.error({ err }, 'Gateway could not send a message event (dropped, not sent unmasked)');
    }
  });

  logger.info('✅ WebSocket gateway wired to EventBus');
};
