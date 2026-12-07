/**
 * The platform administrator in GMS.
 *
 * GMS holds no flag for it: the platform administrator reaches GMS through the
 * SSO token bridge as an ordinary `super_admin` account. When the SSO side stores
 * the owner under a keyed pseudonym (see SSO/backend/src/auth/platform-admin.ts),
 * that account's email ends in `@platform.invalid`, a reserved top-level domain
 * that can never be a real mailbox. That suffix is therefore a safe marker, and
 * this module is its single definition for GMS.
 *
 * Owner requirement (final, 2026-12-03): the platform administrator is INVISIBLE,
 * INVINCIBLE and OMNIPOTENT, and undetectable. In GMS that is:
 *  - absent from the staff list and "user not found" to every other administrator
 *    for get, edit, delete, restore and set-roles (users module);
 *  - absent from every other place it could be named: audit lists and counts hide its
 *    rows at the source (`hideFromAuditWhere`), and EVERY JSON reply to anyone else passes
 *    through `maskPlatformAdminDeep` (shared/middleware/platformAdminMask.ts), which
 *    turns any user object naming it into "An administrator" and drops log entries it made;
 *  - never touched by the role writer SSO uses, and refused by the database when someone
 *    tries to delete, disable or rename it (migration 20261203000000);
 *  - not stopped by the in-app business rules: it has global scope as `super_admin`
 *    like every super administrator, and nothing here narrows it.
 * The account itself still sees its own record, its own audit rows and everything else.
 *
 * If the owner's account is stored under its real email instead, GMS cannot tell
 * it apart and none of this applies; the SSO-side protection still holds.
 */
import { Op, literal } from 'sequelize';
import type { WhereOptions } from 'sequelize';

export const PLATFORM_ADMIN_EMAIL_PATTERN = '%@platform.invalid';

/** What anyone else reads where the platform administrator would have been named. */
export const NEUTRAL_ACTOR_NAME = 'An administrator';

export function isPlatformAdminEmail(email: unknown): boolean {
  return typeof email === 'string' && email.trim().toLowerCase().endsWith('@platform.invalid');
}

/** Sequelize where-fragment that leaves the platform administrator out of a `users` query. */
export function excludePlatformAdminsWhere(): Record<string, unknown> {
  return { email: { [Op.notILike]: PLATFORM_ADMIN_EMAIL_PATTERN } };
}

/**
 * Where-fragments that leave out the audit rows the platform administrator made, and the rows that are about it (an `User` entity whose id is its own).
 * For every viewer but the platform administrator. `audit_logs` is the table's own name here, so the fragments are valid with or without an alias-free include.
 */
export function hideFromAuditWhere(): WhereOptions[] {
  const admins = `(SELECT id FROM users WHERE email ILIKE '${PLATFORM_ADMIN_EMAIL_PATTERN}')`;
  return [
    literal(`("AuditLog"."user_id" IS NULL OR "AuditLog"."user_id" NOT IN ${admins})`),
    literal(`NOT (LOWER("AuditLog"."entity") = 'user' AND "AuditLog"."entity_id" IN (SELECT id::text FROM users WHERE email ILIKE '${PLATFORM_ADMIN_EMAIL_PATTERN}'))`),
  ];
}

const NAME_KEYS = new Set(['full_name', 'name', 'display_name', 'fullName', 'displayName']);
const PERSONAL_KEYS = new Set(['phone', 'mobile', 'phone_number', 'avatar', 'avatar_url', 'profile_image', 'photo_url']);
/** Keys whose arrays are made of entries "by somebody": an entry by the platform administrator is not shown to anyone else. */
const ENTRY_LIST_KEYS = new Set(['audit_logs', 'auditLogs', 'logs', 'history', 'timeline', 'activity', 'events']);
const ACTOR_KEYS = ['user', 'actor', 'performed_by', 'changed_by', 'author'];

const isEmailKey = (key: string) => /email$/i.test(key);

/**
 * Who the platform administrator is, as the database knows it: every email, display name and id of an account that carries the marker. Learned by
 * the response middleware (a few seconds old at most). It is what lets the mask recognise the account in a FLAT field (`escalated_by_name`,
 * `assigned_by_name`, `host_name`: a name with no email beside it) as well as in a user object.
 */
