/**
 * Found 2026-12-07 on the admin Departments screen: the edit form offered a different Parent Office, the save answered 200 "Department updated",
 * and the department stayed where it was (the update schema had no office_id, so zod dropped the field). A department is not moved between
 * offices (its services, hosts and visits are filed under the office it was created in), so the API now says so instead of pretending.
 * Rows are created here and removed by tag.
 */
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { sequelize } from '../infrastructure/database/sequelize';
import '../infrastructure/database/models'; // registers the associations (Department includes Office)
import { DepartmentService } from '../modules/departments/department.service';
import { updateDepartmentSchema } from '../modules/departments/department.schema';

const TAG = 'DEPMOVE-TEST';
const actor = { id: 0, roles: ['super_admin'] };

const cleanup = async () => {
  await sequelize.transaction(async (t) => {
    await sequelize.query(`SET LOCAL gms.platform_vault = 'unlocked'`, { transaction: t });
    await sequelize.query(`DELETE FROM departments WHERE name LIKE '${TAG}%'`, { transaction: t });
    await sequelize.query(`DELETE FROM offices WHERE name LIKE '${TAG}%'`, { transaction: t });
  });
};

const one = async (sql: string, replacements: Record<string, unknown> = {}) => {
  const [rows]: any = await sequelize.query(sql, { replacements });
  return Number(rows[0].id);
};

describe('a department cannot be moved to another office, and says so', () => {
  let officeA = 0;
  let officeB = 0;
  let departmentId = 0;
  const service = new DepartmentService();
  const officeOf = async () => {
    const [rows]: any = await sequelize.query(`SELECT office_id FROM departments WHERE id = :id`, { replacements: { id: departmentId } });
    return Number(rows[0].office_id);
  };

  beforeAll(async () => {
    await sequelize.authenticate();
    await cleanup();
    officeA = await one(`INSERT INTO offices (name) VALUES ('${TAG} A') RETURNING id`);
    officeB = await one(`INSERT INTO offices (name) VALUES ('${TAG} B') RETURNING id`);
    departmentId = await one(`INSERT INTO departments (name, office_id) VALUES ('${TAG} dept', :o) RETURNING id`, { o: officeA });
  }, 60000);

  afterAll(async () => {
    await cleanup();
  }, 60000);

  it('the update schema keeps office_id so the request reaches the rule (it used to be stripped)', () => {
    const parsed: any = updateDepartmentSchema.safeParse({ body: { name: 'Finance', office_id: 5 } });
    expect(parsed.success).toBe(true);
    expect(parsed.data.body.office_id).toBe(5);
  });

  it('naming a different office is refused with a 400 and a reason, and nothing changes', async () => {
    await expect(service.updateDepartment(departmentId, { name: `${TAG} dept`, office_id: officeB }, actor)).rejects.toMatchObject({
      statusCode: 400,
      message: expect.stringContaining('cannot be moved to another office'),
    });
    expect(await officeOf()).toBe(officeA);
  });

  it('naming the office it already has, or none, still renames it', async () => {
    await service.updateDepartment(departmentId, { name: `${TAG} dept two`, office_id: officeA }, actor);
    await service.updateDepartment(departmentId, { name: `${TAG} dept three` }, actor);
    const [rows]: any = await sequelize.query(`SELECT name, office_id FROM departments WHERE id = :id`, { replacements: { id: departmentId } });
    expect(rows[0].name).toBe(`${TAG} dept three`);
    expect(Number(rows[0].office_id)).toBe(officeA);
  });
});
