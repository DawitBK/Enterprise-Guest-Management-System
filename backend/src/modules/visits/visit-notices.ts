import { literal, Op } from 'sequelize';
import { Host, Notification, User, Visit, VisitAssignment } from '../../infrastructure/database/models';
import { NotificationDomainService } from '../notifications/notification.service';
import { logger } from '../../core/logger/logger';
import { formatBusinessDateTime } from '../../shared/time/office-timezone';

/**
 * In-app notices for the people a visit event concerns, other than the guest the booking events already told.
 *
 * Until these existed a host was told nothing: a guest booked, the request sat PENDING, and the host only knew by opening the dashboard
 * (the host SLA then escalated it three working hours later, to reception, which was not told either). A reassigned or rescheduled visit
 * reached the new host silently; a cancellation and a guest's arrival reached no host at all. Each function takes the visit id from the
 * event, the id of whoever caused it (they are never notified of their own act) and never throws: a failed notice must not fail the event.
 */

type Actor = number | null | undefined;

const notifier = () => new NotificationDomainService();

const hostUserIdOf = async (hostId: unknown): Promise<number | null> => {
  if (!hostId) return null;
  const host = await Host.findByPk(Number(hostId), { attributes: ['user_id'] });
  const userId = host ? Number((host as { user_id?: number }).user_id) : null;
  return userId && Number.isFinite(userId) ? userId : null;
};

const nameOf = async (userId: unknown): Promise<string> => {
  const user = await User.findByPk(Number(userId), { attributes: ['full_name'] });
  return String((user as { full_name?: string } | null)?.full_name ?? 'A guest');
};

const reference = (visit: Visit) => String((visit as { reference_number?: string }).reference_number || visit.id);
const startOf = (visit: Visit) => formatBusinessDateTime(visit.scheduled_start);

const safely = async (visitId: number, what: string, run: () => Promise<void>) => {
  try {
    await run();
  } catch (err) {
    logger.error({ err, visitId }, `Visit notice failed: ${what}`);
  }
};

const tell = async (userId: number | null, actor: Actor, title: string, message: string, type: string, visitId: number) => {
  if (!userId || (actor && Number(actor) === userId)) return;
  await notifier().createNotification(userId, title, message, type, { visit_id: visitId });
};

/** A guest (or reception, for a walk-in) booked a visit that waits for this host's decision. */
export async function noticeHostOfNewRequest(visitId: number, actor: Actor) {
  await safely(visitId, 'new request', async () => {
    const visit = await Visit.findByPk(visitId);
    // A visit that starts ESCALATED (VIP conflict) goes to reception, not to the host's approval queue.
    if (!visit || String(visit.status) !== 'PENDING') return;
    const hostUserId = await hostUserIdOf((visit as { assigned_host_id?: number }).assigned_host_id);
    const guest = await nameOf(visit.guest_id);
    await tell(
      hostUserId, actor,
      'New visit request',
      `${guest} asked to visit on ${startOf(visit)} (visit ${reference(visit)}). It is waiting for your decision.`,
      'VISIT_REQUESTED', visitId,
    );
  });
}

/** The visit was cancelled; the host who was going to receive the guest is told. */
export async function noticeHostOfCancellation(visitId: number, actor: Actor) {
  await safely(visitId, 'cancellation', async () => {
    const visit = await Visit.findByPk(visitId);
    if (!visit) return;
    const hostUserId = await hostUserIdOf((visit as { assigned_host_id?: number }).assigned_host_id);
    await tell(
      hostUserId, actor,
      'Visit cancelled',
      `Visit ${reference(visit)} on ${startOf(visit)} was cancelled. Your time slot is free again.`,
      'VISIT_CANCELLED_HOST', visitId,
    );
  });
}

/** The previous holder of the visit, when it moved to somebody else (reassigned, or rescheduled onto another host's slot). */
const previousHostUserId = async (visitId: number, currentHostId: unknown): Promise<number | null> => {
  const previous = await VisitAssignment.findOne({
    where: { visit_id: visitId, is_current: false },
    order: [['assigned_at', 'DESC'], ['id', 'DESC']],
  });
  const previousHostId = previous ? Number((previous as { host_id?: number }).host_id) : null;
  if (!previousHostId || previousHostId === Number(currentHostId)) return null;
  return hostUserIdOf(previousHostId);
};

