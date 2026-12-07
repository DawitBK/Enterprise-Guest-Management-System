/**
 * Found 2026-12-07 in a walk-through: ten visits sat CHECKED_IN since June, still counted as "active guests" and "active visitors", and
 * nothing on any screen said so. A visit is only completed by a door-controller exit scan or by reception, and the system must not invent a
 * check-out time nobody saw, so these guests are raised as an alert ("Guests still checked in after their visit ended") that links to the
 * visits board filtered to CHECKED_IN. Only CHECKED_IN counts (the board filter takes one status and the alert's number must match what the
 * link shows). Rows are created here and removed by tag (a clean CI database has none).
 */
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { sequelize } from '../infrastructure/database/sequelize';
import { OperationsRepository } from '../modules/operations/operations.repository';
import { OperationsService } from '../modules/operations/operations.service';

const TAG = 'OVERSTAY-TEST';
const HOUR = 3600 * 1000;
let officeId = 0;

const one = async (sql: string, replacements: Record<string, unknown> = {}) => {
  const [rows]: any = await sequelize.query(sql, { replacements });
  return Number(rows[0].id);
};

const cleanup = async () => {
  await sequelize.transaction(async (t) => {
    await sequelize.query(`SET LOCAL gms.platform_vault = 'unlocked'`, { transaction: t });
    const q = (sql: string) => sequelize.query(sql, { transaction: t });
    await q(`DELETE FROM visits WHERE reference_number LIKE '${TAG}-%'`);
    await q(`DELETE FROM users WHERE email LIKE '${TAG.toLowerCase()}-%@examplecorp.example'`);
    await q(`DELETE FROM departments WHERE name = '${TAG} department'`);
    await q(`DELETE FROM offices WHERE name = '${TAG} office'`);
  });
};

describe('guests still checked in after their visit ended', () => {
  beforeAll(async () => {
    await sequelize.authenticate();
    await cleanup();
    officeId = await one(`INSERT INTO offices (name) VALUES ('${TAG} office') RETURNING id`);
    const departmentId = await one(`INSERT INTO departments (name) VALUES ('${TAG} department') RETURNING id`);
    const guestId = await one(
      `INSERT INTO users (full_name, email, password_hash, status, created_at, updated_at) VALUES ('${TAG} guest', '${TAG.toLowerCase()}-guest@examplecorp.example', 'x', 'ACTIVE', NOW(), NOW()) RETURNING id`,
    );
    // The database refuses two active unslotted visits that overlap in one office (visits_no_overlap_per_office_unslotted), so every
    // active row gets its own window; a COMPLETED row is outside that rule.
    const specs = [
      { key: 'staleCheckedIn', status: 'CHECKED_IN', startH: -30, endH: -29 }, // counts
      { key: 'staleCheckedIn2', status: 'CHECKED_IN', startH: -3, endH: -1 }, // counts
      { key: 'stillInside', status: 'CHECKED_IN', startH: -0.5, endH: 2 }, // visit not over yet: not counted
      { key: 'staleApproved', status: 'APPROVED', startH: -60, endH: -59 }, // never arrived: the no-show job's business
      { key: 'staleCompleted', status: 'COMPLETED', startH: -30, endH: -29 }, // left: not counted
    ];
    const base = Date.now();
    for (const spec of specs) {
      await one(
        `INSERT INTO visits (guest_id, department_id, office_id, reference_number, status, scheduled_start, scheduled_end, created_at, updated_at)
         VALUES (:g, :d, :o, :ref, :status, :s, :e, NOW(), NOW()) RETURNING id`,
        { g: guestId, d: departmentId, o: officeId, ref: `${TAG}-${spec.key}`, status: spec.status, s: new Date(base + spec.startH * HOUR), e: new Date(base + spec.endH * HOUR) },
      );
    }
  }, 60000);

  afterAll(async () => {
    await cleanup();
  }, 60000);

  it('counts only CHECKED_IN visits whose end has passed', async () => {
    const now = new Date();
    const stats = await new OperationsRepository().getDashboardStats(officeId, new Date(now.getTime() - 12 * HOUR), new Date(now.getTime() + 12 * HOUR), now, new Date(now.getTime() + 4 * HOUR));
    expect(stats.overstayedCheckedIn).toBe(2);
  });

  it('counts everyone checked in right now as on site, whatever day the visit was for (the 30-day distribution does not)', async () => {
    const now = new Date();
    const stats = await new OperationsRepository().getDashboardStats(officeId, new Date(now.getTime() - 12 * HOUR), new Date(now.getTime() + 12 * HOUR), now, new Date(now.getTime() + 4 * HOUR));
    expect(stats.checkedInNow).toBe(3); // the two stale ones and the one still inside; not the completed or the never-arrived
  });

  it('puts the alert on the dashboard with a count, a warning and the key the screen links from', async () => {
    const dashboard = await new OperationsService().getDashboard({ id: 0, roles: ['reception'], office_id: officeId });
    const alert = dashboard.alerts.find((a: any) => a.key === 'checked-in-overstayed');
    expect(alert).toBeDefined();
    expect(alert!.count).toBe(2);
    expect(alert!.severity).toBe('warning');
    expect(dashboard.summary.checked_in_now).toBe(3);
  });
});
