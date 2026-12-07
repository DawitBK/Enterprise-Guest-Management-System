/**
 * The platform administrator is invisible, invincible and omnipotent in GMS (owner requirement, final, 2026-12-03; shared/auth/platform-admin.ts).
 * On 2026-12-03 an audit found that only the staff list hid it: the audit log, visit history, approvals, messages and every join that prints a
 * name could say that such an account acts here.
 *
 * What is proven here, and how:
 *  - the masking rule and the response middleware (pure, no database);
 *  - the audit endpoint end to end, over real HTTP and the real test database, as an ordinary administrator and as the platform account: its rows,
 *    its name, its email, its id, the total and the gaps in ids are not there for the first and are all there for the second;
 *  - the database guard (migration 20261203000000): deleting, soft-deleting, disabling and renaming it are refused, ordinary updates are not, and the
 *    vault setting is the one way through;
 *  - the role writer SSO uses and the user service refuse to touch it.
 * The rows it creates are removed at the end (through the vault, which is the only way a protected row can be deleted).
 */
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { QueryTypes } from 'sequelize';
import app from '../app';
import { appConfig } from '../config/app.config';
import { sequelize } from '../infrastructure/database/sequelize';
import { applySsoRoleSet } from '../modules/auth/sso-role-writer';
import { UserService } from '../modules/users/user.service';
import { OperationsService } from '../modules/operations/operations.service';
import { invalidatePlatformAdminIdentity, maskPlatformAdminResponses } from '../shared/middleware/platformAdminMask';
import {
  NEUTRAL_ACTOR_NAME,
  hideFromAuditWhere,
  isPlatformAdminEmail,
  maskPlatformAdminDeep,
} from '../shared/auth/platform-admin';

const PA_EMAIL = 'pa-1111111111111111111111111111aaaa@platform.invalid';
const ORDINARY_EMAIL = 'ordinary-admin-invisible-test@examplecorp.example';

describe('maskPlatformAdminDeep', () => {
  it('turns a user object that names the platform administrator into an ordinary administrator, in every shape the API uses', () => {
    const masked: any = maskPlatformAdminDeep({
      approver: { id: 9, full_name: 'Platform Owner', email: PA_EMAIL, phone: '+1555900000000' },
      escalated_by_name: 'Platform Owner',
      escalated_by_email: PA_EMAIL,
      sender: { id: 9, full_name: 'Platform Owner', email: PA_EMAIL },
      host: { id: 3, full_name: 'Real Host', email: 'host@examplecorp.example' },
    });
    expect(masked.approver).toMatchObject({ id: 9, full_name: NEUTRAL_ACTOR_NAME, email: '', phone: null });
    expect(masked.escalated_by_name).toBe(NEUTRAL_ACTOR_NAME);
    expect(masked.escalated_by_email).toBe('');
    expect(masked.sender).toMatchObject({ full_name: NEUTRAL_ACTOR_NAME, email: '' });
    expect(masked.host).toEqual({ id: 3, full_name: 'Real Host', email: 'host@examplecorp.example' });
    expect(JSON.stringify(masked)).not.toMatch(/platform\.invalid|Platform Owner/i);
  });

  it('drops what the platform administrator did from the log-like lists, and keeps every other entry', () => {
    const masked: any = maskPlatformAdminDeep({
      audit_logs: [
        { id: 1, action: 'visit.approve', user: { id: 9, name: 'Platform Owner', email: PA_EMAIL } },
        { id: 2, action: 'visit.checkin', user: { id: 4, name: 'Reception', email: 'reception@examplecorp.example' } },
        { id: 3, action: 'visit.note', user_email: PA_EMAIL, user_name: 'Platform Owner' },
        { id: 4, action: 'system.tick', user: null },
      ],
      history: [{ id: 7, actor: { email: PA_EMAIL } }, { id: 8, actor: { email: 'x@y.example' } }],
    });
    expect(masked.audit_logs.map((e: any) => e.id)).toEqual([2, 4]);
    expect(masked.history.map((e: any) => e.id)).toEqual([8]);
  });

  it('leaves everything else exactly as it is, never changes its argument, and handles dates, nulls and nesting', () => {
    const when = new Date('2026-12-03T09:00:00.000Z');
    const input = { when, n: null, list: [1, 'two', { three: 3 }], user: { email: 'someone@examplecorp.example', full_name: 'Someone' } };
    const copy = JSON.stringify(input);
    expect(maskPlatformAdminDeep(input)).toEqual(input);
    expect(JSON.stringify(input)).toBe(copy);
    const deep: any = maskPlatformAdminDeep({ a: [{ b: { c: { email: PA_EMAIL, full_name: 'P' } } }] });
    expect(deep.a[0].b.c).toMatchObject({ email: '', full_name: NEUTRAL_ACTOR_NAME });
  });

  it('reads a marker case-insensitively and nothing else as the platform administrator', () => {
    expect(isPlatformAdminEmail(PA_EMAIL.toUpperCase())).toBe(true);
    expect(isPlatformAdminEmail('platform.invalid@gmail.com')).toBe(false);
    expect(hideFromAuditWhere()).toHaveLength(2);
  });
});

