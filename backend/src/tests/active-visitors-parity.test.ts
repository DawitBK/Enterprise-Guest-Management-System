/**
 * Found 2026-12-07 on the admin Guests page: the tile said "Active Visitors 10" and clicking it listed 0 guests. The tile counted guests with an
 * approved, checked-in or in-progress visit OR any future visit; the list counted only guests with a future visit. Both also counted a guest whose
 * only upcoming visit was cancelled or declined, and the list counted archived visits. There is now one definition (shared/sql/active-visitor.ts)
 * and this test makes the dashboard number and the list agree on rows with every case in them. Rows are created here and removed by tag.
 */
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { sequelize } from '../infrastructure/database/sequelize';
import '../infrastructure/database/models';
import { OperationsRepository } from '../modules/operations/operations.repository';
import { GuestRepository } from '../modules/guests/guest.repository';

const TAG = 'ACTIVEVIS-TEST';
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
    await q(`DELETE FROM guest_profiles WHERE user_id IN (SELECT id FROM users WHERE email LIKE '${TAG.toLowerCase()}-%@examplecorp.example')`);
    await q(`DELETE FROM users WHERE email LIKE '${TAG.toLowerCase()}-%@examplecorp.example'`);
    await q(`DELETE FROM departments WHERE name = '${TAG} department'`);
    await q(`DELETE FROM offices WHERE name = '${TAG} office'`);
  });
};

describe('"active visitors": the dashboard number and the guest list are the same people', () => {
  beforeAll(async () => {
    await sequelize.authenticate();
    await cleanup();
    officeId = await one(`INSERT INTO offices (name) VALUES ('${TAG} office') RETURNING id`);
    const departmentId = await one(`INSERT INTO departments (name) VALUES ('${TAG} department') RETURNING id`);
    const base = Date.now();
    // one guest per case: [key, status, start (hours from now), archived, active?]
    const specs: Array<[string, string, number, boolean]> = [
      ['approvedNow', 'APPROVED', -3, false], // active: approved
      ['pendingAhead', 'PENDING', 24, false], // active: still ahead of us and not finished
      ['cancelledAhead', 'CANCELLED', 48, false], // not: the only upcoming visit was cancelled
      ['declinedAhead', 'DECLINED', 72, false], // not: declined
      ['archivedAhead', 'PENDING', 96, true], // not: archived
      ['completedBefore', 'COMPLETED', -30, false], // not: finished long ago
    ];
    for (const [key, status, startH, archived] of specs) {
      const guestId = await one(
        `INSERT INTO users (full_name, email, password_hash, status, created_at, updated_at) VALUES ('${TAG} ${key}', '${TAG.toLowerCase()}-${key}@examplecorp.example', 'x', 'ACTIVE', NOW(), NOW()) RETURNING id`,
      );
      await sequelize.query(`INSERT INTO guest_profiles (user_id) VALUES (:g)`, { replacements: { g: guestId } });
      await one(
        `INSERT INTO visits (guest_id, department_id, office_id, reference_number, status, scheduled_start, scheduled_end, deleted_at, created_at, updated_at)
         VALUES (:g, :d, :o, :ref, :status, :s, :e, :del, NOW(), NOW()) RETURNING id`,
        {
          g: guestId,
          d: departmentId,
          o: officeId,
          ref: `${TAG}-${key}`,
          status,
          s: new Date(base + startH * HOUR),
          e: new Date(base + (startH + 1) * HOUR),
          del: archived ? new Date() : null,
        },
      );
    }
  }, 60000);

  afterAll(async () => {
    await cleanup();
  }, 60000);

  const tile = async () => {
    const now = new Date();
    const stats = await new OperationsRepository().getDashboardStats(officeId, new Date(now.getTime() - 12 * HOUR), new Date(now.getTime() + 12 * HOUR), now, new Date(now.getTime() + 4 * HOUR));
    return stats.activeVisitors;
  };
  const list = async () => {
    const result: any = await new GuestRepository().listGuests(undefined, 50, 0, 'active', 'created_at', 'DESC', officeId);
    return result;
  };

  it('the tile counts the approved guest and the one with a live upcoming visit, and nobody else', async () => {
    expect(await tile()).toBe(2);
  });

  it('the list the tile opens shows exactly those two guests, with the same total', async () => {
    const result = await list();
    expect(result.count).toBe(2);
    expect(result.rows.map((row: any) => String(row.user.email).toLowerCase()).sort()).toEqual([`${TAG.toLowerCase()}-approvednow@examplecorp.example`, `${TAG.toLowerCase()}-pendingahead@examplecorp.example`].sort());
  });

  it('tile and list agree', async () => {
    expect((await list()).count).toBe(await tile());
  });
});
