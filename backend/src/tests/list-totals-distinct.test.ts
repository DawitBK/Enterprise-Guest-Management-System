/**
 * Found 2026-12-07 comparing each list's reported total with the rows in the database: the user, host and service lists use findAndCountAll over
 * collection includes (roles, hosts) without `distinct: true`, so the total counted JOINED rows. Measured on a copy of the dev data: hosts said 19
 * (there were 14), users 309 (304), services 155 (154). Every person with two roles or service with two hosts was counted twice, so the page count
 * was too high (hosts said 4 pages, there were 3) and the last page came back empty. Rows are created here and removed by tag.
 */
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { sequelize } from '../infrastructure/database/sequelize';
import { UserRepository } from '../modules/users/user.repository';
import { HostRepository } from '../modules/hosts/host.repository';
import { ServiceRepository } from '../modules/services/service.repository';

const TAG = 'TOTALS-TEST';
const email = (key: string) => `${TAG.toLowerCase()}-${key}@examplecorp.example`;

const cleanup = async () => {
  await sequelize.transaction(async (t) => {
    await sequelize.query(`SET LOCAL gms.platform_vault = 'unlocked'`, { transaction: t });
    const q = (sql: string) => sequelize.query(sql, { transaction: t });
    const users = `(SELECT id FROM users WHERE email LIKE '${TAG.toLowerCase()}-%@examplecorp.example')`;
    await q(`DELETE FROM service_hosts WHERE service_id IN (SELECT id FROM services WHERE name LIKE '${TAG} %')`);
    await q(`DELETE FROM services WHERE name LIKE '${TAG} %'`);
    await q(`DELETE FROM hosts WHERE user_id IN ${users}`);
    await q(`DELETE FROM user_roles WHERE user_id IN ${users}`);
    await q(`DELETE FROM users WHERE email LIKE '${TAG.toLowerCase()}-%@examplecorp.example'`);
    await q(`DELETE FROM departments WHERE name = '${TAG} department'`);
    await q(`DELETE FROM offices WHERE name = '${TAG} office'`);
  });
};

const one = async (sql: string, replacements: Record<string, unknown> = {}) => {
  const [rows]: any = await sequelize.query(sql, { replacements });
  return Number(rows[0].id);
};

describe('list totals count each record once, however many roles or hosts it has', () => {
  beforeAll(async () => {
    await sequelize.authenticate();
    await cleanup();
    const officeId = await one(`INSERT INTO offices (name) VALUES ('${TAG} office') RETURNING id`);
    const departmentId = await one(`INSERT INTO departments (name, office_id) VALUES ('${TAG} department', :o) RETURNING id`, { o: officeId });
    const hostIds: number[] = [];
    for (const key of ['a', 'b', 'c']) {
      const userId = await one(
        `INSERT INTO users (full_name, email, password_hash, status, created_at, updated_at) VALUES ('${TAG} ${key}', '${email(key)}', 'x', 'ACTIVE', NOW(), NOW()) RETURNING id`,
      );
      // two roles each: this is what doubled the counts
      await sequelize.query(`INSERT INTO user_roles (user_id, role_id) SELECT :u, id FROM roles WHERE name IN ('host', 'reception')`, { replacements: { u: userId } });
      hostIds.push(await one(`INSERT INTO hosts (user_id, office_id, department_id) VALUES (:u, :o, :d) RETURNING id`, { u: userId, o: officeId, d: departmentId }));
    }
    // one service offered by all three hosts: this is what doubled the service count
    const serviceId = await one(`INSERT INTO services (name, office_id, department_id) VALUES ('${TAG} service', :o, :d) RETURNING id`, { o: officeId, d: departmentId });
    for (const hostId of hostIds) await sequelize.query(`INSERT INTO service_hosts (service_id, host_id, created_at, updated_at) VALUES (:s, :h, NOW(), NOW())`, { replacements: { s: serviceId, h: hostId } });
  }, 60000);

  afterAll(async () => {
    await cleanup();
  }, 60000);

  it('users: 3 people with 2 roles each are 3, not 6', async () => {
    const result: any = await new UserRepository().findAll({}, 20, 0, TAG.toLowerCase());
    expect(result.rows).toHaveLength(3);
    expect(result.count).toBe(3);
  });

  it('hosts: 3 hosts whose people have 2 roles each are 3, not 6', async () => {
    const result: any = await new HostRepository().findAll({ search: TAG.toLowerCase(), limit: 20, page: 1 });
    expect(result.rows).toHaveLength(3);
    expect(result.count).toBe(3);
  });

  it('services: 1 service offered by 3 hosts is 1, not 3', async () => {
    const result: any = await new ServiceRepository().findAllPaginated(20, 0, false, TAG);
    expect(result.rows).toHaveLength(1);
    expect(result.count).toBe(1);
  });

  it('services by office: the same service is 1 on its office list', async () => {
    const [rows]: any = await sequelize.query(`SELECT id FROM offices WHERE name = '${TAG} office'`);
    const result: any = await new ServiceRepository().findByOfficePaginated(Number(rows[0].id), 20, 0, false, TAG);
    expect(result.rows).toHaveLength(1);
    expect(result.count).toBe(1);
  });
});