describe('the recent-activity sentence', () => {
  // formatRecentActivity builds "Decision recorded by <name>" on the server, from the stored name, before any reply mask runs (the mask only blanks a
  // field that IS the name, not a name inside a sentence). It is private and pure, so it is called without constructing the service.
  const sentence = (approver: { email: string; full_name: string } | null) => {
    const approval = { id: 1, status: 'APPROVED', reason: null, created_at: new Date('2026-12-05T10:00:00Z'), approver };
    const out = (OperationsService.prototype as any).formatRecentActivity.call({}, { visits: [], approvals: [approval], credentials: [] }, 10);
    return out[0].detail as string;
  };

  it('names an ordinary approver and never the platform administrator', () => {
    expect(sentence({ email: 'abebe@example.test', full_name: 'Abebe Kebede' })).toBe('Decision recorded by Abebe Kebede.');
    const hidden = sentence({ email: PA_EMAIL, full_name: 'Platform Owner' });
    expect(hidden).toBe('Decision recorded by An administrator.');
    expect(hidden).not.toMatch(/Platform Owner|platform\.invalid/);
    expect(sentence(null)).toBe('Decision recorded by staff member.');
  });
});

describe('the response middleware', () => {
  const build = (viewerEmail?: string) => {
    const a = express();
    a.use((req, _res, next) => {
      if (viewerEmail) (req as any).user = { id: 1, email: viewerEmail };
      next();
    });
    a.use(maskPlatformAdminResponses);
    a.get('/x', (_req, res) => {
      res.json({ data: { approver: { full_name: 'Platform Owner', email: PA_EMAIL }, audit_logs: [{ id: 1, user: { email: PA_EMAIL } }, { id: 2 }] } });
    });
    return a;
  };

  it('masks the reply for an ordinary administrator and for somebody not signed in', async () => {
    for (const viewer of [ORDINARY_EMAIL, undefined]) {
      const res = await request(build(viewer)).get('/x');
      expect(res.body.data.approver).toEqual({ full_name: NEUTRAL_ACTOR_NAME, email: '' });
      expect(res.body.data.audit_logs).toEqual([{ id: 2 }]);
    }
  });

  it('shows the platform administrator everything, including itself', async () => {
    const res = await request(build(PA_EMAIL)).get('/x');
    expect(res.body.data.approver.email).toBe(PA_EMAIL);
    expect(res.body.data.audit_logs).toHaveLength(2);
  });
});

describe('the role writer SSO uses', () => {
  it('answers as for an unknown person and touches nothing for the platform administrator', async () => {
    let touched = false;
    const spy = async () => {
      touched = true;
      throw new Error('must not be called');
    };
    const deps: any = { runInTransaction: spy, findUserByEmail: spy, findExistingRoleNames: spy, resolveUserOfficeId: spy, replaceUserRoles: spy, audit: spy, revokeSessions: spy };
    expect(await applySsoRoleSet(deps, { email: PA_EMAIL, roles: ['guest'], actor: 'sso' })).toBeNull();
    expect(await applySsoRoleSet(deps, { email: `  ${PA_EMAIL.toUpperCase()} `, roles: ['admin'], actor: 'sso' })).toBeNull();
    expect(touched).toBe(false);
  });
});

