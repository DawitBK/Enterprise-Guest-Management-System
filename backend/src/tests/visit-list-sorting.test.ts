/**
 * Found 2026-12-07 walking the reception check-in console: "Ready arrivals" listed the guest due right now at the bottom, under visits
 * for later days. `GET /visits` accepted `sort_by` and `sort_order` (query schema, client types) but `findAllPaginated` always ordered by
 * `created_at DESC`, so no screen could ask for the soonest arrival first. The list now honours them through `resolveSortColumn`, the
 * same allow-list the guest, host, office, department, service and user lists use.
 * Rows are created here and removed by tag (a clean CI database has none).
 */
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { sequelize } from '../infrastructure/database/sequelize';
import { VisitRepository } from '../modules/visits/visit.repository';

const TAG = 'SORT-TEST';
const HOUR = 3600 * 1000;
let officeId = 0;
const refs: Record<string, string> = {};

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

/** The reference numbers of this test's visits, in the order the repository returns them. */
const order = async (filter: Record<string, unknown>) => {
  const { rows } = await new VisitRepository().findAllPaginated({ office_id: officeId, ...filter }, 20, 0);
  return rows.map((visit: any) => visit.reference_number as string).filter((ref: string) => ref?.startsWith(`${TAG}-`));
};

describe('GET /visits ordering (VisitRepository.findAllPaginated)', () => {
  beforeAll(async () => {
    await sequelize.authenticate();
    await cleanup();
    officeId = await one(`INSERT INTO offices (name) VALUES ('${TAG} office') RETURNING id`);
    const departmentId = await one(`INSERT INTO departments (name) VALUES ('${TAG} department') RETURNING id`);
    const guestId = await one(
      `INSERT INTO users (full_name, email, password_hash, status, created_at, updated_at) VALUES ('${TAG} guest', '${TAG.toLowerCase()}-guest@examplecorp.example', 'x', 'ACTIVE', NOW(), NOW()) RETURNING id`,
    );
    // Created in this order (oldest first) but due in a different order, so "newest created" and "soonest due" disagree.
    const specs = [
      { key: 'dueLast', dueInHours: 72 },
      { key: 'dueFirst', dueInHours: 1 },
      { key: 'dueMiddle', dueInHours: 24 },
    ];
    for (const spec of specs) {
      refs[spec.key] = `${TAG}-${spec.key}`;
      const start = new Date(Date.now() + spec.dueInHours * HOUR);
      await one(
        `INSERT INTO visits (guest_id, department_id, office_id, reference_number, status, scheduled_start, scheduled_end, created_at, updated_at)
         VALUES (:g, :d, :o, :ref, 'APPROVED', :s, :e, NOW(), NOW()) RETURNING id`,
        { g: guestId, d: departmentId, o: officeId, ref: refs[spec.key], s: start, e: new Date(start.getTime() + HOUR) },
      );
      await new Promise((resolve) => setTimeout(resolve, 15)); // distinct created_at values
    }
  }, 60000);

  afterAll(async () => {
    await cleanup();
  }, 60000);

  it('keeps newest-created first when no sort is asked for', async () => {
    expect(await order({})).toEqual([refs.dueMiddle, refs.dueFirst, refs.dueLast]);
  });

  it('puts the soonest arrival first for sort_by=scheduled_start&sort_order=ASC', async () => {
    expect(await order({ sort_by: 'scheduled_start', sort_order: 'ASC' })).toEqual([refs.dueFirst, refs.dueMiddle, refs.dueLast]);
  });

  it('reverses it for DESC', async () => {
    expect(await order({ sort_by: 'scheduled_start', sort_order: 'DESC' })).toEqual([refs.dueLast, refs.dueMiddle, refs.dueFirst]);
  });

  it('falls back to the default for a column the model does not have, instead of failing the request', async () => {
    expect(await order({ sort_by: 'not_a_column; DROP TABLE visits', sort_order: 'sideways' })).toEqual([refs.dueMiddle, refs.dueFirst, refs.dueLast]);
  });
});
