import { readFileSync } from 'fs';
import { join } from 'path';
import { AppError } from '../../core/errors/AppError';
import { applySsoRoleSet, type RoleWriterDeps, type RoleWriterUser } from './sso-role-writer';

type Tx = { id: string };

interface World {
  users: Record<string, RoleWriterUser & { officeId?: number | null }>;
  rolesTable: string[];
}

/** An in-memory stand-in for the collaborators; `log` records every call in order so the tests can say what did and did not happen. */
function makeDeps(world: World) {
  const log: string[] = [];
  let writes = 0;
  const deps: RoleWriterDeps<Tx> = {
    async runInTransaction(work) {
      log.push('begin');
      try {
        const out = await work({ id: 'tx1' });
        log.push('commit');
        return out;
      } catch (err) {
        log.push('rollback');
        throw err;
      }
    },
    async findUserByEmail(email) {
      log.push(`find:${email}`);
      return world.users[email] ?? null;
    },
    async findExistingRoleNames(names) {
      return names.filter((n) => world.rolesTable.includes(n));
    },
    async resolveUserOfficeId(userId) {
      const u = Object.values(world.users).find((x) => x.id === userId);
      return u?.officeId ?? undefined;
    },
    async replaceUserRoles(userId, names) {
      writes += 1;
      log.push(`replace:${userId}:${names.join(',')}`);
      const u = Object.values(world.users).find((x) => x.id === userId);
      if (u) u.roles = names.map((name) => ({ name }));
      return true;
    },
    async audit(entry) {
      log.push(`audit:${entry.action}:${JSON.stringify(entry.after)}`);
    },
    async revokeSessions(userId) {
      log.push(`revoke:${userId}`);
    },
  };
  return { deps, log, writes: () => writes };
}

const ALL_ROLES = ['admin', 'guest', 'host', 'reception', 'super_admin', 'super_host', 'super_reception'];

const worldWith = (roles: string[], officeId: number | null = 2, table: string[] = ALL_ROLES): World => ({
  users: { 'melkamu@examplecorp.com': { id: 157, roles: roles.map((name) => ({ name })), officeId } },
  rolesTable: table,
});

const call = (deps: RoleWriterDeps<Tx>, roles: string[], email = 'melkamu@examplecorp.com') =>
  applySsoRoleSet(deps, { email, roles, actor: 'owner@examplecorp.com' });

const refused = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (err) {
    return err as AppError;
  }
  throw new Error('expected a refusal');
};

