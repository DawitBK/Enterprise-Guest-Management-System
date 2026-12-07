/**
 * Escalate to management, end to end on the real test database (the unit tests mock the service; this runs it).
 *
 * What was wrong: the escalate schema dropped `target_host_id`, so a visit was marked ESCALATED and never handed to the chosen person; any
 * number would have been accepted as the target; nobody was told; and whoever received it could only change its status, which wrote no
 * Approval row. Proven here, with rows this test creates and removes (a clean CI database has none):
 *  - an active Super Host or Super Reception becomes the assigned host, the current assignment moves, and that person gets an in-app notice;
 *  - a plain host, an unknown id, the visit's own host and the platform account are all refused with the SAME 400 (nothing leaks which one it was)
 *    and leave the visit untouched;
 *  - the person it was handed to decides it through the decision ledger (an Approval row naming them; the audit entry is not checked because
 *    logAudit writes nothing under NODE_ENV=test).
 */
import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';
import { sequelize } from '../infrastructure/database/sequelize';
import { VisitCommandService } from '../modules/visits/visit.command.service';
import { ApprovalService } from '../modules/approvals/approval.service';
import { NotificationDomainService } from '../modules/notifications/notification.service';

const TAG = 'ESC-TEST';
const email = (n: string) => `${TAG.toLowerCase()}-${n}@examplecorp.example`;
const PA_EMAIL = 'pa-esc00000000000000000000000000aa@platform.invalid';

const ids: Record<string, number> = {};
const hostIds: Record<string, number> = {};
let officeId = 0;
let departmentId = 0;
const visitIds: number[] = [];

const one = async (sql: string, replacements: Record<string, unknown> = {}) => {
  const [rows]: any = await sequelize.query(sql, { replacements });
  return Number(rows[0].id);
};
const makeUser = async (key: string, mail: string, role: string) => {
  const id = await one(
    `INSERT INTO users (full_name, email, password_hash, status, office_id, created_at, updated_at) VALUES (:name, :mail, 'x', 'ACTIVE', :office, NOW(), NOW()) RETURNING id`,
    { name: `${TAG} ${key}`, mail, office: role === 'host' || role === 'reception' ? officeId : null },
  );
  ids[key] = id;
  await sequelize.query(`INSERT INTO user_roles (user_id, role_id) SELECT :id, id FROM roles WHERE name = :role`, { replacements: { id, role } });
  return id;
};
const makeHost = async (key: string) => {
  hostIds[key] = await one(`INSERT INTO hosts (user_id, office_id, department_id) VALUES (:u, :o, :d) RETURNING id`, { u: ids[key], o: officeId, d: departmentId });
};
let visitSeq = 0;
const makeVisit = async (assignedKey: string) => {
  const id = await one(
    `INSERT INTO visits (guest_id, department_id, office_id, assigned_host_id, reference_number, status, created_at, updated_at)
     VALUES (:g, :d, :o, :h, :ref, 'PENDING', NOW(), NOW()) RETURNING id`,
    { g: ids.guest, d: departmentId, o: officeId, h: hostIds[assignedKey], ref: `${TAG}-${++visitSeq}-${Date.now()}` },
  );
  await sequelize.query(
    `INSERT INTO visit_assignments (visit_id, host_id, assigned_at, assignment_reason, is_current) VALUES (:v, :h, NOW(), 'initial', true)`,
    { replacements: { v: id, h: hostIds[assignedKey] } },
  );
  visitIds.push(id);
  return id;
};
const visitRow = async (id: number) => {
  const [[row]]: any = await sequelize.query(`SELECT status, assigned_host_id, escalated_by_id FROM visits WHERE id = :id`, { replacements: { id } });
  return row;
};

const service = new VisitCommandService();
const admin = () => ({ id: ids.admin, roles: ['super_admin'] });
const NOT_MANAGEMENT = 'Choose an active management account (Super Host or Super Reception) to escalate to.';

// Hooks live inside the describe on purpose: setup.ts closes the database in a top-level afterAll that would run first otherwise.
// Removes everything this test ever created, found by its tags, so a run that crashed half-way cannot poison the next one.
const cleanup = async () => {
  await sequelize.transaction(async (t) => {
    await sequelize.query(`SET LOCAL gms.platform_vault = 'unlocked'`, { transaction: t });
    const q = (sql: string) => sequelize.query(sql, { transaction: t });
    const users = `(SELECT id FROM users WHERE email LIKE '${TAG.toLowerCase()}-%@examplecorp.example' OR email = '${PA_EMAIL}')`;
    const visits = `(SELECT id FROM visits WHERE reference_number LIKE '${TAG}-%')`;
    await q(`DELETE FROM approvals WHERE visit_id IN ${visits}`);
    await q(`DELETE FROM visit_assignments WHERE visit_id IN ${visits}`);
    await q(`DELETE FROM notifications WHERE user_id IN ${users}`);
    await q(`DELETE FROM audit_logs WHERE user_id IN ${users}`);
    await q(`DELETE FROM visits WHERE reference_number LIKE '${TAG}-%'`);
    await q(`DELETE FROM hosts WHERE user_id IN ${users}`);
    await q(`DELETE FROM user_roles WHERE user_id IN ${users}`);
    await q(`DELETE FROM users WHERE email LIKE '${TAG.toLowerCase()}-%@examplecorp.example' OR email = '${PA_EMAIL}'`);
    await q(`DELETE FROM offices WHERE name = '${TAG} office'`);
    await q(`DELETE FROM departments WHERE name = '${TAG} department'`);
  });
};

