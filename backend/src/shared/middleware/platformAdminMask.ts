import type { NextFunction, Request, Response } from 'express';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../../infrastructure/database/sequelize';
import {
  NO_PLATFORM_ADMIN_IDENTITY,
  PLATFORM_ADMIN_EMAIL_PATTERN,
  isPlatformAdminEmail,
  maskPlatformAdminDeep,
  type PlatformAdminIdentity,
} from '../auth/platform-admin';

/**
 * The platform administrator is invisible to everyone else (shared/auth/platform-admin.ts). Every JSON reply of the API passes through here: unless the
 * signed-in person IS the platform administrator, any user object in it that would name that account is turned into "An administrator", any field that
 * is exactly its name or email is blanked, and any log entry it made is dropped. One rule at the one place every reply leaves, so a new screen or a new
 * join cannot forget it.
 *
 * The account's identity (its emails, names and ids) is read from the database at most every few seconds, BEFORE the route runs, so the mask itself is
 * synchronous. If that read fails the last known identity is used (or none: the email-based part of the rule still applies) and the request goes on.
 * Who the viewer is is read when the reply is sent (the route's own authentication has run by then); a reply to somebody not signed in is masked too.
 */
const TTL_MS = 5_000;
let cache: { at: number; identity: PlatformAdminIdentity } | null = null;

/** Forget the cached identity (tests that create or remove the account). */
export function invalidatePlatformAdminIdentity(): void {
  cache = null;
}

/** Who the platform administrator is, as the database knows it (a few seconds old at most). Also used by the live-event feed (infrastructure/websocket/payload-mask.ts). */
export async function currentIdentity(): Promise<PlatformAdminIdentity> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.identity;
  try {
    const rows = await sequelize.query<{ id: string; email: string; full_name: string | null }>(
      'SELECT id, email, full_name FROM users WHERE email ILIKE :pattern',
      { replacements: { pattern: PLATFORM_ADMIN_EMAIL_PATTERN }, type: QueryTypes.SELECT },
    );
    const identity: PlatformAdminIdentity = {
      emails: new Set(rows.map((r) => r.email.trim().toLowerCase())),
      names: new Set(rows.map((r) => (r.full_name ?? '').trim()).filter(Boolean)),
      ids: new Set(rows.map((r) => Number(r.id))),
    };
    cache = { at: Date.now(), identity };
    return identity;
  } catch {
    return cache?.identity ?? NO_PLATFORM_ADMIN_IDENTITY;
  }
}

export async function maskPlatformAdminResponses(req: Request, res: Response, next: NextFunction): Promise<void> {
  const identity = await currentIdentity();
  const send = res.json.bind(res);
  res.json = ((body?: unknown) => send(isPlatformAdminEmail(req.user?.email) ? body : maskPlatformAdminDeep(body, identity))) as Response['json'];
  next();
}
