/**
 * The ONE rule for which roles go into a person's GMS token.
 *
 * Three paths mint a token for the same person: the SSO bridge (`issueSsoSession`), native login and 2FA, and every refresh
 * (`refreshSession`). Until this file each of them decided for itself: the bridge trusted the roles SSO resolved from the person's groups,
 * while login and refresh asked SSO only for explicit per-user GRANTS and otherwise used the local `user_roles` table. A person whom SSO
 * mapped to `super_admin` but whom GMS held as `host` therefore signed in as a super admin and, one refresh later (the SPA refreshes at
 * start-up), became a host: the admin page's calls answered 403 and the app signed the person out and back in, forever.
 *
 * Every path now calls composeTokenRoles with the same two inputs, so they cannot disagree again:
 *   local  the role names in GMS's own `user_roles` table
 *   sso    what SSO says (the roles and where they came from), or null when SSO could not be asked
 *
 * Rules:
 *   - SSO unreachable (null) or says nothing (no roles): the local roles; a person with none is a `guest`.
 *   - source `grant`:   exactly the granted roles. An explicit per-user assignment in SSO is authoritative in both directions.
 *   - source `mapping`: the UNION of the local roles and the mapped ones (a role SSO adds is added, a role GMS already knows stays).
 *   - source `default`: SSO's lone `guest` fallback ("no group matched"). It never demotes anyone who has local roles.
 *
 * Pure on purpose: no database, no network, so the rule is tested without either.
 */

export type SsoRoleSource = 'grant' | 'mapping' | 'default';

export interface SsoRoleAnswer {
  roles: string[];
  source: SsoRoleSource;
}

/** Trim, drop empties, deduplicate and sort, so the same inputs always give the same token. */
const clean = (names: readonly string[]): string[] =>
  [...new Set(names.map((n) => (typeof n === 'string' ? n.trim() : '')).filter(Boolean))].sort();

export function composeTokenRoles(localRoleNames: readonly string[], sso: SsoRoleAnswer | null): string[] {
  const local = clean(localRoleNames);
  const asked = sso ? clean(sso.roles) : [];

  // SSO could not be asked, or has nothing to say.
  if (!sso || asked.length === 0) return local.length > 0 ? local : ['guest'];

  switch (sso.source) {
    case 'grant':
      return asked;
    case 'mapping':
      return clean([...local, ...asked]);
    case 'default':
    default:
      return local.length > 0 ? local : asked;
  }
}

/**
 * The source of the roles a bridged sign-in carries when the caller did not say. An SSO that predates `initialRolesSource` sent roles
 * only: a lone `guest` is the "no group matched" fallback, anything else came from a mapping or a grant. It is read as a mapping (the
 * union), which can only add to what GMS already holds; the refresh then reads the same person's real source from SSO.
 */
export function inferSsoRoleSource(roles: readonly string[]): SsoRoleSource {
  const cleaned = clean(roles);
  return cleaned.length === 1 && cleaned[0] === 'guest' ? 'default' : 'mapping';
}