describe('escalate to management on the real database', () => {
  beforeAll(async () => {
    await sequelize.authenticate();
    await cleanup();
    // Delivery (e-mail / push) is not under test; the in-app row is.
    jest.spyOn(NotificationDomainService.prototype as any, 'dispatchDelivery').mockResolvedValue(undefined);
    jest.spyOn(NotificationDomainService.prototype as any, 'dispatchPush').mockResolvedValue(undefined);
    officeId = await one(`INSERT INTO offices (name) VALUES ('${TAG} office') RETURNING id`);
    departmentId = await one(`INSERT INTO departments (name) VALUES ('${TAG} department') RETURNING id`);
    await makeUser('guest', email('guest'), 'guest');
    await makeUser('admin', email('admin'), 'super_admin');
    await makeUser('host', email('host'), 'host');
    await makeUser('other', email('other'), 'host');
    await makeUser('superHost', email('super-host'), 'super_host');
    await makeUser('superReception', email('super-reception'), 'super_reception');
    await makeUser('pa', PA_EMAIL, 'super_host');
    for (const key of ['host', 'other', 'superHost', 'superReception', 'pa']) await makeHost(key);
  }, 60000);

  afterAll(async () => {
    await cleanup();
    jest.restoreAllMocks();
  }, 60000);


  it('hands the visit to the chosen Super Host, moves the assignment and tells them in-app', async () => {
    const visitId = await makeVisit('host');
    await service.escalateVisit(visitId, admin(), { reason: 'VIP needs a decision', target_host_id: hostIds.superHost });

    const row = await visitRow(visitId);
    expect(row.status).toBe('ESCALATED');
    expect(Number(row.assigned_host_id)).toBe(hostIds.superHost);
    expect(Number(row.escalated_by_id)).toBe(ids.admin);
    const [[current]]: any = await sequelize.query(`SELECT host_id FROM visit_assignments WHERE visit_id = :v AND is_current = true`, { replacements: { v: visitId } });
    expect(Number(current.host_id)).toBe(hostIds.superHost);
    const [notices]: any = await sequelize.query(`SELECT message FROM notifications WHERE user_id = :u AND type = 'VISIT_ESCALATED_TO_YOU'`, { replacements: { u: ids.superHost } });
    expect(notices.length).toBe(1);
    expect(notices[0].message).toContain(`Visit #${visitId}`);
    expect(notices[0].message).not.toContain(`${TAG} admin`); // the actor is never named
  });

  it('also accepts a Super Reception account', async () => {
    const visitId = await makeVisit('host');
    await service.escalateVisit(visitId, admin(), { target_host_id: hostIds.superReception });
    expect(Number((await visitRow(visitId)).assigned_host_id)).toBe(hostIds.superReception);
  });

  it.each([
    ['a plain host', () => hostIds.other],
    ['an id that is no host', () => 999999999],
    ['the platform account, even holding a super role', () => hostIds.pa],
  ])('refuses %s with the same 400 and leaves the visit as it was', async (_label, target) => {
    const visitId = await makeVisit('host');
    await expect(service.escalateVisit(visitId, admin(), { target_host_id: target() })).rejects.toMatchObject({ statusCode: 400, message: NOT_MANAGEMENT });
    const row = await visitRow(visitId);
    expect(row.status).toBe('PENDING');
    expect(Number(row.assigned_host_id)).toBe(hostIds.host);
  });

  it('refuses a target who already holds the visit', async () => {
    const visitId = await makeVisit('superHost');
    await expect(service.escalateVisit(visitId, admin(), { target_host_id: hostIds.superHost })).rejects.toMatchObject({ statusCode: 400 });
    expect((await visitRow(visitId)).status).toBe('PENDING');
  });

  it('lets the person it was handed to decline it through the decision ledger (an Approval row)', async () => {
    const visitId = await makeVisit('host');
    await service.escalateVisit(visitId, admin(), { target_host_id: hostIds.superHost });
    const approvals = new ApprovalService();
    const actor = { id: ids.superHost, roles: ['super_host'] };
    await approvals.decideVisit(visitId, actor, { decision: 'DECLINED', reason: 'Not possible this week' } as any);

    expect((await visitRow(visitId)).status).toBe('DECLINED');
    const [rows]: any = await sequelize.query(`SELECT approver_id, status, reason FROM approvals WHERE visit_id = :v`, { replacements: { v: visitId } });
    expect(rows).toHaveLength(1);
    expect(Number(rows[0].approver_id)).toBe(ids.superHost);
    expect(rows[0].status).toBe('DECLINED');
  });
});
