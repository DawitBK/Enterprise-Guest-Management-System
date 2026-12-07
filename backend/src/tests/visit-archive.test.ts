/**
 * Found 2026-12-07 walking the admin visit board: the trash ("archive") button was offered on pending and escalated visits, and the server
 * archived anything. An approved visit vanished from every list while its access code stayed active and its slot was freed, the guest was
 * never told, and neither archive nor restore left an audit entry. Now only a finished visit (cancelled, declined, completed, expired,
 * no-show) can be archived, a live one is refused with a 409 that says what to do instead, and both archive and restore are audited.
 * Rows are created here and removed by tag (a clean CI database has none).
 */
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { sequelize } from '../infrastructure/database/sequelize';
import { VisitService } from '../modules/visits/visit.service';

const TAG = 'ARCHIVE-TEST';
const HOUR = 3600 * 1000;
const ids: Record<string, number> = {};
const actor = () => ({ id: ids.admin, roles: ['super_admin'] });

const one = async (sql: string, replacements: Record<string, unknown> = {}) => {
  const [rows]: any = await sequelize.query(sql, { replacements });
  return Number(rows[0].id);
};

const cleanup = async () => {
  await sequelize.transaction(async (t) => {
    await sequelize.query(`SET LOCAL gms.platform_vault = 'unlocked'`, { transaction: t });
    const q = (sql: string) => sequelize.query(sql, { transaction: t });
    await q(`DELETE FROM audit_logs WHERE entity = 'Visit' AND entity_id IN (SELECT id::text FROM visits WHERE reference_number LIKE '${TAG}-%')`);
    await q(`DELETE FROM visits WHERE reference_number LIKE '${TAG}-%'`);
    await q(`DELETE FROM users WHERE email LIKE '${TAG.toLowerCase()}-%@examplecorp.example'`);
    await q(`DELETE FROM departments WHERE name = '${TAG} department'`);
    await q(`DELETE FROM offices WHERE name = '${TAG} office'`);
  });
};

const visitState = async (key: string) => {
  const [rows]: any = await sequelize.query(`SELECT status, deleted_at FROM visits WHERE id = :id`, { replacements: { id: ids[key] } });
  return { status: rows[0].status as string, archived: rows[0].deleted_at !== null };
};
const auditActions = async (key: string) => {
  const [rows]: any = await sequelize.query(`SELECT action FROM audit_logs WHERE entity = 'Visit' AND entity_id = :e ORDER BY id`, { replacements: { e: String(ids[key]) } });
  return rows.map((r: any) => r.action as string);
};
/** logAudit does nothing under NODE_ENV=test; switch it on for these calls only (same as visit-lifecycle-and-notices.test.ts). */
const withAudit = async <T>(fn: () => Promise<T>): Promise<T> => {
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = 'development';
  try {
    return await fn();
  } finally {
    process.env.NODE_ENV = previous;
  }
};

describe('archiving and restoring a visit', () => {
  const service = new VisitService();

  beforeAll(async () => {
    await sequelize.authenticate();
    await cleanup();
    ids.office = await one(`INSERT INTO offices (name) VALUES ('${TAG} office') RETURNING id`);
    ids.department = await one(`INSERT INTO departments (name) VALUES ('${TAG} department') RETURNING id`);
    ids.admin = await one(
      `INSERT INTO users (full_name, email, password_hash, status, created_at, updated_at) VALUES ('${TAG} admin', '${TAG.toLowerCase()}-admin@examplecorp.example', 'x', 'ACTIVE', NOW(), NOW()) RETURNING id`,
    );
    ids.guest = await one(
      `INSERT INTO users (full_name, email, password_hash, status, created_at, updated_at) VALUES ('${TAG} guest', '${TAG.toLowerCase()}-guest@examplecorp.example', 'x', 'ACTIVE', NOW(), NOW()) RETURNING id`,
    );
    const base = Date.now();
    const specs = [
      { key: 'live', status: 'APPROVED', startH: 1, endH: 2 },
      { key: 'pending', status: 'PENDING', startH: 3, endH: 4 },
      { key: 'finished', status: 'COMPLETED', startH: -5, endH: -4 },
    ];
    for (const spec of specs) {
      ids[spec.key] = await one(
        `INSERT INTO visits (guest_id, department_id, office_id, reference_number, status, scheduled_start, scheduled_end, created_at, updated_at)
         VALUES (:g, :d, :o, :ref, :status, :s, :e, NOW(), NOW()) RETURNING id`,
        { g: ids.guest, d: ids.department, o: ids.office, ref: `${TAG}-${spec.key}`, status: spec.status, s: new Date(base + spec.startH * HOUR), e: new Date(base + spec.endH * HOUR) },
      );
    }
  }, 60000);

  afterAll(async () => {
    await cleanup();
  }, 60000);

  it('refuses a live visit with a 409 that says to cancel or decline it, and changes nothing', async () => {
    for (const key of ['live', 'pending']) {
      await expect(withAudit(() => service.archiveVisit(ids[key], actor()))).rejects.toMatchObject({
        statusCode: 409,
        message: expect.stringContaining('Cancel or decline this one first'),
      });
      expect((await visitState(key)).archived).toBe(false);
      expect(await auditActions(key)).toEqual([]);
    }
  });

  it('archives a finished visit and writes an audit entry', async () => {
    await expect(withAudit(() => service.archiveVisit(ids.finished, actor()))).resolves.toEqual({ archived: true });
    expect(await visitState('finished')).toEqual({ status: 'COMPLETED', archived: true });
    expect(await auditActions('finished')).toEqual(['VISIT_ARCHIVED']);
  });

  it('restores it, audited, and refuses to restore a visit that is not archived', async () => {
    await expect(withAudit(() => service.restoreVisit(ids.finished, actor()))).resolves.toEqual({ restored: true });
    expect(await visitState('finished')).toEqual({ status: 'COMPLETED', archived: false });
    expect(await auditActions('finished')).toEqual(['VISIT_ARCHIVED', 'VISIT_RESTORED']);

    await expect(withAudit(() => service.restoreVisit(ids.finished, actor()))).rejects.toMatchObject({ statusCode: 409, message: 'This visit is not archived.' });
  });
});