/** Staff moved the visit to another time. The guest has to accept or decline the new time; the host who now holds it is told. */
export async function noticeOfReschedule(visitId: number, actor: Actor) {
  await safely(visitId, 'reschedule', async () => {
    const visit = await Visit.findByPk(visitId);
    if (!visit) return;
    const hostId = (visit as { assigned_host_id?: number }).assigned_host_id;
    await tell(
      Number(visit.guest_id), actor,
      'Visit rescheduled: please confirm',
      `Visit ${reference(visit)} was moved to ${startOf(visit)}. Open it and accept or decline the new time.`,
      'VISIT_RESCHEDULED', visitId,
    );
    await tell(
      await hostUserIdOf(hostId), actor,
      'Visit rescheduled to you',
      `Visit ${reference(visit)} is now on ${startOf(visit)}, waiting for the guest to confirm the new time.`,
      'VISIT_RESCHEDULED_HOST', visitId,
    );
    await tell(
      await previousHostUserId(visitId, hostId), actor,
      'Visit moved away from you',
      `Visit ${reference(visit)} was moved to another host's time.`,
      'VISIT_MOVED_AWAY', visitId,
    );
  });
}

/** Staff gave the visit to another host: the guest, the new host and the old host are told. */
export async function noticeOfReassignment(visitId: number, actor: Actor) {
  await safely(visitId, 'reassignment', async () => {
    const visit = await Visit.findByPk(visitId);
    if (!visit) return;
    const hostId = (visit as { assigned_host_id?: number }).assigned_host_id;
    await tell(
      Number(visit.guest_id), actor,
      'Your host changed',
      `Visit ${reference(visit)} has a new host. Open it to see the details and, if the time changed, accept or decline it.`,
      'VISIT_REASSIGNED', visitId,
    );
    await tell(
      await hostUserIdOf(hostId), actor,
      'Visit assigned to you',
      `Visit ${reference(visit)} on ${startOf(visit)} was assigned to you.`,
      'VISIT_ASSIGNED_HOST', visitId,
    );
    await tell(
      await previousHostUserId(visitId, hostId), actor,
      'Visit moved away from you',
      `Visit ${reference(visit)} was given to another host.`,
      'VISIT_MOVED_AWAY', visitId,
    );
  });
}

/** The guest accepted the new time: the visit is waiting for the host again. */
export async function noticeHostOfGuestAcceptance(visitId: number, actor: Actor) {
  await safely(visitId, 'guest acceptance', async () => {
    const visit = await Visit.findByPk(visitId);
    if (!visit || String(visit.status) !== 'PENDING') return;
    const guest = await nameOf(visit.guest_id);
    await tell(
      await hostUserIdOf((visit as { assigned_host_id?: number }).assigned_host_id), actor,
      'Guest accepted the new time',
      `${guest} accepted ${startOf(visit)} for visit ${reference(visit)}. It is waiting for your approval again.`,
      'VISIT_GUEST_ACCEPTED', visitId,
    );
  });
}

/**
 * The visit is complete (reception checked the guest out, the door recorded the exit, or staff closed it): the guest is told, with a way to rate it.
 * Until now only the door-exit path told them, and in words about "a UniFi event"; every other way a visit completes told the guest nothing.
 */
export async function noticeGuestOfCompletion(visitId: number, actor: Actor) {
  await safely(visitId, 'completion', async () => {
    const visit = await Visit.findByPk(visitId);
    // The event can arrive after the visit was reopened; only a visit that is complete now is announced.
    if (!visit || String(visit.status) !== 'COMPLETED') return;
    // COMPLETED is final, so a visit is announced once: an event delivered again (a retried outbox row) is not told a second time.
    const already = await Notification.count({
      where: { user_id: Number(visit.guest_id), type: 'VISIT_COMPLETED', [Op.and]: [literal(`metadata->>'visit_id' = '${Number(visitId)}'`)] },
    });
    if (already > 0) return;
    await tell(
      Number(visit.guest_id), actor,
      'Your visit is complete',
      `Thank you for visiting. Visit ${reference(visit)} (${startOf(visit)}) is complete. Open it to tell us how it went.`,
      'VISIT_COMPLETED', visitId,
    );
  });
}

/** The visit was closed because the guest did not arrive: the guest is told, and where to book again. */
export async function noticeGuestOfNoShow(visitId: number, actor: Actor) {
  await safely(visitId, 'no-show', async () => {
    const visit = await Visit.findByPk(visitId);
    if (!visit || String(visit.status) !== 'NO_SHOW') return;
    await tell(
      Number(visit.guest_id), actor,
      'Visit closed: you did not arrive',
      `Visit ${reference(visit)} (${startOf(visit)}) was closed because you did not arrive. Please book a new visit if you still need to come.`,
      'VISIT_NO_SHOW', visitId,
    );
  });
}

/** The guest has been checked in at reception or by the door: the host is told they are in the building. */
export async function noticeHostOfArrival(visitId: number, actor: Actor) {
  await safely(visitId, 'arrival', async () => {
    const visit = await Visit.findByPk(visitId);
    if (!visit) return;
    const guest = await nameOf(visit.guest_id);
    await tell(
      await hostUserIdOf((visit as { assigned_host_id?: number }).assigned_host_id), actor,
      'Your guest has arrived',
      `${guest} has checked in for visit ${reference(visit)}.`,
      'VISIT_ARRIVED', visitId,
    );
  });
}