export interface PlatformAdminIdentity {
  emails: ReadonlySet<string>;
  names: ReadonlySet<string>;
  ids: ReadonlySet<number>;
}

export const NO_PLATFORM_ADMIN_IDENTITY: PlatformAdminIdentity = { emails: new Set(), names: new Set(), ids: new Set() };

/** Keys that hold the id of whoever made a log entry. */
const ACTOR_ID_KEYS = ['user_id', 'actor_id', 'performed_by_id', 'changed_by_id', 'created_by_id'];

function plain(value: unknown): unknown {
  if (value && typeof value === 'object' && typeof (value as { toJSON?: unknown }).toJSON === 'function' && !(value instanceof Date)) {
    return (value as { toJSON: () => unknown }).toJSON();
  }
  return value;
}

/** True when an object names the platform administrator by email (`email`, `user_email`, `host_email`...). */
function namesPlatformAdmin(obj: Record<string, unknown>): boolean {
  return Object.keys(obj).some((key) => isEmailKey(key) && isPlatformAdminEmail(obj[key]));
}

/** True for a log entry made by the platform administrator (`user`, `actor`... object, a flat `user_email`, or the id of the account). */
function entryIsByPlatformAdmin(entry: unknown, identity: PlatformAdminIdentity): boolean {
  const e = plain(entry);
  if (!e || typeof e !== 'object') return false;
  const obj = e as Record<string, unknown>;
  if (namesPlatformAdmin(obj)) return true;
  if (ACTOR_ID_KEYS.some((key) => typeof obj[key] !== 'undefined' && identity.ids.has(Number(obj[key])))) return true;
  return ACTOR_KEYS.some((key) => {
    const actor = plain(obj[key]);
    return (
      Boolean(actor) &&
      typeof actor === 'object' &&
      (namesPlatformAdmin(actor as Record<string, unknown>) || identity.ids.has(Number((actor as Record<string, unknown>).id)))
    );
  });
}

function neutralise(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...obj };
  const emailKeys = Object.keys(out).filter(isEmailKey);
  const named = new Set(emailKeys.map((key) => key.replace(/email$/i, 'name').replace(/Email$/, 'Name')));
  for (const key of Object.keys(out)) {
    if (isEmailKey(key)) out[key] = '';
    else if (NAME_KEYS.has(key) || named.has(key)) out[key] = NEUTRAL_ACTOR_NAME;
    else if (PERSONAL_KEYS.has(key)) out[key] = null;
  }
  return out;
}

/**
 * What anyone but the platform administrator is shown. Walks any JSON-shaped value: an object that names the platform administrator by email is
 * turned into "An administrator" with no email, no phone and no picture, and an entry it made is dropped from the log-like lists
 * (`audit_logs`, `logs`, `history`, `timeline`...). Everything else is returned as it is. Never changes its argument.
 */
export function maskPlatformAdminDeep<T>(value: T, identity: PlatformAdminIdentity = NO_PLATFORM_ADMIN_IDENTITY): T {
  const walk = (input: unknown): unknown => {
    const v = plain(input);
    if (Array.isArray(v)) return v.map(walk);
    if (typeof v === 'string') {
      // A field that is, exactly, the account's email or display name (a flat DTO field such as `escalated_by_name`).
      const t = v.trim();
      if (identity.emails.has(t.toLowerCase())) return '';
      if (identity.names.has(t)) return NEUTRAL_ACTOR_NAME;
      return v;
    }
    if (!v || typeof v !== 'object' || v instanceof Date || Buffer.isBuffer(v)) return v;
    let obj = v as Record<string, unknown>;
    if (namesPlatformAdmin(obj) || (typeof obj.id === 'number' && identity.ids.has(obj.id) && ('full_name' in obj || 'email' in obj))) obj = neutralise(obj);
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(obj)) {
      const child = obj[key];
      if (ENTRY_LIST_KEYS.has(key) && Array.isArray(child)) out[key] = child.filter((entry) => !entryIsByPlatformAdmin(entry, identity)).map(walk);
      else out[key] = walk(child);
    }
    return out;
  };
  return walk(value) as T;
}
