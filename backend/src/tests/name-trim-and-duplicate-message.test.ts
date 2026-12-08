/**
 * Found 2026-12-07 on the admin Departments screen, as a global administrator:
 *  1. A department named with only spaces was saved. The schemas read `.min(2)` on the raw text, and "   " is three characters. Offices (name,
 *     address, city, country) and services had the same gap. The names are now trimmed before the length rule, and the trimmed text is what is stored.
 *  2. Saving a department name that already exists in the office answered "Office id already exists and must be unique." The unique index is over
 *     (office_id, name) and the handler reported the first column. It now says what is repeated.
 * Rows are created here and removed by tag.
 */
import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';
import { sequelize } from '../infrastructure/database/sequelize';
import '../infrastructure/database/models';
import { createDepartmentSchema, updateDepartmentSchema } from '../modules/departments/department.schema';
import { createOfficeSchema, updateOfficeSchema } from '../modules/offices/office.schema';
import { createServiceSchema, updateServiceSchema } from '../modules/services/service.schema';
import { errorHandler } from '../shared/middleware/errorHandler';

const TAG = 'TRIMDUP-TEST';
const office = { name: 'Main', address: '12 Long Street', city: 'Addis', country: 'Exampleland', timezone: 'Etc/GMT-3', latitude: 9, longitude: 38 };

describe('names are trimmed before the length rule', () => {
  it.each([
    ['department create', () => createDepartmentSchema.safeParse({ body: { name: '   ', office_id: 3 } })],
    ['department update', () => updateDepartmentSchema.safeParse({ body: { name: '     ' } })],
    ['office create (name)', () => createOfficeSchema.safeParse({ body: { ...office, name: '   ' } })],
    ['office create (city)', () => createOfficeSchema.safeParse({ body: { ...office, city: '   ' } })],
    ['office create (address)', () => createOfficeSchema.safeParse({ body: { ...office, address: '        ' } })],
    ['office update', () => updateOfficeSchema.safeParse({ body: { name: '   ' } })],
    ['service create', () => createServiceSchema.safeParse({ body: { name: '   ', department_id: 1, office_id: 1 } })],
    ['service update', () => updateServiceSchema.safeParse({ body: { name: '   ' } })],
  ])('%s: a name of only spaces is refused', (_label, run) => {
    expect(run().success).toBe(false);
  });

  it('padding is removed from what is stored', () => {
    const dept: any = createDepartmentSchema.safeParse({ body: { name: '  Finance  ', office_id: 3 } });
    expect(dept.data.body.name).toBe('Finance');
    const off: any = createOfficeSchema.safeParse({ body: { ...office, name: '  Main  ', city: ' Addis ' } });
    expect(off.data.body.name).toBe('Main');
    expect(off.data.body.city).toBe('Addis');
    const svc: any = createServiceSchema.safeParse({ body: { name: '  Visa  ', department_id: 1, office_id: 1 } });
    expect(svc.data.body.name).toBe('Visa');
  });
});

describe('a repeated name says what is repeated', () => {
  const cleanup = async () => {
    await sequelize.transaction(async (t) => {
      await sequelize.query(`SET LOCAL gms.platform_vault = 'unlocked'`, { transaction: t });
      await sequelize.query(`DELETE FROM services WHERE name LIKE '${TAG}%'`, { transaction: t });
      await sequelize.query(`DELETE FROM departments WHERE name LIKE '${TAG}%'`, { transaction: t });
      await sequelize.query(`DELETE FROM offices WHERE name LIKE '${TAG}%'`, { transaction: t });
    });
  };
  const one = async (sql: string, replacements: Record<string, unknown> = {}) => {
    const [rows]: any = await sequelize.query(sql, { replacements });
    return Number(rows[0].id);
  };
  /** Run the real database violation through the real handler and return what the client would see. */
  const answerFor = async (sql: string, replacements: Record<string, unknown> = {}) => {
    let caught: any;
    try {
      await sequelize.query(sql, { replacements });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeDefined();
    const res: any = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis(), setHeader: jest.fn() };
    errorHandler(caught, { requestId: 'test' } as any, res, jest.fn() as any);
    return { status: res.status.mock.calls[0][0] as number, body: res.json.mock.calls[0][0] as any };
  };
  let officeId = 0;
  let departmentId = 0;

  beforeAll(async () => {
    await sequelize.authenticate();
    await cleanup();
    officeId = await one(`INSERT INTO offices (name) VALUES ('${TAG} office') RETURNING id`);
    departmentId = await one(`INSERT INTO departments (name, office_id) VALUES ('${TAG} dept', :o) RETURNING id`, { o: officeId });
    await one(`INSERT INTO services (name, office_id, department_id) VALUES ('${TAG} service', :o, :d) RETURNING id`, { o: officeId, d: departmentId });
  }, 60000);

  afterAll(async () => {
    await cleanup();
  }, 60000);

  it('department name in an office', async () => {
    const { status, body } = await answerFor(`INSERT INTO departments (name, office_id) VALUES ('${TAG} dept', :o)`, { o: officeId });
    expect(status).toBe(409);
    expect(body.error.code).toBe('DUPLICATE_ENTRY');
    expect(body.error.message).toBe('A department with this name already exists in this office.');
    expect(body.error.message).not.toMatch(/office id/i);
  });

  it('service name in a department', async () => {
    const { status, body } = await answerFor(`INSERT INTO services (name, office_id, department_id) VALUES ('${TAG} service', :o, :d)`, { o: officeId, d: departmentId });
    expect(status).toBe(409);
    expect(body.error.message).toBe('A service with this name already exists in this department.');
  });

  it('office name', async () => {
    const { status, body } = await answerFor(`INSERT INTO offices (name) VALUES ('${TAG} office')`);
    expect(status).toBe(409);
    expect(body.error.message).toBe('An office with this name already exists.');
  });
});
