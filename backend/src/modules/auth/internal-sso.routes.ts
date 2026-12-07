import { Router, type NextFunction, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { appConfig } from '../../config/app.config';
import { logger } from '../../core/logger/logger';
import { AppError } from '../../core/errors/AppError';
import { ErrorCodes } from '../../core/errors/errorCodes';
import { asyncHandler } from '../../core/utils/asyncHandler';
import { sendSuccess } from '../../core/utils/helpers';
import { AuthService } from './auth.service';
import { constantTimeEquals } from '../../shared/utils/constant-time';

const createSessionSchema = z.object({
  email: z.string().email(),
  givenName: z.string().max(120).optional(),
  familyName: z.string().max(120).optional(),
  initialRoles: z.array(z.string().min(1).max(80)).max(20).optional(),
  // Where SSO got initialRoles from (token-roles.ts decides what each source means). Absent from an SSO that predates it.
  initialRolesSource: z.enum(['grant', 'mapping', 'default']).optional(),
  initialOfficeId: z.number().int().positive().nullable().optional(),
});

const revokeSessionsSchema = z.object({
  email: z.string().email(),
});

const statusEmailSchema = z.object({
  email: z.string().email(),
});

// SSO sets (gives and takes away) a person's GMS roles. Names are normalised and checked against the roles table in the service.
const setRolesSchema = z.object({
  roles: z.array(z.string().min(1).max(80)).min(1).max(10),
  actor: z.string().trim().min(1).max(160),
});

/**
 * P1-10: source-address allowlist, checked before the key.
 *
 * POST /internal/sso/sessions mints a REAL GMS session for any email the caller
 * names — leak the key and you are every user in the building. The only genuine
 * caller is the SSO backend over loopback (bridge/gms.ts posts to
 * GMS_INTERNAL_BASE_URL, 127.0.0.1 in every documented deployment), so refusing
 * everything else removes the remote surface rather than trading anything away.
 */
const ALLOWED_INTERNAL_IPS = new Set(
  (appConfig.internalSso.allowedIps ?? '127.0.0.1,::1,::ffff:127.0.0.1')
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean),
);
const ALLOWLIST_DISABLED = ALLOWED_INTERNAL_IPS.has('*');

const normalizeIp = (ip: string): string => (ip.startsWith('::ffff:') ? ip.slice(7) : ip);

/**
 * INTERNAL_SSO_RATE_LIMIT_PER_MINUTE per IP (default 1200). It was a fixed 60, but the only genuine caller is the SSO backend over loopback, so every GMS
 * launch, sign-out revoke and role lookup of the whole company shared that ONE bucket: about sixty people opening GMS in the same minute were refused 429.
 * A remote caller has its own address (and is turned away by the allowlist before the key is even compared), so a high ceiling for loopback costs nothing
 * against key guessing. Only the first 6 characters of the presented key are logged.
 */
const internalSsoRateLimit = rateLimit({
  windowMs: 60_000,
  limit: appConfig.internalSso.rateLimitPerMinute,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    logger.warn(
      { ip: req.ip, keyPrefix: (req.header('x-internal-api-key') ?? '').slice(0, 6) },
      'internal SSO API rate limit exceeded',
    );
    res.status(429).json({ success: false, message: 'Too many internal SSO requests' });
  },
});

function requireSsoInternalKey(req: Request, _res: Response, next: NextFunction): void {
  const configured = appConfig.internalSso.apiKey;
  if (!configured) {
    throw new AppError('SSO bridge API is disabled', ErrorCodes.INVALID_OPERATION, 503);
  }

  if (!ALLOWLIST_DISABLED) {
    const sourceIp = normalizeIp(req.ip ?? '');
    if (!sourceIp || !ALLOWED_INTERNAL_IPS.has(sourceIp)) {
      logger.warn(
        { ip: req.ip, path: req.originalUrl, keyPrefix: (req.header('x-internal-api-key') ?? '').slice(0, 6) },
        'internal SSO API request from a non-allowlisted address — rejected before key comparison',
      );
      throw new AppError('Internal SSO API is not reachable from this address', ErrorCodes.AUTH_FORBIDDEN, 403);
    }
  }

  const provided = req.header('x-internal-api-key');
  if (!provided || !constantTimeEquals(provided, configured)) {
    logger.warn(
      { ip: req.ip, keyPrefix: (provided ?? '').slice(0, 6) },
      'internal SSO API request with a missing or invalid key',
    );
    throw new AppError('Invalid or missing internal API key', ErrorCodes.AUTH_UNAUTHORIZED, 401);
  }
  next();
}

const router = Router();
const authService = new AuthService();

// This is intentionally mounted beneath /api/v1/internal rather than the
// public auth router. It accepts only service-to-service traffic from SSO.
router.use(internalSsoRateLimit, requireSsoInternalKey);

router.post('/sessions', asyncHandler(async (req: Request, res: Response) => {
  const input = createSessionSchema.parse(req.body);
  const result = await authService.issueSsoSession(input, {
    userAgent: req.header('user-agent'),
    ipAddress: req.ip,
  });
  sendSuccess(res, {
    userId: result.user!.id,
    roles: result.user!.roles,
    officeId: result.user!.office_id ?? null,
    accessToken: result.accessToken,
    refreshToken: result.refreshToken,
  });
}));

router.post('/sessions/revoke', asyncHandler(async (req: Request, res: Response) => {
  const { email } = revokeSessionsSchema.parse(req.body);
  const revokedSessions = await authService.revokeSsoSessionsByEmail(email);
  sendSuccess(res, { revokedSessions });
}));

router.get('/offices', asyncHandler(async (_req: Request, res: Response) => {
  const offices = await authService.listSsoOffices();
  sendSuccess(res, { offices });
}));

router.get('/users/by-email/:email/status', asyncHandler(async (req: Request, res: Response) => {
  const { email } = statusEmailSchema.parse({ email: decodeURIComponent(String(req.params.email ?? '')) });
  const status = await authService.getSsoUserStatus(email);
  sendSuccess(res, status);
}));

/**
 * SSO gives or takes away a person's GMS roles: the set sent REPLACES the person's `user_roles` exactly (same set again changes nothing).
 * An unknown person answers 404 with `data.exists: false` (SSO then relies on first-sign-in provisioning); an unknown role, or an
 * office-scoped role for a person with no office, answers 422 and changes nothing; a removed role also ends the person's sessions.
 * Inherits the router's internal key, source-address allowlist and rate limit.
 */
router.put('/users/by-email/:email/roles', asyncHandler(async (req: Request, res: Response) => {
  const { email } = statusEmailSchema.parse({ email: decodeURIComponent(String(req.params.email ?? '')) });
  const { roles, actor } = setRolesSchema.parse(req.body);
  const result = await authService.setRolesFromSso(email, roles, actor);
  if (!result) {
    res.status(404).json({
      success: false,
      error: { code: ErrorCodes.SYSTEM_NOT_FOUND, message: 'There is no GMS account for this address' },
      data: { exists: false },
    });
    return;
  }
  sendSuccess(res, result);
}));

export default router;
