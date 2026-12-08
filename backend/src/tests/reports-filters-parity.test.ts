import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from '@jest/globals';

/**
 * Found 2026-12-07 on the Reports screens: the admin status filter was a hand-typed list that left out REASSIGNED and REASSIGNED_RESCHEDULED (those
 * visits could not be picked), and the reception one offered only five of the thirteen statuses. Both now draw from the one list the visit boards
 * use, VISIT_FILTER_STATUS_KEYS, which visit-status-parity.test.ts ties to the backend. The admin department filter also listed "Executive" (and every
 * other name) once per office with nothing to tell them apart; with all offices showing it now names the office.
 *
 * The frontend has no test runner, so this reads the screens (as visit-status-parity.test.ts does).
 */
const APP = path.resolve(__dirname, '..', '..', '..', 'frontend', 'app');
const read = (...parts: string[]) => fs.readFileSync(path.join(APP, ...parts), 'utf8').replace(/\r\n/g, '\n');

describe.each([
  ['admin reports', read('admin', 'reports', 'page.tsx')],
  ['reception reports', read('reception', 'reports', 'page.tsx')],
])('%s: the status filter', (_name, source) => {
  it('is built from the shared status list, not typed out by hand', () => {
    expect(source).toContain('VISIT_FILTER_STATUS_KEYS.map(');
    expect(source).toContain("from '@shared/lib/visit-statuses'");
  });

  it('has no hand-typed status option left to drift', () => {
    expect(source).not.toMatch(/<option value="(APPROVED|PENDING|RESCHEDULED|CHECKED_IN|IN_PROGRESS|COMPLETED|DECLINED|CANCELLED|NO_SHOW|ESCALATED|EXPIRED)">/);
  });
});

describe('admin reports: department filter', () => {
  const source = read('admin', 'reports', 'page.tsx');

  it('names the office when no office is chosen, because every office has its own departments of the same name', () => {
    const start = source.indexOf('departmentsQuery.data?.map(');
    expect(start).toBeGreaterThan(-1);
    const block = source.slice(start, source.indexOf('</select>', start));
    expect(block).toContain('!filters.officeId');
    expect(block).toMatch(/Office\?\.name/);
  });
});
