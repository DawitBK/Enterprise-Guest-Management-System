import { Op } from 'sequelize';
import { Visit } from '../../infrastructure/database/models';
import { logger } from '../../core/logger/logger';
import { VISIT_POLICY } from '../../config/visit-policy.config';
import {
  VISIT_STATUS_APPROVED,
  VISIT_STATUS_ESCALATED,
  VISIT_STATUS_EXPIRED,
  VISIT_STATUS_PENDING,
  VISIT_STATUS_REASSIGNED,
  VISIT_STATUS_REASSIGNED_RESCHEDULED,
  VISIT_STATUS_RESCHEDULED,
} from '../../core/status/status-catalog';
import { processSlaEnforcementJob } from '../../infrastructure/queue/workers/sla.processor';
import { processNoShowJob } from '../../infrastructure/queue/workers/noshow.processor';
import { VisitService } from './visit.service';
import { NotificationDomainService } from '../notifications/notification.service';

/**
 * The safety net under every timed rule of the visit lifecycle.
 *
 * Three rules are timed: a host who does not answer within the SLA escalates the visit to reception; an approved visit nobody checks in
 * for becomes a no-show; a visit whose time has gone by without an outcome expires. Each is normally a delayed queue job. They were not
 * dependable on their own:
 *  - the host-SLA job was queued with no due date, so it ran seconds after booking, saw the deadline in the future and was never run again
 *    (checked 2026-12-06 on the dev copy: 16 visits still PENDING, the oldest from April, none ever escalated);
 *  - nothing queued the visit-expiry job at all, so unanswered requests, and the time slots they held, stayed open forever;
 *  - any queued job is lost with its Redis, or with a restart at the wrong moment.
 * The sweeper looks at the visits themselves, on a timer, and applies the same rules through the same code (processSlaEnforcementJob,
 * processNoShowJob, VisitService.processStatusChange), so a job that did run and a sweep that found the visit later do the same thing and
 * the second one finds nothing to do. Bounded per run, so a backlog is worked off over several runs rather than in one burst.
 */

const SYSTEM_ACTOR = { id: 0, roles: ['super_admin'] as string[] };

/** Statuses that are still waiting for somebody's decision or a new time; once their time has passed they close as EXPIRED. */
const EXPIRABLE_STATUSES = [
  VISIT_STATUS_PENDING,
  VISIT_STATUS_RESCHEDULED,
  VISIT_STATUS_REASSIGNED,
  VISIT_STATUS_REASSIGNED_RESCHEDULED,
  VISIT_STATUS_ESCALATED,
] as const;

export const SWEEP_BATCH_LIMIT = 100;

export type SweepResult = { slaEscalated: number; noShows: number; expired: number; failed: number };

export class VisitLifecycleSweeper {
  private readonly visitService = new VisitService();

  public async run(limit: number = SWEEP_BATCH_LIMIT, now: Date = new Date()): Promise<SweepResult> {
    const result: SweepResult = { slaEscalated: 0, noShows: 0, expired: 0, failed: 0 };

    // 1. Expire what is over. Done first so rule 2 never escalates a visit whose time has already gone by.
    const ended = await Visit.findAll({
      attributes: ['id', 'guest_id'],
      where: { status: { [Op.in]: [...EXPIRABLE_STATUSES] }, scheduled_end: { [Op.lt]: now } },
      order: [['scheduled_end', 'ASC']],
      limit,
    });
    for (const visit of ended) {
      const visitId = Number(visit.id);
      try {
        await this.visitService.processStatusChange(visitId, SYSTEM_ACTOR, VISIT_STATUS_EXPIRED);
        result.expired += 1;
        await this.tellGuestItExpired(visitId, Number(visit.guest_id));
      } catch (err) {
        result.failed += 1;
        logger.error({ err, visitId }, 'Lifecycle sweeper: could not expire visit');
      }
    }

    // 2. Host did not answer in time and the visit is still ahead of us.
    const overdue = await Visit.findAll({
      attributes: ['id'],
      where: { status: VISIT_STATUS_PENDING, sla_deadline_at: { [Op.lte]: now }, scheduled_end: { [Op.gte]: now } },
      order: [['sla_deadline_at', 'ASC']],
      limit,
    });
    for (const visit of overdue) {
      const visitId = Number(visit.id);
      try {
        await processSlaEnforcementJob(visitId);
        result.slaEscalated += 1;
      } catch (err) {
        result.failed += 1;
        logger.error({ err, visitId }, 'Lifecycle sweeper: host SLA escalation failed');
      }
    }

    // 3. Approved, never checked in, past the point where the no-show job would have run.
    const noShowBefore = new Date(now.getTime() - VISIT_POLICY.NO_SHOW_CHECK_DELAY_MINUTES * 60 * 1000);
    // Only visits the processor would act on (its own grace deadline passed), or the fallback it uses when there is none. Otherwise the
    // same stuck rows fill every batch and starve the ones behind them.
    const noGraceFallback = new Date(now.getTime() - VISIT_POLICY.NO_SHOW_WINDOW_HOURS * 60 * 60 * 1000);
    const missed = await Visit.findAll({
      attributes: ['id'],
      where: {
        status: VISIT_STATUS_APPROVED,
        scheduled_start: { [Op.lte]: noShowBefore },
        [Op.or]: [
          { grace_deadline_at: { [Op.lte]: now } },
          { grace_deadline_at: null, scheduled_end: { [Op.lte]: noGraceFallback } },
        ],
      },
      order: [['scheduled_start', 'ASC']],
      limit,
    });
    for (const visit of missed) {
      const visitId = Number(visit.id);
      try {
        await processNoShowJob(visitId);
        result.noShows += 1;
      } catch (err) {
        result.failed += 1;
        logger.error({ err, visitId }, 'Lifecycle sweeper: no-show processing failed');
      }
    }

    if (result.expired || result.slaEscalated || result.noShows || result.failed) {
      logger.info({ ...result }, 'Lifecycle sweeper: visits handled');
    }
    return result;
  }

  private async tellGuestItExpired(visitId: number, guestId: number) {
    try {
      await new NotificationDomainService().createNotification(
        guestId,
        'Visit request expired',
        `Visit #${visitId} was not settled before its time and has been closed. Please book a new visit if you still need to come.`,
        'VISIT_EXPIRED',
        { visit_id: visitId },
      );
    } catch (err) {
      logger.warn({ err, visitId }, 'Lifecycle sweeper: could not notify the guest of the expiry');
    }
  }
}
