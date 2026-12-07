/**
 * The timed rules of the visit lifecycle and the notices to hosts and reception, on the real test database.
 *
 * What was wrong (found 2026-12-06 in a real-browser walk and then in the data):
 *  - the host-SLA job was queued with no due date, ran seconds after booking, skipped and never ran again, so no unanswered visit ever
 *    escalated (the dev copy had 16 visits PENDING since April); nothing queued the expiry job, so unanswered requests and their time
 *    slots stayed open forever; a lost job was never made up. VisitLifecycleSweeper now applies the three rules to the visits themselves.
 *  - a host was told nothing when a guest booked, when a visit was given or moved to them, when it was cancelled or when the guest arrived;
 *    reception was not told when the SLA escalated a visit to it; the reminder went out for cancelled or moved visits.
 * Rows are created here and removed by tag (a clean CI database has none). The sweeper runs with a large limit so older rows left in a
 * developer's database cannot fill its batch before these are reached.
 */
import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';
import { sequelize } from '../infrastructure/database/sequelize';
import { VisitLifecycleSweeper } from '../modules/visits/visit-lifecycle.sweeper';
import {
  noticeHostOfArrival,
  noticeHostOfCancellation,
  noticeHostOfGuestAcceptance,
  noticeHostOfNewRequest,
  noticeOfReassignment,
  noticeOfReschedule,
} from '../modules/visits/visit-notices';
import { NotificationDomainService } from '../modules/notifications/notification.service';
import { processReminderJobData } from '../infrastructure/queue/workers/reminder.worker';
import { EmailService } from '../infrastructure/email/email.service';
import { VisitCommandService } from '../modules/visits/visit.command.service';
import { logAudit } from '../shared/services/audit.service';

const TAG = 'LIFE-TEST';
const mail = (n: string) => (n === 'platformReception' ? PA_EMAIL : `${TAG.toLowerCase()}-${n}@examplecorp.example`);
const PA_EMAIL = 'pa-life0000000000000000000000000bb@platform.invalid';
const ids: Record<string, number> = {};
const hostIds: Record<string, number> = {};
let officeId = 0;
let departmentId = 0;
let seq = 0;
const HOUR = 3600 * 1000;

const one = async (sql: string, replacements: Record<string, unknown> = {}) => {
  const [rows]: any = await sequelize.query(sql, { replacements });
  return Number(rows[0].id);
};
const makeUser = async (key: string, role: string, withOffice: boolean) => {
  ids[key] = await one(
    `INSERT INTO users (full_name, email, password_hash, status, office_id, created_at, updated_at) VALUES (:name, :mail, 'x', 'ACTIVE', :office, NOW(), NOW()) RETURNING id`,
    { name: `${TAG} ${key}`, mail: mail(key), office: withOffice ? officeId : null },
  );
  await sequelize.query(`INSERT INTO user_roles (user_id, role_id) SELECT :id, id FROM roles WHERE name = :role`, { replacements: { id: ids[key], role } });
};
const makeHost = async (key: string) => {
  hostIds[key] = await one(`INSERT INTO hosts (user_id, office_id, department_id) VALUES (:u, :o, :d) RETURNING id`, { u: ids[key], o: officeId, d: departmentId });
};