describe('applySsoRoleSet: SSO gives and takes away a person\'s GMS roles', () => {
  it('ADD: host + super_admin when the person held host: writes the exact set, audits, does not revoke', async () => {
    const w = makeDeps(worldWith(['host']));
    const r = await call(w.deps, ['host', 'super_admin']);
    expect(r).toEqual({ userId: 157, roles: ['host', 'super_admin'], added: ['super_admin'], removed: [], sessionsRevoked: false });
    expect(w.log.filter((l) => l.startsWith('replace'))).toEqual(['replace:157:host,super_admin']);
    expect(w.log.some((l) => l.startsWith('audit:user.roles.set_by_sso'))).toBe(true);
    expect(w.log.some((l) => l.startsWith('revoke'))).toBe(false);
  });

  it('REMOVE: taking host away revokes the person\'s sessions, after the commit', async () => {
    const w = makeDeps(worldWith(['host', 'super_admin']));
    const r = await call(w.deps, ['super_admin']);
    expect(r).toEqual({ userId: 157, roles: ['super_admin'], added: [], removed: ['host'], sessionsRevoked: true });
    expect(w.log.filter((l) => l.startsWith('replace'))).toEqual(['replace:157:super_admin']);
    expect(w.log).toContain('revoke:157');
    expect(w.log.indexOf('revoke:157')).toBeGreaterThan(w.log.indexOf('commit'));
  });

  it('ADD and REMOVE together: reports both and revokes (a role went away)', async () => {
    const w = makeDeps(worldWith(['host']));
    const r = await call(w.deps, ['reception']);
    expect(r).toMatchObject({ added: ['reception'], removed: ['host'], sessionsRevoked: true });
  });

  it('SAME SET: writes nothing, audits nothing, revokes nothing (and the order of the request does not matter)', async () => {
    const w = makeDeps(worldWith(['host', 'super_admin']));
    const r = await call(w.deps, ['super_admin', 'host']);
    expect(r).toEqual({ userId: 157, roles: ['host', 'super_admin'], added: [], removed: [], sessionsRevoked: false });
    expect(w.writes()).toBe(0);
    expect(w.log.some((l) => l.startsWith('audit') || l.startsWith('revoke') || l.startsWith('replace'))).toBe(false);
  });

  it('is idempotent: asking twice changes the second time nothing', async () => {
    const world = worldWith(['host']);
    const w = makeDeps(world);
    await call(w.deps, ['host', 'super_admin']);
    const again = await call(w.deps, ['host', 'super_admin']);
    expect(again).toMatchObject({ added: [], removed: [], sessionsRevoked: false });
    expect(w.writes()).toBe(1);
  });

  it('NORMALISES names the way the rest of GMS does: case, spaces, the receptionist alias, duplicates', async () => {
    const w = makeDeps(worldWith(['host']));
    const r = await call(w.deps, [' Host ', 'RECEPTIONIST', 'reception']);
    expect(r).toMatchObject({ roles: ['host', 'reception'], added: ['reception'], removed: [] });
  });

  it('UNKNOWN ROLE (not a GMS role at all): 422 naming it, nothing changed', async () => {
    const w = makeDeps(worldWith(['host']));
    const err = await refused(call(w.deps, ['host', 'superuser']));
    expect(err).toBeInstanceOf(AppError);
    expect(err.statusCode).toBe(422);
    expect(err.message).toContain('superuser');
    expect(w.log).toEqual([]);
  });

  it('ROLE MISSING FROM THE roles TABLE: 422 naming it, rolled back, nothing written, nothing revoked', async () => {
    const w = makeDeps(worldWith(['host'], 2, ['admin', 'guest', 'host']));
    const err = await refused(call(w.deps, ['host', 'super_admin']));
    expect(err.statusCode).toBe(422);
    expect(err.message).toContain('super_admin');
    expect(w.writes()).toBe(0);
    expect(w.log).toContain('rollback');
    expect(w.log.some((l) => l.startsWith('audit') || l.startsWith('revoke'))).toBe(false);
  });

  it('UNKNOWN PERSON: null (the route answers 404), nothing written', async () => {
    const w = makeDeps(worldWith(['host']));
    const r = await call(w.deps, ['host'], 'nobody@examplecorp.com');
    expect(r).toBeNull();
    expect(w.writes()).toBe(0);
    expect(w.log.some((l) => l.startsWith('audit') || l.startsWith('revoke'))).toBe(false);
  });

  it('SOFT-DELETED PERSON is treated as unknown', async () => {
    const world = worldWith(['host']);
    world.users['melkamu@examplecorp.com'].deleted_at = new Date();
    const w = makeDeps(world);
    expect(await call(w.deps, ['host'])).toBeNull();
    expect(w.writes()).toBe(0);
  });

  it('lower-cases the address before looking the person up', async () => {
    const w = makeDeps(worldWith(['host']));
    await call(w.deps, ['host'], '  Melkamu@ExampleCorp.com ');
    expect(w.log).toContain('find:melkamu@examplecorp.com');
  });

  describe('office rule', () => {
    it('an office-scoped role (host, reception, admin) for a person with NO office: 422 "requires an office", nothing changed', async () => {
      for (const role of ['host', 'reception', 'admin']) {
        const w = makeDeps(worldWith(['guest'], null));
        const err = await refused(call(w.deps, [role]));
        expect(err.statusCode).toBe(422);
        expect(err.message).toContain('requires an office');
        expect(w.writes()).toBe(0);
        expect(w.log.some((l) => l.startsWith('audit') || l.startsWith('revoke'))).toBe(false);
      }
    });
    it('the same role for a person WITH an office is accepted', async () => {
      const w = makeDeps(worldWith(['guest'], 2));
      expect(await call(w.deps, ['host'])).toMatchObject({ added: ['host'], removed: ['guest'] });
    });
    it('global roles (super_admin) need no office', async () => {
      const w = makeDeps(worldWith(['guest'], null));
      expect(await call(w.deps, ['super_admin'])).toMatchObject({ roles: ['super_admin'] });
    });
  });

  it('a failed write propagates, rolls back and revokes nothing', async () => {
    const w = makeDeps(worldWith(['host', 'super_admin']));
    w.deps.replaceUserRoles = async () => {
      throw new Error('database went away');
    };
    await expect(call(w.deps, ['super_admin'])).rejects.toThrow('database went away');
    expect(w.log).toContain('rollback');
    expect(w.log.some((l) => l.startsWith('revoke'))).toBe(false);
  });

  it('an empty request is refused (the route also requires 1 to 10 roles)', async () => {
    const w = makeDeps(worldWith(['host']));
    const err = await refused(call(w.deps, []));
    expect(err.statusCode).toBe(422);
    expect(w.log).toEqual([]);
  });

  it('the audit row names the actor and only role names (nothing secret)', async () => {
    const w = makeDeps(worldWith(['host']));
    await call(w.deps, ['host', 'super_admin']);
    const row = w.log.find((l) => l.startsWith('audit'))!;
    expect(row).toContain('"actor":"owner@examplecorp.com"');
    expect(row).toContain('"added":["super_admin"]');
    expect(row).not.toMatch(/password|token|secret|key/i);
  });
});

describe('it never calls back into SSO (no loop with GMS\'s admin-UI write-through)', () => {
  const dir = __dirname;
  const SSO_CLIENT = /sso-roles-client|getSsoGrantedRoles|setSsoGrantedRoles|getSsoEffectiveRoles/;

  it('the rule module does not import or mention the SSO roles client', () => {
    expect(readFileSync(join(dir, 'sso-role-writer.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(SSO_CLIENT);
  });

  it('AuthService.setRolesFromSso\'s body calls none of the SSO client functions', () => {
    const src = readFileSync(join(dir, 'auth.service.ts'), 'utf8');
    const start = src.indexOf('public async setRolesFromSso');
    expect(start).toBeGreaterThan(-1);
    const next = src.indexOf('\n  public async ', start + 10);
    const body = src.slice(start, next).replace(/\/\*[\s\S]*?\*\//g, '');
    expect(body).not.toMatch(SSO_CLIENT);
  });
});
