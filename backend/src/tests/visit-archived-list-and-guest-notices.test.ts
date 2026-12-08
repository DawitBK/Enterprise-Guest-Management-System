/**
 * Two gaps found in the 2026-12-07 feature audit, closed 2026-12-08, on the real test database:
 *
 *  1. Archiving a visit hid it from every list and there was no screen to bring it back (the restore endpoint existed with nothing to call it).
 *     `GET /visits?archived=true` now lists the archived visits: administrators only (a guest, host or receptionist is refused, not quietly given
 *     the live list), limited to an office administrator's own office, searchable, and each row says when it was archived. Restoring puts it back
 *     in the live list and takes it out of the archived one.
 *  2. A guest was never told their visit was complete. (The one notice that existed was written only when the door controller reported the exit,
 *     so a visit completed at reception or by the sweeper said nothing, and a door exit could be reported twice.) The guest is now told once,
 *     for any route to COMPLETED, and once when the visit is closed as a no-show.
 *
 * Rows are created here and removed by tag (a clean CI database has none).
 */
import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';
import fs from 'fs';
import path from 'path';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import app from '../app';
import { appConfig } from '../config/app.config';
import { sequelize } from '../infrastructure/database/sequelize';
import { EventBus } from '../infrastructure/events/eventBus';
import { NotificationDomainService } from '../modules/notifications/notification.service';
import { VisitService } from '../modules/visits/visit.service';
import '../modules/visits/visit.events';

const TAG = 'ARCHLIST';
const mail = (n: string) => `${TAG.toLowerCase()}-${n}@examplecorp.example`;
const ids: Record<string, number> = {};
const HOUR = 3600 * 1000;
const token = (payload: { id: number; roles: string[]; office_id?: number }) => jwt.sign(payload, appConfig.jwt.secret as string);

const one = async (sql: string, replacements: Record<string, unknown> = {}) => {
  const [rows]: any = await sequelize.query(sql, { replacements });
  return Number(rows[0].id);
};
const makeUser = (key: string, name: string, officeKey?: string) =>
  one(
    `INSERT INTO users (full_name, email, password_hash, status, office_id, created_at, updated_at) VALUES (:name, :mail, 'x', 'ACTIVE', :office, NOW(), NOW()) RETURNING id`,
    { name, mail: mail(key), office: officeKey ? ids[officeKey] : null },
  ).then((id) => {
    ids[key] = id;
  });
const makeVisit = async (key: string, o: { status: string; guest: string; office: string; department: string; startH: number }) => {
  const at = (h: number) => new Date(Date.now() + h * HOUR);
  ids[key] = await one(
    `INSERT INTO visits (guest_id, department_id, office_id, reference_number, status, scheduled_start, scheduled_end, created_at, updated_at)
     VALUES (:g, :d, :o, :ref, :status, :s, :e, NOW(), NOW()) RETURNING id`,
    { g: ids[o.guest], d: ids[o.department], o: ids[o.office], ref: `${TAG}-${key}`, status: o.status, s: at(o.startH), e: at(o.startH + 1) },
  );
};

const cleanup = async () => {
  await sequelize.transaction(async (t) => {
    await sequelize.query(`SET LOCAL gms.platform_vault = 'unlocked'`, { transaction: t });
    const q = (sql: string) => sequelize.query(sql, { transaction: t });
    const users = `(SELECT id FROM users WHERE email LIKE '${TAG.toLowerCase()}-%@examplecorp.example')`;
    const visits = `(SELECT id FROM visits WHERE reference_number LIKE '${TAG}-%')`;
    await q(`DELETE FROM outbox_events WHERE aggregate_type = 'Visit' AND aggregate_id IN (SELECT id::text FROM visits WHERE reference_number LIKE '${TAG}-%')`);
    await q(`DELETE FROM approvals WHERE visit_id IN ${visits}`);
    await q(`DELETE FROM visit_assignments WHERE visit_id IN ${visits}`);
    await q(`DELETE FROM notifications WHERE user_id IN ${users}`);
    await q(`DELETE FROM audit_logs WHERE entity = 'Visit' AND entity_id IN (SELECT id::text FROM visits WHERE reference_number LIKE '${TAG}-%')`);
    await q(`DELETE FROM audit_logs WHERE user_id IN ${users}`);
    await q(`DELETE FROM visits WHERE reference_number LIKE '${TAG}-%'`);
    await q(`DELETE FROM users WHERE email LIKE '${TAG.toLowerCase()}-%@examplecorp.example'`);
    await q(`DELETE FROM departments WHERE name LIKE '${TAG} department%'`);
    await q(`DELETE FROM offices WHERE name LIKE '${TAG} office%'`);
  });
};