type VisitSpec = { status: string; start: number; end: number; host?: string; sla?: number | null; grace?: number | null };
/** start / end / sla / grace are offsets from now in hours. */
const makeVisit = async (spec: VisitSpec) => {
  const at = (h: number) => new Date(Date.now() + h * HOUR);
  const host = spec.host ?? 'host';
  const slotId = await one(
    `INSERT INTO time_slots (host_id, office_id, start_time, end_time, is_booked, slot_state) VALUES (:h, :o, :s, :e, true, 'BOOKED') RETURNING id`,
    { h: hostIds[host], o: officeId, s: at(spec.start), e: at(spec.end) },
  );
  const id = await one(
    `INSERT INTO visits (guest_id, department_id, office_id, assigned_host_id, time_slot_id, reference_number, status, scheduled_start, scheduled_end, sla_deadline_at, grace_deadline_at, created_at, updated_at)
     VALUES (:g, :d, :o, :h, :slot, :ref, :status, :s, :e, :sla, :grace, NOW(), NOW()) RETURNING id`,
    {
      g: ids.guest, d: departmentId, o: officeId, h: hostIds[host], slot: slotId, ref: `${TAG}-${++seq}-${Date.now()}`, status: spec.status,
      s: at(spec.start), e: at(spec.end),
      sla: spec.sla === undefined || spec.sla === null ? null : at(spec.sla),
      grace: spec.grace === undefined || spec.grace === null ? null : at(spec.grace),
    },
  );
  await sequelize.query(`INSERT INTO visit_assignments (visit_id, host_id, assigned_at, assignment_reason, is_current) VALUES (:v, :h, NOW(), 'initial', true)`, { replacements: { v: id, h: hostIds[host] } });
  return { id, slotId };
};
const row = async (id: number) => {
  const [[r]]: any = await sequelize.query(`SELECT status, assigned_host_id FROM visits WHERE id = :id`, { replacements: { id } });
  return r;
};
const slot = async (id: number) => {
  const [[r]]: any = await sequelize.query(`SELECT is_booked, slot_state FROM time_slots WHERE id = :id`, { replacements: { id } });
  return r;
};
const notices = async (key: string, type?: string) => {
  const [rows]: any = await sequelize.query(
    `SELECT type, message, metadata FROM notifications WHERE user_id = :u ${type ? 'AND type = :t' : ''} ORDER BY id`,
    { replacements: { u: ids[key], t: type } },
  );
  return rows as { type: string; message: string; metadata: any }[];
};
const clearNotices = () => sequelize.query(`DELETE FROM notifications WHERE user_id IN (SELECT id FROM users WHERE email LIKE '${TAG.toLowerCase()}-%@examplecorp.example' OR email = '${PA_EMAIL}')`);

const cleanup = async () => {
  await sequelize.transaction(async (t) => {
    await sequelize.query(`SET LOCAL gms.platform_vault = 'unlocked'`, { transaction: t });
    const q = (sql: string) => sequelize.query(sql, { transaction: t });
    const users = `(SELECT id FROM users WHERE email LIKE '${TAG.toLowerCase()}-%@examplecorp.example' OR email = '${PA_EMAIL}')`;
    const visits = `(SELECT id FROM visits WHERE reference_number LIKE '${TAG}-%')`;
    await q(`DELETE FROM outbox_events WHERE aggregate_type = 'Visit' AND aggregate_id IN (SELECT id::text FROM visits WHERE reference_number LIKE '${TAG}-%')`);
    await q(`DELETE FROM approvals WHERE visit_id IN ${visits}`);
    await q(`DELETE FROM visit_assignments WHERE visit_id IN ${visits}`);
    await q(`DELETE FROM notifications WHERE user_id IN ${users}`);
    await q(`DELETE FROM audit_logs WHERE user_id IN ${users}`);
    await q(`DELETE FROM visits WHERE reference_number LIKE '${TAG}-%'`);
    await q(`DELETE FROM time_slots WHERE office_id IN (SELECT id FROM offices WHERE name = '${TAG} office')`);
    await q(`DELETE FROM hosts WHERE user_id IN ${users}`);
    await q(`DELETE FROM user_roles WHERE user_id IN ${users}`);
    await q(`DELETE FROM users WHERE email LIKE '${TAG.toLowerCase()}-%@examplecorp.example' OR email = '${PA_EMAIL}'`);
    await q(`DELETE FROM offices WHERE name = '${TAG} office'`);
    await q(`DELETE FROM departments WHERE name = '${TAG} department'`);
  });
};

