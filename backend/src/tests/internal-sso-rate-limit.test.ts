/**
 * The internal SSO API limiter must not be a 60-a-minute bucket for the whole company.
 *
 * Every call into /api/v1/internal/sso comes from the SSO backend over loopback (a session minted per GMS launch, a revoke per sign-out, role lookups), so one
 * address-keyed bucket of 60 was shared by everybody: about sixty people opening GMS in the same minute were refused 429. The ceiling is
 * INTERNAL_SSO_RATE_LIMIT_PER_MINUTE (default 1200). The real app, driven over HTTP: the answers here are 401/403/503 (key missing, address, bridge off),
 * never 429, however many arrive.
 */
import request from 'supertest';
import app from '../app';
import { appConfig } from '../config/app.config';

describe('internal SSO rate limit', () => {
  it('defaults far above one sign-in rush', () => {
    expect(appConfig.internalSso.rateLimitPerMinute).toBeGreaterThanOrEqual(600);
  });

  it('150 calls in one minute from one address are not refused with 429 (the old ceiling was 60)', async () => {
    const statuses: number[] = [];
    for (let sent = 0; sent < 150; sent += 50) {
      statuses.push(...(await Promise.all(Array.from({ length: 50 }, () => request(app).get('/api/v1/internal/sso/offices').then((r) => r.status)))));
    }
    expect(statuses.filter((s) => s === 429)).toHaveLength(0);
  }, 120_000);
});
