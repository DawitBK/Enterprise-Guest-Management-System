/**
 * SSO gives and takes away a person's GMS roles (PUT /api/v1/internal/sso/users/by-email/:email/roles).
 *
 * Until now only GMS's own admin UI could change `user_roles` (user.service.ts setUserRoles, which writes THROUGH to SSO first). The SSO
 * console had no way to put a role it assigned, or took away, into GMS: a role SSO added only lived in tokens, and a role SSO withdrew
 * came back from GMS's local table at the next refresh. This is the other direction, and it deliberately NEVER calls SSO back
 * (no sso-roles-client import, no loop): the person who asked is SSO, which already holds the answer.
 *
 * What it does, in order, all in ONE transaction (so a refusal changes nothing):
 *   1. find the person by lower-cased email, not soft-deleted (unknown: null, and SSO relies on first-sign-in provisioning);
 *   2. normalise the requested names exactly as the rest of GMS does and refuse an unknown name, or one missing from the `roles` table, by name (422);
 *   3. refuse an office-scoped role (admin, reception, host) for a person with no office (422): that is the rule setUserRoles and the token apply;
 *   4. replace the person's roles with EXACTLY the requested set; the same set again writes nothing, audits nothing and revokes nothing;
 *   5. write an audit row (the actor is SSO's administrator, a string, not a GMS user id; only role names, never a secret);
 * and, after the commit:
 *   6. if a role was REMOVED, end the person's sessions: an access token is a stateless JWT that keeps the removed role until it expires,
 *      so without this "taking a role away" would take effect hours later. Roles only ADDED do not revoke anything.
 *
 * The collaborators are passed in so the rule is tested without a database; AuthService.setRolesFromSso supplies the real ones.
 */
import { isPlatformAdminEmail } from '../../shared/auth/platform-admin';
import { AppError } from '../../core/errors/AppError';
import { ErrorCodes } from '../../core/errors/errorCodes';
import { isOfficeScopedRole, normalizeRoleName } from '../../shared/auth/roles';

export interface RoleWriterUser {
  id: number;
  deleted_at?: unknown;
  roles?: Array<{ name: string } | string>;
}

export interface RoleWriterDeps<Tx> {
  runInTransaction<T>(work: (tx: Tx) => Promise<T>): Promise<T>;
  findUserByEmail(email: string, tx: Tx): Promise<RoleWriterUser | null>;
  /** Which of these names exist in the `roles` table. */
  findExistingRoleNames(names: string[], tx: Tx): Promise<string[]>;
  resolveUserOfficeId(userId: number, tx: Tx): Promise<number | null | undefined>;
  replaceUserRoles(userId: number, roleNames: string[], tx: Tx): Promise<boolean>;
  audit(
    entry: { action: string; userId: number; before: { roles: string[] }; after: { roles: string[]; added: string[]; removed: string[]; actor: string } },
    tx: Tx,
  ): Promise<void>;
  revokeSessions(userId: number): Promise<void>;
}

export interface SsoRoleWriteResult {
  userId: number;
  roles: string[];
  added: string[];
  removed: string[];
  sessionsRevoked: boolean;
}

const unprocessable = (message: string) => new AppError(message, ErrorCodes.SYSTEM_VALIDATION_ERROR, 422);

const sorted = (names: Iterable<string>) => [...new Set(names)].sort();

export async function applySsoRoleSet<Tx>(
  deps: RoleWriterDeps<Tx>,
  input: { email: string; roles: readonly string[]; actor: string },
): Promise<SsoRoleWriteResult | null> {
  const email = input.email.trim().toLowerCase();

  // The platform administrator's roles are never written from outside (SSO itself never calls this for it): answered as an unknown person, like every
  // other door to that account (shared/auth/platform-admin.ts).
  if (isPlatformAdminEmail(email)) return null;

  // Names first: a bad request is refused before anything is read or written.
  const requested: string[] = [];
  for (const raw of input.roles) {
    const name = normalizeRoleName(raw);
    if (!name) throw unprocessable(`Unknown role: "${String(raw).slice(0, 80)}"`);
    requested.push(name);
  }
  const wanted = sorted(requested);
  if (wanted.length === 0) throw unprocessable('At least one role is required');

  const outcome = await deps.runInTransaction(async (tx) => {
    const user = await deps.findUserByEmail(email, tx);
    if (!user || user.deleted_at) return null;

    const existing = new Set(await deps.findExistingRoleNames(wanted, tx));
    const missing = wanted.filter((name) => !existing.has(name));
    if (missing.length > 0) throw unprocessable(`Unknown role: "${missing[0]}" does not exist in GMS`);

    if (wanted.some(isOfficeScopedRole) && !(await deps.resolveUserOfficeId(user.id, tx))) {
      const scoped = wanted.filter(isOfficeScopedRole).join(', ');
      throw unprocessable(`The role ${scoped} requires an office, and this person has none. Give them an office in GMS first.`);
    }

    const before = sorted((user.roles ?? []).map((role) => (typeof role === 'string' ? role : role.name)));
    const added = wanted.filter((name) => !before.includes(name));
    const removed = before.filter((name) => !wanted.includes(name));

    // The same set again: nothing to write, audit or revoke.
    if (added.length === 0 && removed.length === 0) {
      return { userId: user.id, roles: wanted, added, removed, changed: false };
    }

    const written = await deps.replaceUserRoles(user.id, wanted, tx);
    if (!written) return null;
    await deps.audit(
      { action: 'user.roles.set_by_sso', userId: user.id, before: { roles: before }, after: { roles: wanted, added, removed, actor: input.actor } },
      tx,
    );
    return { userId: user.id, roles: wanted, added, removed, changed: true };
  });

  if (!outcome) return null;

  // After the commit, so a token is never ended for a change that was rolled back.
  let sessionsRevoked = false;
  if (outcome.changed && outcome.removed.length > 0) {
    await deps.revokeSessions(outcome.userId);
    sessionsRevoked = true;
  }
  return { userId: outcome.userId, roles: outcome.roles, added: outcome.added, removed: outcome.removed, sessionsRevoked };
}
