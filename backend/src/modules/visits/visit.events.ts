import { EventBus } from '../../infrastructure/events/eventBus';
import { EventTypes } from '../../infrastructure/events/eventTypes';
import { logger } from '../../core/logger/logger';
import { NotificationDomainService } from '../notifications/notification.service';
import { VisitRepository } from './visit.repository';
import { formatBusinessDateTime } from '../../shared/time/office-timezone';
import {
  noticeGuestOfCompletion,
  noticeGuestOfNoShow,
  noticeHostOfArrival,
  noticeHostOfCancellation,
  noticeHostOfGuestAcceptance,
  noticeHostOfNewRequest,
  noticeOfReassignment,
  noticeOfReschedule,
} from './visit-notices';

/**
 * Visits Module Events
 * Handles decoupled side-effects for the booking lifecycle.
 */

const notificationService = new NotificationDomainService();
const visitRepository = new VisitRepository();

EventBus.subscribe(EventTypes.VISIT_CREATED, async (payload) => {
  const visitId = Number(payload.metadata.entity_id);
  logger.info({ visitId }, 'VisitEvent: New booking detected. Pulse dispatched to Notification and Email queues.');
  
  try {
    const visit = await visitRepository.findById(visitId);
    if (visit) {
      await notificationService.createNotification(
        Number(visit.guest_id),
        'Visit Scheduled',
        `Your visit #${visit.reference_number || visit.id} has been scheduled for ${formatBusinessDateTime(visit.scheduled_start)}.`,
        'VISIT_CREATED',
        { visit_id: visit.id }
      );
    }
  } catch (err) {
    logger.error({ err, visitId }, 'VisitEvent: Failed to create creation notification');
  }
});

EventBus.subscribe(EventTypes.VISIT_APPROVED, async (payload) => {
  const visitId = Number(payload.metadata.entity_id);
  logger.info({ visitId }, 'VisitEvent: Booking approved. QR code is now active for reception check-in.');

  try {
    const visit = await visitRepository.findById(visitId);
    if (visit) {
      await notificationService.createNotification(
        Number(visit.guest_id),
        'Visit Approved',
        `Great news! Your visit #${visit.reference_number || visit.id} has been approved.`,
        'VISIT_APPROVED',
        { visit_id: visit.id }
      );
    }
  } catch (err) {
    logger.error({ err, visitId }, 'VisitEvent: Failed to create approval notification');
  }
});

EventBus.subscribe(EventTypes.VISIT_CANCELLED, async (payload) => {
  const visitId = Number(payload.metadata.entity_id);
  logger.info({ visitId }, 'VisitEvent: Booking cancelled. Time slot released back to availability pool.');

  try {
    const visit = await visitRepository.findById(visitId);
    if (visit) {
      await notificationService.createNotification(
        Number(visit.guest_id),
        'Visit Cancelled',
        `Your visit #${visit.reference_number || visit.id} has been cancelled.`,
        'VISIT_CANCELLED',
        { visit_id: visit.id }
      );
    }
  } catch (err) {
    logger.error({ err, visitId }, 'VisitEvent: Failed to create cancellation notification');
  }
});

// The people other than the guest (see visit-notices.ts for why each of these exists).
const eventVisit = (payload: { metadata: { entity_id: unknown; actor_id?: unknown } }) => ({
  visitId: Number(payload.metadata.entity_id),
  actor: payload.metadata.actor_id ? Number(payload.metadata.actor_id) : null,
});

EventBus.subscribe(EventTypes.VISIT_CREATED, async (payload) => {
  const { visitId, actor } = eventVisit(payload);
  await noticeHostOfNewRequest(visitId, actor);
});

EventBus.subscribe(EventTypes.VISIT_CANCELLED, async (payload) => {
  const { visitId, actor } = eventVisit(payload);
  await noticeHostOfCancellation(visitId, actor);
});

EventBus.subscribe(EventTypes.VISIT_RESCHEDULED, async (payload) => {
  const { visitId, actor } = eventVisit(payload);
  await noticeOfReschedule(visitId, actor);
});

EventBus.subscribe(EventTypes.VISIT_REASSIGNED, async (payload) => {
  const { visitId, actor } = eventVisit(payload);
  await noticeOfReassignment(visitId, actor);
});

EventBus.subscribe(EventTypes.VISIT_GUEST_DECISION, async (payload) => {
  const { visitId, actor } = eventVisit(payload);
  await noticeHostOfGuestAcceptance(visitId, actor);
});

EventBus.subscribe(EventTypes.VISIT_CHECKED_IN, async (payload) => {
  const { visitId, actor } = eventVisit(payload);
  await noticeHostOfArrival(visitId, actor);
});

// The guest is told when their visit is complete or was closed as a no-show, however that happened (check-out, door exit, staff, the sweeper).
EventBus.subscribe(EventTypes.VISIT_COMPLETED, async (payload) => {
  const { visitId, actor } = eventVisit(payload);
  await noticeGuestOfCompletion(visitId, actor);
});

EventBus.subscribe(EventTypes.VISIT_NO_SHOW, async (payload) => {
  const { visitId, actor } = eventVisit(payload);
  await noticeGuestOfNoShow(visitId, actor);
});
