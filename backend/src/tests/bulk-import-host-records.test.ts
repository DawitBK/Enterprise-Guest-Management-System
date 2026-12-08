/**
 * Found 2026-12-07 importing a spreadsheet through the real dialog: a guest row became a host. `UserService.bulkImport` created a Host and
 * HostProfile for every row (office and department fall back to defaults, so the "if office and department" condition was always true),
 * so each imported guest, receptionist and administrator appeared in the host lists and the booking host picker, and a visit routed to
 * one had nobody who could approve it. `createUser` and the role editor give a host record only to someone with a host role (isHostRole);
 * the import now follows the same rule. Rows are created here and removed by tag (a clean CI database has none).
 */
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { sequelize } from '../infrastructure/database/sequelize';
import { UserService } from '../modules/users/user.service';

const TAG = 'BULKHOST-TEST';
const email = (key: string) => `${TAG.toLowerCase()}-${key}@examplecorp.example`;
let officeId = 0;

const cleanup = async () => {
  await sequelize.transaction(async (t) => {
    await sequelize.query(`SET LOCAL gms.platform_vault = 'unlocked'`, { transaction: t });
    const q = (sql: string) => sequelize.query(sql, { transaction: t });
    const users = `(SELECT id FROM users WHERE email LIKE '${TAG.toLowerCase()}-%@examplecorp.example')`;
    await q(`DELETE FROM host_profiles WHERE user_id IN ${users}`);
    await q(`DELETE FROM hosts WHERE user_id IN ${users}`);
    await q(`DELETE FROM user_roles WHERE user_id IN ${users}`);
    await q(`DELETE FROM users WHERE email LIKE '${TAG.toLowerCase()}-%@examplecorp.example'`);
    await q(`DELETE FROM departments WHERE office_id IN (SELECT id FROM offices WHERE name = '${TAG} office')`);
    await q(`DELETE FROM offices WHERE name = '${TAG} office'`);
  });
};

const hostRowsFor = async (key: string) => {
  const [rows]: any = await sequelize.query(
    `SELECT (SELECT COUNT(*) FROM hosts h WHERE h.user_id = u.id)::int AS hosts, (SELECT COUNT(*) FROM host_profiles hp WHERE hp.user_id = u.id)::int AS profiles
       FROM users u WHERE u.email = :e`,
    { replacements: { e: email(key) } },
  );
  return rows[0] as { hosts: number; profiles: number };
};

describe('bulk import: who gets a host record', () => {
  beforeAll(async () => {
    await sequelize.authenticate();
    await cleanup();
    const [rows]: any = await sequelize.query(`INSERT INTO offices (name) VALUES ('${TAG} office') RETURNING id`);
    officeId = Number(rows[0].id);
    await sequelize.query(`INSERT INTO departments (name, office_id) VALUES ('${TAG} department', :o)`, { replacements: { o: officeId } });
    await new UserService().bulkImport({ id: 0, roles: ['super_admin'] }, [
      { full_name: 'Bulk Guest', email: email('guest'), roles: 'guest', office_name: `${TAG} office` },
      { full_name: 'Bulk Reception', email: email('reception'), roles: 'reception', office_name: `${TAG} office` },
      { full_name: 'Bulk Host', email: email('host'), roles: 'host', office_name: `${TAG} office`, department_name: `${TAG} department` },
      { full_name: 'Bulk Both', email: email('both'), roles: 'reception,host', office_name: `${TAG} office`, department_name: `${TAG} department` },
    ]);
  }, 60000);

  afterAll(async () => {
    await cleanup();
  }, 60000);

  it('gives a host and a host profile to a person imported with the host role', async () => {
    expect(await hostRowsFor('host')).toEqual({ hosts: 1, profiles: 1 });
  });

  it('gives them to a person who is a host among other roles', async () => {
    expect(await hostRowsFor('both')).toEqual({ hosts: 1, profiles: 1 });
  });

  it('gives neither to a guest or a receptionist, so they are not bookable hosts', async () => {
    expect(await hostRowsFor('guest')).toEqual({ hosts: 0, profiles: 0 });
    expect(await hostRowsFor('reception')).toEqual({ hosts: 0, profiles: 0 });
  });

  it('answers a refusal as a 403 that names the row (as it appears in the spreadsheet), not as a 500 "Internal Error", and rolls the whole file back', async () => {
    const attempt = new UserService().bulkImport({ id: 0, roles: ['admin'], office_id: officeId }, [
      { full_name: 'Bulk Fine', email: email('rolledback'), roles: 'host', office_name: `${TAG} office`, department_name: `${TAG} department` },
      { full_name: 'Bulk Grab', email: email('grab'), roles: 'super_admin', office_name: `${TAG} office` },
    ]);
    await expect(attempt).rejects.toMatchObject({
      statusCode: 403,
      message: expect.stringContaining(`Row 3 (${email('grab')}): Only a super_admin can grant platform-wide super roles.`),
    });
    const [rows]: any = await sequelize.query(`SELECT count(*)::int AS n FROM users WHERE email IN (:a, :b)`, { replacements: { a: email('rolledback'), b: email('grab') } });
    expect(rows[0].n).toBe(0); // the valid first row did not survive the refused second one
  });

  it('still assigns the roles that were asked for', async () => {
    const [rows]: any = await sequelize.query(
      `SELECT u.email, array_agg(r.name ORDER BY r.name) AS roles FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id
        WHERE u.email LIKE '${TAG.toLowerCase()}-%@examplecorp.example' GROUP BY u.email ORDER BY u.email`,
    );
    expect(rows.map((r: any) => [r.email, r.roles])).toEqual([
      [email('both'), ['host', 'reception']],
      [email('guest'), ['guest']],
      [email('host'), ['host']],
      [email('reception'), ['reception']],
    ]);
  });
});