describe('visit lifecycle sweeper and notices on the real database', () => {
  beforeAll(async () => {
    await sequelize.authenticate();
    await cleanup();
    // Delivery (e-mail / push) is not under test; the in-app rows are.
    jest.spyOn(NotificationDomainService.prototype as any, 'dispatchDelivery').mockResolvedValue(undefined);
    jest.spyOn(NotificationDomainService.prototype as any, 'dispatchPush').mockResolvedValue(undefined);
    officeId = await one(`INSERT INTO offices (name) VALUES ('${TAG} office') RETURNING id`);
    departmentId = await one(`INSERT INTO departments (name) VALUES ('${TAG} department') RETURNING id`);
    await makeUser('guest', 'guest', false);
    await makeUser('host', 'host', true);
    await makeUser('otherHost', 'host', true);
    await makeUser('reception', 'reception', true);
    await makeUser('superReception', 'super_reception', false);
    await makeUser('platformReception', 'reception', true); // the platform account: holds a role, is never told anything
    await makeUser('inactiveReception', 'reception', true);
    await sequelize.query(`UPDATE users SET status = 'INACTIVE' WHERE id = :id`, { replacements: { id: ids.inactiveReception } });
    await makeHost('host');
    await makeHost('otherHost');
  }, 60000);

  afterAll(async () => {
    await cleanup();
    jest.restoreAllMocks();
  }, 60000);

  describe('VisitLifecycleSweeper', () => {
    it('escalates a pending visit whose host missed the SLA, and tells the host AND reception', async () => {
      await clearNotices();
      const { id } = await makeVisit({ status: 'PENDING', start: 24, end: 25, sla: -1 });
      await new VisitLifecycleSweeper().run(1000);

      expect((await row(id)).status).toBe('ESCALATED');
      expect((await notices('host', 'SLA_ESCALATED')).some((n) => n.metadata?.visit_id === id)).toBe(true);
      expect((await notices('reception', 'SLA_ESCALATED_RECEPTION')).some((n) => n.metadata?.visit_id === id)).toBe(true);
      expect((await notices('superReception', 'SLA_ESCALATED_RECEPTION')).some((n) => n.metadata?.visit_id === id)).toBe(true);
      // Never the platform administrator, never an account that is switched off.
      expect(await notices('platformReception')).toHaveLength(0);
      expect(await notices('inactiveReception')).toHaveLength(0);
    });

    it('leaves a pending visit alone while its deadline is still ahead', async () => {
      const { id } = await makeVisit({ status: 'PENDING', start: 24, end: 25, sla: 2 });
      await new VisitLifecycleSweeper().run(1000);
      expect((await row(id)).status).toBe('PENDING');
    });

    it('expires a pending visit whose time has gone by, frees its time slot and tells the guest', async () => {
      await clearNotices();
      const { id, slotId } = await makeVisit({ status: 'PENDING', start: -5, end: -4, sla: -6 });
      await new VisitLifecycleSweeper().run(1000);

      expect((await row(id)).status).toBe('EXPIRED'); // not ESCALATED: its time is over, so rule 2 never applies to it
      const freed = await slot(slotId);
      expect(freed.is_booked).toBe(false);
      expect(freed.slot_state).toBe('AVAILABLE');
      expect((await notices('guest', 'VISIT_EXPIRED')).some((n) => n.metadata?.visit_id === id)).toBe(true);
    });

    it('also closes an escalated visit and a rescheduled visit whose time has gone by', async () => {
      const a = await makeVisit({ status: 'ESCALATED', start: -5, end: -4 });
      const b = await makeVisit({ status: 'RESCHEDULED', start: -5, end: -4 });
      await new VisitLifecycleSweeper().run(1000);
      expect((await row(a.id)).status).toBe('EXPIRED');
      expect((await row(b.id)).status).toBe('EXPIRED');
    });

    it('marks an approved visit nobody checked in for as a no-show and tells the host', async () => {
      await clearNotices();
      const { id } = await makeVisit({ status: 'APPROVED', start: -2, end: -1, grace: -1.75 });
      await new VisitLifecycleSweeper().run(1000);

      expect((await row(id)).status).toBe('NO_SHOW');
      expect((await notices('host', 'NO_SHOW')).some((n) => n.metadata?.visit_id === id)).toBe(true);
    });

    it('does not touch an approved visit that is still ahead, nor one checked in', async () => {
      const future = await makeVisit({ status: 'APPROVED', start: 3, end: 4, grace: 3.25 });
      const inside = await makeVisit({ status: 'CHECKED_IN', start: -2, end: -1 });
      await new VisitLifecycleSweeper().run(1000);
      expect((await row(future.id)).status).toBe('APPROVED');
      expect((await row(inside.id)).status).toBe('CHECKED_IN');
    });

    it('a second sweep finds nothing left to do for the visits above', async () => {
      const before = await sequelize.query(`SELECT id, status FROM visits WHERE reference_number LIKE '${TAG}-%' ORDER BY id`);
      await new VisitLifecycleSweeper().run(1000);
      const after = await sequelize.query(`SELECT id, status FROM visits WHERE reference_number LIKE '${TAG}-%' ORDER BY id`);
      expect(after[0]).toEqual(before[0]);
    });
  });

  describe('notices', () => {
    it('tells the host of a new pending request, never the person who made it, never for an escalated visit', async () => {
      await clearNotices();
      const pending = await makeVisit({ status: 'PENDING', start: 24, end: 25, sla: 2 });
      await noticeHostOfNewRequest(pending.id, ids.guest);
      const told = await notices('host', 'VISIT_REQUESTED');
      expect(told).toHaveLength(1);
      expect(told[0].metadata.visit_id).toBe(pending.id);
      expect(told[0].message).toContain('waiting for your decision');

      await clearNotices();
      await noticeHostOfNewRequest(pending.id, ids.host); // the host booked it themselves
      expect(await notices('host')).toHaveLength(0);

      const escalated = await makeVisit({ status: 'ESCALATED', start: 24, end: 25 });
      await noticeHostOfNewRequest(escalated.id, ids.guest);
      expect(await notices('host')).toHaveLength(0);
    });

    it('tells the guest, the new host and the old host when a visit is given to another host', async () => {
      await clearNotices();
      const { id } = await makeVisit({ status: 'PENDING', start: 24, end: 25, sla: 2 });
      await sequelize.query(`UPDATE visit_assignments SET is_current = false WHERE visit_id = :id`, { replacements: { id } });
      await sequelize.query(`INSERT INTO visit_assignments (visit_id, host_id, assigned_at, assignment_reason, is_current) VALUES (:v, :h, NOW(), 'moved', true)`, { replacements: { v: id, h: hostIds.otherHost } });
      await sequelize.query(`UPDATE visits SET assigned_host_id = :h WHERE id = :id`, { replacements: { h: hostIds.otherHost, id } });

      await noticeOfReassignment(id, ids.reception);
      expect((await notices('guest', 'VISIT_REASSIGNED')).length).toBe(1);
      expect((await notices('otherHost', 'VISIT_ASSIGNED_HOST')).length).toBe(1);
      expect((await notices('host', 'VISIT_MOVED_AWAY')).length).toBe(1);
      expect(await notices('reception')).toHaveLength(0); // the actor is not told of their own act
    });

    it('asks the guest to confirm a reschedule, and tells the host when the guest accepts', async () => {
      await clearNotices();
      const { id } = await makeVisit({ status: 'RESCHEDULED', start: 24, end: 25 });
      await noticeOfReschedule(id, ids.host);
      expect((await notices('guest', 'VISIT_RESCHEDULED'))[0].message).toContain('accept or decline');

      await sequelize.query(`UPDATE visits SET status = 'PENDING' WHERE id = :id`, { replacements: { id } });
      await noticeHostOfGuestAcceptance(id, ids.guest);
      expect((await notices('host', 'VISIT_GUEST_ACCEPTED')).length).toBe(1);
    });

    it('tells the host of a cancellation and of the guest arriving', async () => {
      await clearNotices();
      const { id } = await makeVisit({ status: 'CANCELLED', start: 24, end: 25 });
      await noticeHostOfCancellation(id, ids.guest);
      expect((await notices('host', 'VISIT_CANCELLED_HOST')).length).toBe(1);
      await noticeHostOfArrival(id, 0);
      expect((await notices('host', 'VISIT_ARRIVED')).length).toBe(1);
    });
  });

  describe('the host-response clock', () => {
    const slaJobs = async (visitId: number) => {
      const [rows]: any = await sequelize.query(
        `SELECT available_at FROM outbox_events WHERE job_name = 'HostSlaCheck' AND aggregate_id = :v ORDER BY id`,
        { replacements: { v: String(visitId) } },
      );
      return rows.map((r: { available_at: string }) => new Date(r.available_at).getTime());
    };

    it('queues the host SLA check for the deadline, not for the moment of booking', async () => {
      const slotId = await one(
        `INSERT INTO time_slots (host_id, office_id, start_time, end_time, is_booked, slot_state) VALUES (:h, :o, :s, :e, false, 'AVAILABLE') RETURNING id`,
        { h: hostIds.host, o: officeId, s: new Date(Date.now() + 48 * HOUR), e: new Date(Date.now() + 49 * HOUR) },
      );
      const created: any = await new VisitCommandService().createVisit(
        ids.guest,
        { office_id: officeId, department_id: departmentId, time_slot_id: slotId, host_id: hostIds.host, purpose: `${TAG} booking` },
        ['guest'],
      );
      const visitId = Number(created.id);
      await sequelize.query(`UPDATE visits SET reference_number = :r WHERE id = :id`, { replacements: { r: `${TAG}-booked-${Date.now()}`, id: visitId } });

      const [[v]]: any = await sequelize.query(`SELECT sla_deadline_at FROM visits WHERE id = :id`, { replacements: { id: visitId } });
      const deadline = new Date(v.sla_deadline_at).getTime();
      expect(deadline).toBeGreaterThan(Date.now() + 10 * 60 * 1000);
      const jobs = await slaJobs(visitId);
      expect(jobs).toHaveLength(1);
      expect(jobs[0]).toBe(deadline);
    });

    it('starts the clock again when the guest accepts a new time (the visit is back with the host)', async () => {
      const { id } = await makeVisit({ status: 'RESCHEDULED', start: 24, end: 25, sla: -3 });
      await sequelize.query(`UPDATE visits SET guest_decision_status = 'PENDING_GUEST' WHERE id = :id`, { replacements: { id } });
      await new VisitCommandService().processGuestDecision(id, ids.guest, 'ACCEPTED' as any);

      const [[v]]: any = await sequelize.query(`SELECT status, sla_deadline_at FROM visits WHERE id = :id`, { replacements: { id } });
      expect(v.status).toBe('PENDING');
      const deadline = new Date(v.sla_deadline_at).getTime();
      expect(deadline).toBeGreaterThan(Date.now() + 10 * 60 * 1000);
      expect(await slaJobs(id)).toEqual([deadline]);
    });
  });

  describe('visit reminder', () => {
    const send = jest.spyOn(EmailService.prototype as any, 'send');
    const remind = async (id: number, startOffsetHours: number) => {
      const [[r]]: any = await sequelize.query(`SELECT scheduled_start FROM visits WHERE id = :id`, { replacements: { id } });
      void startOffsetHours;
      await processReminderJobData({ visitId: id, scheduledStart: r.scheduled_start });
    };

    it('reminds the guest by e-mail and the host in-app for an approved visit', async () => {
      await clearNotices();
      send.mockReset().mockResolvedValue(undefined as never);
      const { id } = await makeVisit({ status: 'APPROVED', start: 1, end: 2, grace: 1.25 });
      await remind(id, 1);
      expect(send).toHaveBeenCalledTimes(1);
      expect((await notices('host', 'VISIT_REMINDER_HOST')).length).toBe(1);
    });

    it('tells the host once when the guest e-mail fails and the queue retries the job (3 attempts), but still retries the e-mail', async () => {
      await clearNotices();
      const { id } = await makeVisit({ status: 'APPROVED', start: 1, end: 2, grace: 1.25 });
      // attempts 1 and 2: the mail server is down; attempt 3: it answers. The host step used to run again on every attempt.
      send.mockReset().mockRejectedValueOnce(new Error('SMTP down') as never).mockRejectedValueOnce(new Error('SMTP down') as never).mockResolvedValue(undefined as never);
      await expect(remind(id, 1)).rejects.toThrow('SMTP down');
      await expect(remind(id, 1)).rejects.toThrow('SMTP down');
      await remind(id, 1);
      expect(send).toHaveBeenCalledTimes(3);
      expect((await notices('host', 'VISIT_REMINDER_HOST')).length).toBe(1);
    });

    it('a visit moved to a later time is a new arrival and gets its own host notice', async () => {
      await clearNotices();
      send.mockReset().mockResolvedValue(undefined as never);
      const { id } = await makeVisit({ status: 'APPROVED', start: 1, end: 2, grace: 1.25 });
      await remind(id, 1);
      await sequelize.query(
        `UPDATE visits SET scheduled_start = scheduled_start + interval '3 hours', scheduled_end = scheduled_end + interval '3 hours' WHERE id = :id`,
        { replacements: { id } },
      );
      await remind(id, 4);
      expect((await notices('host', 'VISIT_REMINDER_HOST')).length).toBe(2);
    });

    it('sends nothing for a visit that was cancelled, or moved to another time, since the reminder was queued', async () => {
      await clearNotices();
      send.mockReset().mockResolvedValue(undefined as never);
      const cancelled = await makeVisit({ status: 'CANCELLED', start: 1, end: 2 });
      await remind(cancelled.id, 1);

      const moved = await makeVisit({ status: 'APPROVED', start: 1, end: 2, grace: 1.25 });
      await processReminderJobData({ visitId: moved.id, scheduledStart: new Date(Date.now() + 10 * HOUR) });

      expect(send).not.toHaveBeenCalled();
      expect(await notices('host')).toHaveLength(0);
    });
  });

  describe('acts of the system itself are audited', () => {
    // logAudit does nothing under NODE_ENV=test, which is how a system actor (id 0, no such user) broke the audit foreign key and made
    // every no-show and expiry roll back without a single test noticing. It is switched on here for these calls only.
    it('records an act of the system actor with no user instead of failing the foreign key', async () => {
      const previous = process.env.NODE_ENV;
      process.env.NODE_ENV = 'development';
      const entityId = `${TAG}-system-${Date.now()}`;
      try {
        await logAudit(0, 'VISIT_EXPIRED', 'Visit', entityId, null, { previous_status: 'PENDING' });
        await logAudit(ids.host, 'VISIT_APPROVED', 'Visit', entityId);
      } finally {
        process.env.NODE_ENV = previous;
      }
      const [rows]: any = await sequelize.query('SELECT action, user_id FROM audit_logs WHERE entity_id = :e ORDER BY id', { replacements: { e: entityId } });
      await sequelize.query('DELETE FROM audit_logs WHERE entity_id = :e', { replacements: { e: entityId } });
      expect(rows.map((r: any) => [r.action, r.user_id === null ? null : Number(r.user_id)])).toEqual([
        ['VISIT_EXPIRED', null],
        ['VISIT_APPROVED', ids.host],
      ]);
    });
  });
});
