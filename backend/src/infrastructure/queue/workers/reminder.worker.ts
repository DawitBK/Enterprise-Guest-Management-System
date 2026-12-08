import { Job, Worker } from 'bullmq';
import { Visit, User, Host } from '../../database/models';
import { NotificationDomainService } from '../../../modules/notifications/notification.service';
import { redisClient } from '../../cache/redis.client';
import { sequelize } from '../../database/sequelize';
import { logger } from '../../../core/logger/logger';
import { formatBusinessTime } from '../../../shared/time/office-timezone';
import { QUEUE_NAMES } from '../queue';
import { trackJob } from './worker-observability';
import { EmailService } from '../../email/email.service';

import { registerWorker } from './registry';

if (redisClient) {
  try {
    const reminderWorker = new Worker(
      QUEUE_NAMES.VISIT_REMINDER,
      async (job: Job) => {
        await trackJob(QUEUE_NAMES.VISIT_REMINDER, job, () => processReminderJobData(job.data as any));
      },
      {
        connection: redisClient,
        concurrency: 5,
      }
    );

    registerWorker(reminderWorker);

    reminderWorker.on('completed', (job) => {
      logger.info({ jobId: job.id }, 'Reminder job completed');
    });

    reminderWorker.on('failed', (job, err) => {
      logger.error({ jobId: job?.id, err }, 'Reminder job failed');
    });
  } catch (err) {
    logger.error({ err }, 'Reminder worker failed to initialize');
  }
}

export async function processReminderJobData(data: any): Promise<void> {
  const { visitId, scheduledStart } = data as { visitId: number; scheduledStart?: string | Date };
  const visit = await Visit.findByPk(visitId, {
    include: [{ model: User, as: 'guest' }],
  });

  const v = visit as any;
  if (!v || !v.guest?.email) {
    logger.warn({ visitId }, 'Skipping reminder: Visit or guest email missing');
    return;
  }

  // The job is queued when the visit is approved and fires 15 minutes before the start it was approved for. By then the visit may have
  // been cancelled, declined, or moved to another time (which is approved afresh and queues its own reminder). The reminder used to go
  // out regardless, telling a guest whose visit was cancelled that their access code was ready.
  if (String(v.status) !== 'APPROVED') {
    logger.info({ visitId, status: v.status }, 'Skipping reminder: visit is no longer approved');
    return;
  }
  if (scheduledStart && new Date(scheduledStart).getTime() !== new Date(v.scheduled_start).getTime()) {
    logger.info({ visitId }, 'Skipping reminder: visit was moved to another time after this reminder was queued');
    return;
  }

  // The job is named a host reminder (the payload carries the host) but only the guest was ever written to.
  // The queue gives every job three attempts (30 s, then 60 s apart) and the guest e-mail below is what usually fails (SMTP down), so
  // this step runs again on each retry: the host got the same "Guest arriving soon" notice three times for one visit (seen 2026-12-07 on
  // visit 114 in the walk-through). One notice per visit and start time: a visit moved to a later time is a new start and gets its own.
  try {
    const hostRow = v.assigned_host_id ? await Host.findByPk(Number(v.assigned_host_id), { attributes: ['user_id'] }) : null;
    const hostUserId = hostRow ? Number((hostRow as any).user_id) : null;
    if (hostUserId) {
      const startIso = new Date(v.scheduled_start).toISOString();
      const [already]: any = await sequelize.query(
        `SELECT 1 FROM notifications
          WHERE user_id = :userId AND type = 'VISIT_REMINDER_HOST'
            AND metadata->>'visit_id' = :visitId AND metadata->>'scheduled_start' = :startIso
          LIMIT 1`,
        { replacements: { userId: hostUserId, visitId: String(visitId), startIso } },
      );
      if (already.length === 0) {
        await new NotificationDomainService().createNotification(
          hostUserId,
          'Guest arriving soon',
          `${v.guest.full_name ?? 'Your guest'} is due at ${formatBusinessTime(v.scheduled_start)} (visit ${v.reference_number ?? visitId}).`,
          'VISIT_REMINDER_HOST',
          { visit_id: visitId, scheduled_start: startIso },
        );
      }
    }
  } catch (err) {
    logger.warn({ err, visitId }, 'Reminder: could not notify the host');
  }

  const emailService = new EmailService();
  await emailService.send({
    to: v.guest.email,
    subject: 'Reminder: Your upcoming visit',
    html: emailService.renderVisitStatusEmail({
      guestName: v.guest.full_name,
      heading: 'Upcoming Visit Reminder',
      body: `This is a reminder for your scheduled visit today. Your access code is ready.`,
      qrCode: v.qr_code ?? undefined,
      validUntil: v.scheduled_end,
    }),
  });
}