const listArchived = (bearer: string, query = '') => request(app).get(`/api/v1/visits?archived=true&limit=100${query}`).set('Authorization', `Bearer ${bearer}`);
const refsOf = (res: request.Response): string[] =>
  (res.body.data as Array<{ reference_number: string }>).map((v) => v.reference_number).filter((r) => r?.startsWith(`${TAG}-`)).sort();

describe('archived visit list and restore', () => {
  let adminA: string;
  let adminB: string;
  let superAdmin: string;

  beforeAll(async () => {
    await sequelize.authenticate();
    await cleanup();
    ids.officeA = await one(`INSERT INTO offices (name) VALUES ('${TAG} office A') RETURNING id`);
    ids.officeB = await one(`INSERT INTO offices (name) VALUES ('${TAG} office B') RETURNING id`);
    ids.deptA = await one(`INSERT INTO departments (name, office_id) VALUES ('${TAG} department A', :o) RETURNING id`, { o: ids.officeA });
    ids.deptB = await one(`INSERT INTO departments (name, office_id) VALUES ('${TAG} department B', :o) RETURNING id`, { o: ids.officeB });
    await makeUser('guest', 'Archlist Quillfeather');
    await makeUser('otherguest', 'Archlist Brambleton');
    await makeUser('adminA', 'Archlist Admin A', 'officeA');
    await makeUser('adminB', 'Archlist Admin B', 'officeB');
    await makeUser('super', 'Archlist Super');
    await makeUser('hostuser', 'Archlist Host', 'officeA');
    adminA = token({ id: ids.adminA, roles: ['admin'], office_id: ids.officeA });
    adminB = token({ id: ids.adminB, roles: ['admin'], office_id: ids.officeB });
    superAdmin = token({ id: ids.super, roles: ['super_admin'] });

    await makeVisit('a-archived', { status: 'CANCELLED', guest: 'guest', office: 'officeA', department: 'deptA', startH: -48 });
    await makeVisit('a-archived-2', { status: 'COMPLETED', guest: 'otherguest', office: 'officeA', department: 'deptA', startH: -72 });
    await makeVisit('a-live', { status: 'PENDING', guest: 'guest', office: 'officeA', department: 'deptA', startH: 5 });
    await makeVisit('b-archived', { status: 'NO_SHOW', guest: 'guest', office: 'officeB', department: 'deptB', startH: -30 });
    // Archived the normal way (the admin screens' trash button), by the administrator of the visit's own office.
    for (const [key, bearer] of [['a-archived', adminA], ['a-archived-2', adminA], ['b-archived', adminB]] as const) {
      const res = await request(app).delete(`/api/v1/visits/${ids[key]}`).set('Authorization', `Bearer ${bearer}`);
      expect(res.status).toBe(200);
    }
  }, 60000);

  afterAll(async () => {
    await cleanup();
  }, 60000);

  it('lists only the archived visits of an office administrator\'s own office, each with the time it was archived', async () => {
    const res = await listArchived(adminA);
    expect(res.status).toBe(200);
    expect(refsOf(res)).toEqual([`${TAG}-a-archived`, `${TAG}-a-archived-2`]);
    const row = res.body.data.find((v: { reference_number: string }) => v.reference_number === `${TAG}-a-archived`);
    expect(row.archived_at).toEqual(expect.any(String));
    expect(Number.isNaN(Date.parse(row.archived_at))).toBe(false);
    expect(row.status).toBe('CANCELLED');
    expect(res.body.meta.total).toBeGreaterThanOrEqual(2);
  });

  it('lets the platform-wide administrator see every office\'s archived visits', async () => {
    const res = await listArchived(superAdmin);
    expect(res.status).toBe(200);
    expect(refsOf(res)).toEqual([`${TAG}-a-archived`, `${TAG}-a-archived-2`, `${TAG}-b-archived`]);
  });

  it('keeps archived visits out of the normal list, and a live visit out of the archived one', async () => {
    const live = await request(app).get('/api/v1/visits?limit=100').set('Authorization', `Bearer ${adminA}`);
    expect(live.status).toBe(200);
    expect(refsOf(live)).toEqual([`${TAG}-a-live`]);
    expect(live.body.data.every((v: { archived_at: string | null }) => v.archived_at === null)).toBe(true);
    expect(refsOf(await listArchived(adminA))).not.toContain(`${TAG}-a-live`);
  });

  it('searches the archive by guest name or visit number', async () => {
    expect(refsOf(await listArchived(adminA, '&q=Brambleton'))).toEqual([`${TAG}-a-archived-2`]);
    expect(refsOf(await listArchived(adminA, `&q=${TAG}-a-archived-2`))).toEqual([`${TAG}-a-archived-2`]);
    expect(refsOf(await listArchived(superAdmin, '&q=Quillfeather'))).toEqual([`${TAG}-a-archived`, `${TAG}-b-archived`]);
  });

  it('refuses everyone who is not an administrator, rather than quietly giving them the live list', async () => {
    for (const roles of [['guest'], ['host'], ['reception'], ['super_reception']]) {
      const res = await listArchived(token({ id: ids.hostuser, roles, office_id: ids.officeA }));
      expect(res.status).toBe(403);
      expect(res.body.data).toBeUndefined();
    }
  });

  it('rejects a value that is not true or false', async () => {
    const res = await request(app).get('/api/v1/visits?archived=maybe').set('Authorization', `Bearer ${adminA}`);
    expect(res.status).toBe(400);
  });

  it('restoring moves the visit from the archived list back to the live one; another office\'s administrator cannot', async () => {
    const refused = await request(app).post(`/api/v1/visits/${ids['a-archived']}/restore`).set('Authorization', `Bearer ${adminB}`);
    expect(refused.status).toBe(403);
    expect(refsOf(await listArchived(adminA))).toContain(`${TAG}-a-archived`);

    const restored = await request(app).post(`/api/v1/visits/${ids['a-archived']}/restore`).set('Authorization', `Bearer ${adminA}`);
    expect(restored.status).toBe(200);

    expect(refsOf(await listArchived(adminA))).toEqual([`${TAG}-a-archived-2`]);
    const live = await request(app).get('/api/v1/visits?limit=100').set('Authorization', `Bearer ${adminA}`);
    expect(refsOf(live)).toEqual([`${TAG}-a-archived`, `${TAG}-a-live`]);
    // Restored with the status it had when it was archived.
    expect(live.body.data.find((v: { reference_number: string }) => v.reference_number === `${TAG}-a-archived`).status).toBe('CANCELLED');
  });
});

