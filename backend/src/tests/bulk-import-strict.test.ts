/**
 * Owner, 2026-12-08: "fix the bulk so that it must match". The spreadsheet user import used findOrCreate for every office, department and
 * service named in the file and fell back to "Head Office" / "General" for an empty cell, so a typo made a new office, a new department and a
 * new service and put real people in them. It now plans first (user.bulk-import.ts): every name must match what exists, a blank cell never
 * invents a place, every problem on every row is reported together, and one problem means nothing is written.
 *
 * Real database; every row is created here and removed by tag (a clean CI database has none). SSO and the session store are stand-ins.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';

const mockSso = { calls: [] as Array<{ email: string; roles: string[] }>, failOn: null as string | null };
const mockRevoked: number[] = [];
jest.mock('../modules/auth/sso-roles-client', () => ({
  setSsoGrantedRoles: async (email: string, roles: string[]) => {
    if (mockSso.failOn && email === mockSso.failOn) {
      throw new Error('SSO is down');
    }
    mockSso.calls.push({ email, roles });
    return roles;
  },
  getSsoGrantedRoles: async () => [],
  getSsoEffectiveRoles: async () => null,
}));
jest.mock('../shared/services/session-revocation.service', () => ({
  revokeUserSessions: async (id: number) => {
    mockRevoked.push(id);
  },
}));

import { sequelize } from '../infrastructure/database/sequelize';
import { UserService } from '../modules/users/user.service';

const TAG = 'BULKSTRICT-TEST';
const OFFICE_A = `${TAG} office A`;
const OFFICE_B = `${TAG} office B`;
const OFFICE_CLOSED = `${TAG} office closed`;
const email = (key: string) => `${TAG.toLowerCase()}-${key}@examplecorp.example`;
const GLOBAL = { id: 0, roles: ['super_admin'] };
let officeA = 0;
let officeB = 0;

const run = (rows: Record<string, unknown>[], actor: any = GLOBAL) => new UserService().bulkImport(actor, rows);
const refusal = async (rows: Record<string, unknown>[], actor: any = GLOBAL) => {
  try {
    await run(rows, actor);
  } catch (e: any) {
    return e;
  }
  throw new Error('the import was expected to be refused');
};
const q = async (sql: string, replacements: Record<string, unknown> = {}) => {
  const [rows]: any = await sequelize.query(sql, { replacements });
  return rows as any[];
};
const count = async (table: string, where = '1=1') => Number((await q(`SELECT count(*)::int AS n FROM ${table} WHERE ${where}`))[0].n);
const tagged = `email LIKE '${TAG.toLowerCase()}-%@examplecorp.example'`;
const structure = async () => ({
  offices: await count('offices', `name LIKE '${TAG}%'`),
  departments: await count('departments', `office_id IN (SELECT id FROM offices WHERE name LIKE '${TAG}%')`),
  services: await count('services', `office_id IN (SELECT id FROM offices WHERE name LIKE '${TAG}%')`),
});

const cleanPeople = async () => {
  await sequelize.transaction(async (t) => {
    await sequelize.query(`SET LOCAL gms.platform_vault = 'unlocked'`, { transaction: t });
    const x = (sql: string) => sequelize.query(sql, { transaction: t });
    const users = `(SELECT id FROM users WHERE ${tagged})`;
    await x(`DELETE FROM service_hosts WHERE host_id IN (SELECT id FROM hosts WHERE user_id IN ${users})`);
    await x(`DELETE FROM host_profiles WHERE user_id IN ${users}`);
    await x(`DELETE FROM hosts WHERE user_id IN ${users}`);
    await x(`DELETE FROM guest_profiles WHERE user_id IN ${users}`);
    await x(`DELETE FROM user_roles WHERE user_id IN ${users}`);
    await x(`DELETE FROM users WHERE ${tagged}`);
  });
};
const cleanAll = async () => {
  await cleanPeople();
  await sequelize.transaction(async (t) => {
    await sequelize.query(`SET LOCAL gms.platform_vault = 'unlocked'`, { transaction: t });
    const x = (sql: string) => sequelize.query(sql, { transaction: t });
    const offices = `(SELECT id FROM offices WHERE name LIKE '${TAG}%')`;
    await x(`DELETE FROM service_hosts WHERE service_id IN (SELECT id FROM services WHERE office_id IN ${offices})`);
    await x(`DELETE FROM services WHERE office_id IN ${offices}`);
    await x(`DELETE FROM departments WHERE office_id IN ${offices}`);
    await x(`DELETE FROM offices WHERE name LIKE '${TAG}%'`);
  });
};

const personWith = async (key: string, roles: string[], officeId: number | null, status = 'ACTIVE') => {
  const [u]: any = await sequelize.query(
    `INSERT INTO users (full_name, email, password_hash, status, office_id, created_at, updated_at)
     VALUES ('Existing ${key}', :e, 'x', :s, :o, NOW(), NOW()) RETURNING id`,
    { replacements: { e: email(key), s: status, o: officeId } },
  );
  const id = Number(u[0].id);
  for (const role of roles) {
    await sequelize.query(`INSERT INTO user_roles (user_id, role_id) SELECT :u, id FROM roles WHERE name = :r`, { replacements: { u: id, r: role } });
  }
  return id;
};
const rolesOf = async (key: string) =>
  (await q(`SELECT r.name FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id WHERE u.email = :e ORDER BY r.name`, { e: email(key) })).map((r) => r.name);

describe('bulk user import: names must match what exists, and nothing is written unless everything does', () => {
  beforeAll(async () => {
    await sequelize.authenticate();
    await cleanAll();
    officeA = Number((await q(`INSERT INTO offices (name) VALUES ('${OFFICE_A}') RETURNING id`))[0].id);
    officeB = Number((await q(`INSERT INTO offices (name) VALUES ('${OFFICE_B}') RETURNING id`))[0].id);
    await q(`INSERT INTO offices (name, active) VALUES ('${OFFICE_CLOSED}', false)`);
    const deptA = Number((await q(`INSERT INTO departments (name, office_id) VALUES ('${TAG} dept A1', :o) RETURNING id`, { o: officeA }))[0].id);
    await q(`INSERT INTO departments (name, office_id) VALUES ('${TAG} dept A2', :o)`, { o: officeA });
    await q(`INSERT INTO departments (name, office_id) VALUES ('${TAG} dept B1', :o)`, { o: officeB });
    await q(`INSERT INTO services (name, office_id, department_id) VALUES ('${TAG} service A1', :o, :d)`, { o: officeA, d: deptA });
  }, 60000);

  beforeEach(async () => {
    await cleanPeople();
    mockSso.calls.length = 0;
    mockSso.failOn = null;
    mockRevoked.length = 0;
  }, 60000);

  afterAll(async () => {
    await cleanAll();
  }, 60000);

  const goodHost = (key: string, extra: Record<string, unknown> = {}) => ({
    full_name: `Host ${key}`,
    email: email(key),
    roles: 'host',
    office_name: OFFICE_A,
    department_name: `${TAG} dept A1`,
    ...extra,
  });

  it('refuses a misspelt office, names the closest one, and creates no office, department, service or person', async () => {
    const before = await structure();
    const e = await refusal([goodHost('typo', { office_name: `${TAG} offcie A` })]);
    expect(e.statusCode).toBe(400);
    expect(e.code).toBe('INVALID_INPUT');
    expect(e.message).toContain('nothing was imported');
    expect(e.details.rows).toHaveLength(1);
    expect(e.details.rows[0]).toMatchObject({ row: 2, email: email('typo') });
    expect(e.details.rows[0].message).toContain(`Did you mean "${OFFICE_A}"?`);
    expect(e.details.rows[0].message).toContain('never creates an office');
    expect(await structure()).toEqual(before);
    expect(await count('users', tagged)).toBe(0);
  });

  it('matches names ignoring case and extra spaces, and only that', async () => {
    await run([goodHost('loose', { office_name: `  ${OFFICE_A.toUpperCase()}  `, department_name: `${TAG}   DEPT a1` })]);
    const [row] = await q(`SELECT u.office_id, h.department_id, d.name AS dept FROM users u JOIN hosts h ON h.user_id = u.id JOIN departments d ON d.id = h.department_id WHERE u.email = :e`, { e: email('loose') });
    expect(Number(row.office_id)).toBe(officeA);
    expect(row.dept).toBe(`${TAG} dept A1`);
  });

  it('looks a department up inside the row\'s own office and says where a same-named one is', async () => {
    const e = await refusal([goodHost('wrongoffice', { department_name: `${TAG} dept B1` })]);
    expect(e.details.rows[0].message).toContain(`does not exist in ${OFFICE_A}`);
    expect(e.details.rows[0].message).toContain(OFFICE_B);
    expect(e.details.rows[0].message).toContain('never creates a department');
  });

  it('refuses an unknown service and lists the ones that exist', async () => {
    const e = await refusal([goodHost('svc', { services: `${TAG} service A1, ${TAG} service A9` })]);
    expect(e.details.rows).toHaveLength(1);
    expect(e.details.rows[0].message).toContain(`Service "${TAG} service A9" does not exist`);
    expect(e.details.rows[0].message).toContain(`${TAG} service A1`);
    expect(await structure()).toEqual({ offices: 3, departments: 3, services: 1 });
  });

  it('never invents a place for an empty cell: a host with no office, or no department, is refused', async () => {
    const e = await refusal([
      goodHost('nooffice', { office_name: '', department_name: '' }),
      goodHost('nodept', { department_name: '' }),
    ]);
    const messages = e.details.rows.map((r: any) => `${r.row}: ${r.message}`).join('\n');
    expect(messages).toContain('2: The office cell is empty');
    expect(messages).toContain('3: The department cell is empty');
    expect(await structure()).toEqual({ offices: 3, departments: 3, services: 1 });
  });

  it('refuses a deactivated office, an unknown role word, a bad address and a repeated address, all in one report', async () => {
    const e = await refusal([
      goodHost('closed', { office_name: OFFICE_CLOSED }),
      goodHost('roleword', { roles: 'host, wizard' }),
      { full_name: 'No Address', email: 'not-an-address', roles: 'guest' },
      goodHost('twice'),
      goodHost('twice', { email: email('TWICE').toUpperCase() }),
    ]);
    expect(e.message).toContain('4 rows need fixing');
    const by = (n: number) => e.details.rows.filter((r: any) => r.row === n).map((r: any) => r.message).join(' ');
    expect(by(2)).toContain('is deactivated');
    expect(by(3)).toContain('Unknown role: wizard');
    expect(by(4)).toContain('is not a valid email address');
    expect(by(6)).toContain('already on row 5');
    expect(by(5)).toBe(''); // the first of the two is fine; only the repeat is refused
    expect(e.details.rows.length).toBe(4);
  });

  it('is all or nothing: a good row ahead of a bad one is not kept', async () => {
    await expect(run([goodHost('fine'), goodHost('bad', { office_name: 'Nowhere' })])).rejects.toMatchObject({ statusCode: 400 });
    expect(await count('users', tagged)).toBe(0);
  });

  it('imports a clean file exactly as written: office, department, host record, services, guest details, name fallback', async () => {
    const before = await structure();
    const out = await run([
      goodHost('h1', { services: `  ${TAG} SERVICE a1 ` }),
      { email: email('g1'), roles: 'guest', company: 'Acme PLC', government_id: 'ID-5551' },
      { full_name: 'Rita Reception', email: email('r1'), roles: 'reception', office_name: OFFICE_B },
    ]);
    expect(out.map((r: any) => [r.email, r.action])).toEqual([[email('h1'), 'created'], [email('g1'), 'created'], [email('r1'), 'created']]);
    expect(await structure()).toEqual(before); // nothing was invented
    const [h] = await q(`SELECT h.office_id, d.name AS dept, (SELECT count(*)::int FROM service_hosts sh WHERE sh.host_id = h.id) AS svcs FROM users u JOIN hosts h ON h.user_id = u.id JOIN departments d ON d.id = h.department_id WHERE u.email = :e`, { e: email('h1') });
    expect(Number(h.office_id)).toBe(officeA);
    expect(h.dept).toBe(`${TAG} dept A1`);
    expect(h.svcs).toBe(1);
    const [g] = await q(`SELECT u.full_name, u.office_id, gp.company, gp.government_id FROM users u JOIN guest_profiles gp ON gp.user_id = u.id WHERE u.email = :e`, { e: email('g1') });
    expect(g).toMatchObject({ full_name: email('g1').split('@')[0], company: 'Acme PLC', government_id: 'ID-5551' });
    expect(g.office_id).toBeNull(); // a guest with no office cell is not put in a default office
    const [r] = await q(`SELECT office_id FROM users WHERE email = :e`, { e: email('r1') });
    expect(Number(r.office_id)).toBe(officeB);
    expect(await rolesOf('h1')).toEqual(['host']);
  });

  describe('an office-scoped administrator', () => {
    const scoped = () => ({ id: 0, roles: ['admin'], office_id: officeA });

    it('gets their own office for a blank office cell, and a department of it', async () => {
      await run([goodHost('mine', { office_name: '' })], scoped());
      const [row] = await q(`SELECT office_id FROM users WHERE email = :e`, { e: email('mine') });
      expect(Number(row.office_id)).toBe(officeA);
    });

    it('cannot import into another office (403 naming the row)', async () => {
      const e = await refusal([goodHost('theirs', { office_name: OFFICE_B, department_name: `${TAG} dept B1` })], scoped());
      expect(e.statusCode).toBe(403);
      expect(e.details.rows[0].message).toContain('only import people into your own office');
      expect(await count('users', tagged)).toBe(0);
    });

    it('cannot change a person who belongs to another office', async () => {
      await personWith('other', ['host'], officeB);
      const e = await refusal([{ email: email('other'), roles: 'reception', office_name: OFFICE_A }], scoped());
      expect(e.statusCode).toBe(403);
      expect(e.details.rows[0].message).toContain('outside your office');
      expect(await rolesOf('other')).toEqual(['host']);
    });
  });

  describe('a person who already exists', () => {
    it('keeps their name, office and roles when the cells are blank, and says nothing changed', async () => {
      await personWith('keep', ['reception'], officeA);
      const out = await run([{ email: email('keep'), roles: '', office_name: '', full_name: '' }]);
      expect(out[0]).toMatchObject({ action: 'unchanged' });
      const [row] = await q(`SELECT full_name, office_id FROM users WHERE email = :e`, { e: email('keep') });
      expect(row.full_name).toBe('Existing keep');
      expect(Number(row.office_id)).toBe(officeA);
      expect(await rolesOf('keep')).toEqual(['reception']);
      expect(mockSso.calls).toHaveLength(0);
      expect(mockRevoked).toHaveLength(0);
    });

    it('changes roles through SSO first and then ends their old sessions', async () => {
      const id = await personWith('promote', ['reception'], officeA);
      const out = await run([{ email: email('promote'), roles: 'reception, host', department_name: `${TAG} dept A1` }]);
      expect(out[0]).toMatchObject({ action: 'updated' });
      expect(out[0].changes).toEqual(expect.arrayContaining(['roles', 'department']));
      expect(await rolesOf('promote')).toEqual(['host', 'reception']);
      expect(mockSso.calls).toEqual([{ email: email('promote'), roles: ['reception', 'host'] }]);
      expect(mockRevoked).toEqual([id]);
    });

    it('is refused, with nothing imported, when SSO will not take the role change; SSO changes already made are put back', async () => {
      await personWith('ok1', ['guest'], null);
      await personWith('ok2', ['guest'], null);
      mockSso.failOn = email('ok2');
      const e = await refusal([
        goodHost('brandnew'),
        { email: email('ok1'), roles: 'reception', office_name: OFFICE_A },
        { email: email('ok2'), roles: 'reception', office_name: OFFICE_A },
      ]);
      expect(e.statusCode).toBe(502);
      expect(e.message).toContain('nothing was imported');
      expect(await count('users', `email = '${email('brandnew')}'`)).toBe(0);
      expect(await rolesOf('ok1')).toEqual(['guest']);
      // ok1 had been written to SSO before ok2 failed: it is written back to what it was (guest is not an SSO role, so none)
      expect(mockSso.calls).toEqual([
        { email: email('ok1'), roles: ['reception'] },
        { email: email('ok1'), roles: [] },
      ]);
      expect(mockRevoked).toHaveLength(0);
    });

    it('refuses a deactivated account, and does not move a host to another office without a department there', async () => {
      await personWith('off', ['host'], officeA, 'INACTIVE');
      const id = await personWith('mover', ['host'], officeA);
      await q(`INSERT INTO hosts (user_id, office_id, department_id) SELECT :u, :o, id FROM departments WHERE name = '${TAG} dept A1'`, { u: id, o: officeA });
      const e = await refusal([
        { email: email('off'), roles: 'host', office_name: OFFICE_A },
        { email: email('mover'), roles: 'host', office_name: OFFICE_B },
      ]);
      const by = (n: number) => e.details.rows.filter((r: any) => r.row === n).map((r: any) => r.message).join(' ');
      expect(by(2)).toContain('deactivated');
      expect(by(3)).toContain('needs a department there');
    });
  });

  it('refuses a role the importer may not grant, as a 403 naming the row', async () => {
    const e = await refusal([goodHost('fine2'), { email: email('grab2'), roles: 'super_admin' }], { id: 0, roles: ['admin'], office_id: officeA });
    expect(e.statusCode).toBe(403);
    expect(e.details.rows[0]).toMatchObject({ row: 3 });
    expect(e.details.rows[0].message).toContain('Only a super_admin can grant platform-wide super roles');
    expect(await count('users', tagged)).toBe(0);
  });
});