describe('the user service and the account acting on itself', () => {
  const build = (found: Record<string, unknown>) => {
    const service = new UserService();
    (service as any).repository = { findById: async () => found, findByIdWithDeleted: async () => found, softDelete: async () => 1 };
    return service;
  };
  const row = { id: 99, email: PA_EMAIL, full_name: 'P', office_id: null, roles: [{ name: 'super_admin' }] };
  const self = { id: 99, roles: ['super_admin'] };

  it('cannot delete, disable, rename or de-role itself, with an answer that names nothing', async () => {
    await expect(build(row).removeUser(99, self)).rejects.toMatchObject({ statusCode: 403, message: 'This account cannot be changed that way.' });
    await expect(build(row).updateUser(99, self, { status: 'INACTIVE' })).rejects.toMatchObject({ statusCode: 403 });
    await expect(build(row).updateUser(99, self, { active: false })).rejects.toMatchObject({ statusCode: 403 });
    await expect(build(row).updateUser(99, self, { email: 'real@examplecorp.example' })).rejects.toMatchObject({ statusCode: 403 });
    await expect(build(row).setUserRoles(99, ['host'], self)).rejects.toMatchObject({ statusCode: 403 });
  });

  it('every other administrator still gets "not found", not "forbidden" (which would confirm it exists)', async () => {
    await expect(build(row).removeUser(99, { id: 1, roles: ['super_admin'] })).rejects.toMatchObject({ statusCode: 404 });
    await expect(build(row).updateUser(99, { id: 1, roles: ['admin'], office_id: 2 }, { status: 'INACTIVE' })).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('over HTTP and the real database', () => {
  let paId = 0;
  let ordinaryId = 0;
  const tokenFor = (id: number, email: string, roles: string[]) =>
    jwt.sign({ id, email, roles }, appConfig.jwt.secret as string, { algorithm: 'HS256', expiresIn: '5m' });
  const makeUser = async (email: string, name: string) => {
    const [rows]: any = await sequelize.query(
      `INSERT INTO users (full_name, email, password_hash, status, created_at, updated_at) VALUES (:name, :email, 'x', 'ACTIVE', NOW(), NOW()) RETURNING id`,
      { replacements: { name, email } },
    );
    return Number(rows[0].id);
  };
  const audit = (userId: number | null, action: string, entity = 'Visit', entityId = '1') =>
    sequelize.query(
      `INSERT INTO audit_logs (user_id, action, entity, entity_id, created_at) VALUES (:userId, :action, :entity, :entityId, NOW())`,
      { replacements: { userId, action, entity, entityId } },
    );
  const list = (token: string, query = '') => request(app).get(`/api/v1/operations/audit-logs?limit=100${query}`).set('Authorization', `Bearer ${token}`);

  beforeAll(async () => {
    await sequelize.authenticate();
    await sequelize.query(`DELETE FROM audit_logs WHERE action LIKE 'invisible-test.%'`);
    paId = await makeUser(PA_EMAIL, 'Platform Owner');
    ordinaryId = await makeUser(ORDINARY_EMAIL, 'Ordinary Admin');
    // The account as a host and as a guest too: it must be in neither list.
    await sequelize.query(`INSERT INTO hosts (user_id) VALUES (:id)`, { replacements: { id: paId } });
    await sequelize.query(`INSERT INTO guest_profiles (user_id) VALUES (:id)`, { replacements: { id: paId } });
    await audit(paId, 'invisible-test.by-platform');
    await audit(ordinaryId, 'invisible-test.by-ordinary-1');
    await audit(paId, 'invisible-test.by-platform-2');
    await audit(ordinaryId, 'invisible-test.by-ordinary-2');
    await audit(null, 'invisible-test.by-system');
    await audit(ordinaryId, 'invisible-test.about-platform', 'User', String(paId));
    invalidatePlatformAdminIdentity();
  }, 60000);

  afterAll(async () => {
    // The vault is the only way through the database guard, which is also how the test proves it.
    await sequelize.transaction(async (t) => {
      await sequelize.query(`SET LOCAL gms.platform_vault = 'unlocked'`, { transaction: t });
      await sequelize.query(`DELETE FROM audit_logs WHERE action LIKE 'invisible-test.%'`, { transaction: t });
      await sequelize.query(`DELETE FROM visits WHERE reference_number LIKE 'INVIS-TEST-%'`, { transaction: t });
      await sequelize.query(`DELETE FROM offices WHERE name = 'INVIS-TEST office'`, { transaction: t });
      await sequelize.query(`DELETE FROM departments WHERE name = 'INVIS-TEST department'`, { transaction: t });
      await sequelize.query(`DELETE FROM hosts WHERE user_id = :id`, { replacements: { id: ordinaryId }, transaction: t });
      await sequelize.query(`DELETE FROM hosts WHERE user_id = :id`, { replacements: { id: paId }, transaction: t });
      await sequelize.query(`DELETE FROM guest_profiles WHERE user_id = :id`, { replacements: { id: paId }, transaction: t });
      await sequelize.query(`DELETE FROM users WHERE id IN (:ids)`, { replacements: { ids: [paId, ordinaryId] }, transaction: t });
    });
    invalidatePlatformAdminIdentity();
  }, 60000);

  it('the audit log shows an ordinary administrator no row the platform account made or is the subject of, and counts only what they can see', async () => {
    const res = await list(tokenFor(ordinaryId, ORDINARY_EMAIL, ['super_admin']), '&action=invisible-test.by-platform');
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([]);
    expect(res.body.meta.total).toBe(0);

    const all = await list(tokenFor(ordinaryId, ORDINARY_EMAIL, ['super_admin']));
    const mine = all.body.data.filter((r: any) => String(r.action).startsWith('invisible-test.'));
    expect(mine.map((r: any) => r.action).sort()).toEqual(['invisible-test.by-ordinary-1', 'invisible-test.by-ordinary-2', 'invisible-test.by-system']);
    const body = JSON.stringify(all.body);
    expect(body).not.toContain(PA_EMAIL);
    expect(body).not.toMatch(/platform\.invalid|Platform Owner|by-platform|about-platform/);
    // The total is the viewer's own: the count of the rows they were shown, not of the table.
    const onlyTest = await list(tokenFor(ordinaryId, ORDINARY_EMAIL, ['super_admin']), '&action=invisible-test.by-ordinary-1');
    expect(onlyTest.body.meta.total).toBe(1);
  });

  it('gives an ordinary administrator no row id that counts up (a hidden row would be a gap in it)', async () => {
    const res = await list(tokenFor(ordinaryId, ORDINARY_EMAIL, ['super_admin']));
    const shown = res.body.data.filter((r: any) => String(r.action).startsWith('invisible-test.'));
    expect(shown.length).toBe(3);
    for (const row of shown) expect(String(row.id)).toMatch(/^[0-9a-f]{16}$/);
    // Opaque but stable: the same row is the same token on the next read.
    const again = await list(tokenFor(ordinaryId, ORDINARY_EMAIL, ['super_admin']));
    expect(again.body.data.map((r: any) => r.id)).toEqual(res.body.data.map((r: any) => r.id));
  });

  it('shows the platform account everything, including its own rows, its own name and the real ids', async () => {
    const res = await list(tokenFor(paId, PA_EMAIL, ['super_admin']));
    const mine = res.body.data.filter((r: any) => String(r.action).startsWith('invisible-test.'));
    expect(mine.map((r: any) => r.action).sort()).toEqual([
      'invisible-test.about-platform',
      'invisible-test.by-ordinary-1',
      'invisible-test.by-ordinary-2',
      'invisible-test.by-platform',
      'invisible-test.by-platform-2',
      'invisible-test.by-system',
    ]);
    const own = mine.find((r: any) => r.action === 'invisible-test.by-platform');
    expect(own.user_email).toBe(PA_EMAIL);
    expect(typeof own.id === 'number' || /^\d+$/.test(String(own.id))).toBe(true);
  });

  it('the mask also finds the account in a FLAT field (a name with no email beside it) and by id, learned from the database', async () => {
    const a = express();
    a.use((req, _res, next) => {
      const who = req.header('x-test-viewer');
      if (who) (req as any).user = { id: 1, email: who };
      next();
    });
    a.use(maskPlatformAdminResponses);
    a.get('/flat', (_req, res) => {
      res.json({
        data: {
          escalated_by_name: 'Platform Owner',
          assigned_by_name: 'Ordinary Admin',
          escalatedBy: { id: paId, full_name: 'Platform Owner' },
          audit_logs: [{ id: 1, action: 'a', user_id: paId }, { id: 2, action: 'b', user_id: ordinaryId }],
        },
      });
    });
    const seen = (await request(a).get('/flat').set('x-test-viewer', ORDINARY_EMAIL)).body.data;
    expect(seen.escalated_by_name).toBe(NEUTRAL_ACTOR_NAME);
    expect(seen.assigned_by_name).toBe('Ordinary Admin');
    expect(seen.escalatedBy).toMatchObject({ full_name: NEUTRAL_ACTOR_NAME });
    expect(seen.audit_logs.map((e: any) => e.id)).toEqual([2]);
    const own = (await request(a).get('/flat').set('x-test-viewer', PA_EMAIL)).body.data;
    expect(own.escalated_by_name).toBe('Platform Owner');
    expect(own.audit_logs).toHaveLength(2);
  });

  it('a page of guests with nobody on it is an empty list, not an error (found by this very test on a freshly seeded database)', async () => {
    const token = tokenFor(ordinaryId, ORDINARY_EMAIL, ['super_admin']);
    // A search that nobody can match: the page is empty whatever the database holds. It used to run `WHERE guest_id IN ()` and answer 400.
    const res = await request(app).get('/api/v1/guests?limit=100&q=zzzz-nobody-has-this-name-9f3a').set('Authorization', `Bearer ${token}`);
    if (res.status !== 200) throw new Error(`answered ${res.status} ${JSON.stringify(res.body)}`);
    expect(res.body.data).toEqual([]);
  });

  it('the platform account is in neither the host list nor the guest list, even holding a host and a guest profile', async () => {
    const token = tokenFor(ordinaryId, ORDINARY_EMAIL, ['super_admin']);
    for (const path of ['/api/v1/hosts?limit=100', '/api/v1/guests?limit=100']) {
      const res = await request(app).get(path).set('Authorization', `Bearer ${token}`);
      if (res.status !== 200) throw new Error(`${path} answered ${res.status} ${JSON.stringify(res.body)}`);
      const text = JSON.stringify(res.body);
      expect(text).not.toMatch(/platform\.invalid|Platform Owner/);
      expect(text).not.toContain(`"user_id":${paId},`);
    }
    // Searching for it by name finds nobody.
    const found = await request(app).get('/api/v1/hosts?search=Platform%20Owner').set('Authorization', `Bearer ${token}`);
    expect(found.status).toBe(200);
    expect(JSON.stringify(found.body)).not.toMatch(/Platform Owner|administrator/i);
  });

  it('searching visits by the platform account name or address finds no visit it hosts, and the same search still finds an ordinary host visit', async () => {
    // Own rows, so the test holds on an empty database too (CI's): removed in afterAll.
    const [[office]]: any = await sequelize.query(`INSERT INTO offices (name) VALUES ('INVIS-TEST office') RETURNING id`);
    const [[department]]: any = await sequelize.query(`INSERT INTO departments (name) VALUES ('INVIS-TEST department') RETURNING id`);
    const [[paHost]]: any = await sequelize.query('SELECT id FROM hosts WHERE user_id = :id', { replacements: { id: paId } });
    const [ordinaryHostRows]: any = await sequelize.query('INSERT INTO hosts (user_id) VALUES (:id) RETURNING id', { replacements: { id: ordinaryId } });
    const visit = (host: number, ref: string) =>
      sequelize.query(
        `INSERT INTO visits (guest_id, department_id, office_id, assigned_host_id, reference_number, created_at, updated_at) VALUES (:guest, :dept, :office, :host, :ref, NOW(), NOW())`,
        { replacements: { guest: ordinaryId, dept: department.id, office: office.id, host, ref } },
      );
    await visit(Number(paHost.id), 'INVIS-TEST-PA');
    await visit(Number(ordinaryHostRows[0].id), 'INVIS-TEST-ORD');
    const token = tokenFor(ordinaryId, ORDINARY_EMAIL, ['super_admin']);
    const search = async (q: string) => {
      const res = await request(app).get(`/api/v1/visits?limit=50&q=${encodeURIComponent(q)}`).set('Authorization', `Bearer ${token}`);
      if (res.status !== 200) throw new Error(`visit search answered ${res.status} ${JSON.stringify(res.body)}`);
      return JSON.stringify(res.body);
    };
    // Control: the search works for an ordinary host, by name and by address.
    expect(await search('Ordinary Admin')).toContain('INVIS-TEST-ORD');
    expect(await search(ORDINARY_EMAIL)).toContain('INVIS-TEST-ORD');
    // The platform account hosts a visit, but typing its name or address brings nothing up.
    expect(await search('Platform Owner')).not.toContain('INVIS-TEST-PA');
    expect(await search(PA_EMAIL)).not.toContain('INVIS-TEST-PA');
    expect(await search('platform.invalid')).not.toContain('INVIS-TEST-PA');
  });

  it('omnipotent: the platform account is never refused anything an ordinary global administrator may read, across the whole read surface', async () => {
    const paths = [
      '/api/v1/users?limit=5', '/api/v1/users/profile', '/api/v1/visits?limit=5', '/api/v1/offices', '/api/v1/departments', '/api/v1/services',
      '/api/v1/hosts', '/api/v1/guests?limit=5', '/api/v1/notifications', '/api/v1/operations/dashboard', '/api/v1/operations/reports',
      '/api/v1/operations/audit-logs', '/api/v1/operations/host-board', '/api/v1/operations/integration-health', '/api/v1/operations/integrations',
      '/api/v1/license/status', '/api/v1/auth/me',
    ];
    const pa = tokenFor(paId, PA_EMAIL, ['super_admin']);
    const ordinary = tokenFor(ordinaryId, ORDINARY_EMAIL, ['super_admin']);
    const seen: Record<string, [number, number]> = {};
    const worse: string[] = [];
    for (const path of paths) {
      const a = await request(app).get(path).set('Authorization', `Bearer ${pa}`);
      const b = await request(app).get(path).set('Authorization', `Bearer ${ordinary}`);
      seen[path] = [a.status, b.status];
      // A server error for the platform account, or a refusal an ordinary global administrator does not get, is the failure.
      if (a.status >= 500 || (b.status < 400 && a.status >= 400)) worse.push(`${path}: platform ${a.status}, ordinary ${b.status}`);
    }
    expect(worse).toEqual([]);
    // Not vacuous: most of the surface answers 200 to both.
    expect(Object.values(seen).filter(([a, b]) => a === 200 && b === 200).length).toBeGreaterThanOrEqual(10);
  });

  it('is still refused to somebody without the role, whoever they are', async () => {
    const res = await list(tokenFor(ordinaryId, ORDINARY_EMAIL, ['guest']));
    expect(res.status).toBe(403);
  });

  it('the database refuses to delete, soft-delete, disable or rename the platform account, and lets ordinary updates through', async () => {
    const refused = async (sql: string) => {
      await expect(sequelize.query(sql, { replacements: { id: paId } })).rejects.toMatchObject({ original: { code: '42501' } });
    };
    await refused(`DELETE FROM users WHERE id = :id`);
    await refused(`UPDATE users SET deleted_at = NOW() WHERE id = :id`);
    await refused(`UPDATE users SET status = 'INACTIVE' WHERE id = :id`);
    await refused(`UPDATE users SET email = 'someone@examplecorp.example' WHERE id = :id`);
    // Everything an ordinary sign-in or profile edit does is untouched.
    await sequelize.query(`UPDATE users SET full_name = 'Platform Owner', last_seen = NOW() WHERE id = :id`, { replacements: { id: paId } });
    await sequelize.query(`UPDATE users SET email = :e WHERE id = :id`, { replacements: { id: paId, e: PA_EMAIL.toUpperCase() } });
    const [row] = await sequelize.query<{ status: string; deleted_at: unknown }>(`SELECT status::text AS status, deleted_at FROM users WHERE id = :id`, { replacements: { id: paId }, type: QueryTypes.SELECT });
    expect(row).toMatchObject({ status: 'ACTIVE', deleted_at: null });
    // An ordinary account is not guarded at all.
    await sequelize.query(`UPDATE users SET status = 'INACTIVE' WHERE id = :id`, { replacements: { id: ordinaryId } });
    await sequelize.query(`UPDATE users SET status = 'ACTIVE' WHERE id = :id`, { replacements: { id: ordinaryId } });
  });

  it('the vault setting is the one way through, and it ends with the transaction', async () => {
    await sequelize.transaction(async (t) => {
      await sequelize.query(`SET LOCAL gms.platform_vault = 'unlocked'`, { transaction: t });
      await sequelize.query(`UPDATE users SET status = 'INACTIVE' WHERE id = :id`, { replacements: { id: paId }, transaction: t });
      await sequelize.query(`UPDATE users SET status = 'ACTIVE' WHERE id = :id`, { replacements: { id: paId }, transaction: t });
    });
    await expect(sequelize.query(`UPDATE users SET status = 'INACTIVE' WHERE id = :id`, { replacements: { id: paId } })).rejects.toMatchObject({ original: { code: '42501' } });
  });
});