describe('the guest is told when the visit is complete or was closed as a no-show', () => {
  const service = new VisitService();
  const actor = () => ({ id: ids.nsuper, roles: ['super_admin'] });

  const guestNotices = async (type: string, visit: string) => {
    const [rows]: any = await sequelize.query(
      `SELECT type, title, message, metadata FROM notifications WHERE user_id = :u AND type = :t AND metadata->>'visit_id' = :v ORDER BY id`,
      { replacements: { u: ids.nguest, t: type, v: String(ids[visit]) } },
    );
    return rows as Array<{ type: string; title: string; message: string; metadata: Record<string, unknown> }>;
  };
  /** The outbox processor claims a row and hands its payload to the in-process bus; do the same for this visit's rows only (other rows belong to other tests). */
  const deliverEvents = async (visit: string, eventType: string) => {
    const [rows]: any = await sequelize.query(
      `SELECT id, payload FROM outbox_events WHERE aggregate_type = 'Visit' AND aggregate_id = :v AND event_type = :t AND channel = 'EVENT_BUS' ORDER BY id`,
      { replacements: { v: String(ids[visit]), t: eventType } },
    );
    for (const r of rows) EventBus.emitEvent(r.payload);
    return rows.length as number;
  };
  /** The subscribers are not awaited by the bus, so wait for the row to appear. */
  const waitForNotices = async (type: string, visit: string, count: number) => {
    for (let i = 0; i < 60; i++) {
      const found = await guestNotices(type, visit);
      if (found.length >= count) return found;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return guestNotices(type, visit);
  };

  beforeAll(async () => {
    await sequelize.authenticate();
    // Delivery (e-mail / SMS / push) is not under test; the in-app rows are.
    jest.spyOn(NotificationDomainService.prototype as any, 'dispatchDelivery').mockResolvedValue(undefined);
    ids.office = await one(`INSERT INTO offices (name) VALUES ('${TAG} office C') RETURNING id`);
    ids.dept = await one(`INSERT INTO departments (name, office_id) VALUES ('${TAG} department C', :o) RETURNING id`, { o: ids.office });
    // The first describe's afterAll removed its own users, so this one makes its own.
    await makeUser('nguest', 'Archlist Notified Guest');
    await makeUser('nsuper', 'Archlist Notice Super');
    await makeVisit('in-building', { status: 'CHECKED_IN', guest: 'nguest', office: 'office', department: 'dept', startH: -1 });
    await makeVisit('never-came', { status: 'APPROVED', guest: 'nguest', office: 'office', department: 'dept', startH: -3 });
  }, 60000);

  afterAll(async () => {
    jest.restoreAllMocks();
    await cleanup();
  }, 60000);

  it('tells the guest once when staff complete the visit, naming the visit and where to open it', async () => {
    await service.processStatusChange(ids['in-building'], actor(), 'COMPLETED');
    expect(await deliverEvents('in-building', 'VISIT.COMPLETED')).toBe(1);

    const [notice, ...rest] = await waitForNotices('VISIT_COMPLETED', 'in-building', 1);
    expect(rest).toEqual([]);
    expect(notice.title).toBe('Your visit is complete');
    expect(notice.message).toContain(`${TAG}-in-building`);
    expect(notice.metadata.visit_id).toBe(ids['in-building']);

    // The event delivered a second time (a retried outbox row) must not tell the guest twice.
    await deliverEvents('in-building', 'VISIT.COMPLETED');
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(await guestNotices('VISIT_COMPLETED', 'in-building')).toHaveLength(1);
  });

  it('tells the guest when the visit is closed because they did not arrive', async () => {
    await service.processStatusChange(ids['never-came'], actor(), 'NO_SHOW');
    expect(await deliverEvents('never-came', 'VISIT.NO_SHOW')).toBe(1);

    const [notice, ...rest] = await waitForNotices('VISIT_NO_SHOW', 'never-came', 1);
    expect(rest).toEqual([]);
    expect(notice.title).toBe('Visit closed: you did not arrive');
    expect(notice.message).toContain(`${TAG}-never-came`);
    expect(notice.message).toContain('book a new visit');
  });

  it('does not announce a completion for a visit that is no longer complete when the event is handled', async () => {
    await makeVisit('reopened', { status: 'CHECKED_IN', guest: 'nguest', office: 'office', department: 'dept', startH: -1 });
    await service.processStatusChange(ids.reopened, actor(), 'COMPLETED');
    await sequelize.query(`UPDATE visits SET status = 'CHECKED_IN' WHERE id = :id`, { replacements: { id: ids.reopened } });
    await deliverEvents('reopened', 'VISIT.COMPLETED');
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(await guestNotices('VISIT_COMPLETED', 'reopened')).toEqual([]);
  });

  it('the door-controller exit no longer writes its own second completion notice', () => {
    const source = fs.readFileSync(path.join(__dirname, '../modules/unifi-webhooks/unifi-webhook.service.ts'), 'utf8');
    const exitHandler = source.slice(source.indexOf('VISIT_STATUS_COMPLETED)'), source.indexOf('VISIT_STATUS_COMPLETED)') + 2500);
    expect(exitHandler).toContain('VISIT.COMPLETED event');
    expect(exitHandler).not.toMatch(/createNotification\([\s\S]{0,200}COMPLETED/);
  });

  it('links a guest\'s no-show notice to booking again, like an expired visit', () => {
    const source = fs.readFileSync(path.join(__dirname, '../../../frontend/shared/lib/notification-links.ts'), 'utf8');
    expect(source).toMatch(/item\.type === 'VISIT_NO_SHOW'/);
    expect(source).toMatch(/\/dashboard\/book/);
  });
});
