import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from '@jest/globals';
import { VisitStateMachine } from '../core/status/VisitStateMachine';
import { STORED_VISIT_LIFECYCLE_STATUSES, TERMINAL_VISIT_LIFECYCLE_STATUSES, VISIT_LIFECYCLE_STATUSES } from '../core/status/status-catalog';
import { APPROVABLE_VISIT_STATUSES, DEDICATED_ENDPOINT_VISIT_STATUSES, OPERATOR_VISIT_STATUSES } from '../modules/visits/visit-statuses';

/**
 * Three-layer parity for the visit lifecycle (database enum, backend rules, frontend screen).
 *
 * The manual status control used to offer every status for every visit. The server then refused most of them ("Illegal lifecycle transition"), and
 * three of them (RESCHEDULED, REASSIGNED, REASSIGNED_RESCHEDULED) could NEVER succeed there because they need a new slot or host. And the status
 * filter could not select ESCALATED or EXPIRED although the list API filters by them. The frontend now carries a copy of the rules; this test
 * reads that copy and fails on any difference, the same way frontend-limits-parity.test.ts does for field lengths.
 */
const FRONTEND = path.resolve(__dirname, '..', '..', '..', 'frontend', 'shared', 'lib', 'visit-statuses.ts');
const source = fs.readFileSync(FRONTEND, 'utf8');

const quoted = (text: string) => [...text.matchAll(/"([A-Z_]+)"/g)].map((m) => m[1]);
const listConst = (name: string): string[] => {
  const m = source.match(new RegExp(`export const ${name} = \\[([\\s\\S]*?)\\] as const`));
  if (!m) throw new Error(`${name} not found in frontend/shared/lib/visit-statuses.ts`);
  return quoted(m[1]);
};
const transitionsTable = (): Record<string, string[]> => {
  const m = source.match(/export const VISIT_TRANSITIONS[^=]*= \{([\s\S]*?)\n\};/);
  if (!m) throw new Error('VISIT_TRANSITIONS not found in frontend/shared/lib/visit-statuses.ts');
  const table: Record<string, string[]> = {};
  for (const row of m[1].matchAll(/([A-Z_]+):\s*\[([^\]]*)\]/g)) table[row[1]] = quoted(row[2]);
  return table;
};

describe('visit lifecycle parity: frontend copy equals the backend rules', () => {
  const backendTable = (VisitStateMachine as unknown as { TRANSITIONS: Record<string, string[]> }).TRANSITIONS;

  it('VISIT_TRANSITIONS is exactly the backend VisitStateMachine table', () => {
    const fe = transitionsTable();
    expect(Object.keys(fe).sort()).toEqual(Object.keys(backendTable).sort());
    for (const [from, to] of Object.entries(backendTable)) {
      expect([...(fe[from] ?? [])].sort()).toEqual([...to].sort());
    }
  });

  it('knows every status the database stores, and every transition target is one of them', () => {
    const fe = transitionsTable();
    const stored = [...STORED_VISIT_LIFECYCLE_STATUSES];
    expect(Object.keys(fe).sort()).toEqual([...VISIT_LIFECYCLE_STATUSES].sort());
    for (const targets of Object.values(fe)) for (const t of targets) expect(stored).toContain(t);
  });

  it('TERMINAL_VISIT_STATUS_KEYS (the only visits the Archive button is offered on) is the backend terminal list; NO_SHOW was missing', () => {
    expect(listConst('TERMINAL_VISIT_STATUS_KEYS').sort()).toEqual([...TERMINAL_VISIT_LIFECYCLE_STATUSES].sort());
  });

  it('MANUAL_VISIT_STATUS_KEYS is the operator list minus the statuses that need a dedicated endpoint', () => {
    const expected = OPERATOR_VISIT_STATUSES.filter((s) => !(DEDICATED_ENDPOINT_VISIT_STATUSES as readonly string[]).includes(s));
    expect(listConst('MANUAL_VISIT_STATUS_KEYS').sort()).toEqual([...expected].sort());
  });

  it('the filter offers every status that has visits behind it (nothing is unfilterable)', () => {
    const filter = new Set([...listConst('DASHBOARD_VISIT_STATUS_KEYS'), 'ESCALATED', 'EXPIRED']);
    expect(source).toMatch(/VISIT_FILTER_STATUS_KEYS = \[\s*\.\.\.DASHBOARD_VISIT_STATUS_KEYS,\s*"ESCALATED",\s*"EXPIRED",\s*\] as const/);
    expect([...filter].sort()).toEqual([...VISIT_LIFECYCLE_STATUSES].sort());
  });

  it('no manual option is ever a status the backend refuses to set, for any current status', () => {
    const fe = transitionsTable();
    const manual = new Set(listConst('MANUAL_VISIT_STATUS_KEYS'));
    const refused = new Set<string>(DEDICATED_ENDPOINT_VISIT_STATUSES);
    for (const m of manual) expect(refused.has(m)).toBe(false);
    // every manual option offered next to a status is a legal transition from it
    for (const [from, to] of Object.entries(fe)) {
      for (const t of to.filter((s) => manual.has(s))) expect(backendTable[from]).toContain(t);
    }
  });

  it('the statuses a person can Approve or Decline on screen are the ones decideVisit accepts (ESCALATED included), minus the already-decided APPROVED', () => {
    const expected = APPROVABLE_VISIT_STATUSES.filter((s) => s !== 'APPROVED');
    expect(listConst('DECIDABLE_VISIT_STATUSES').sort()).toEqual([...expected].sort());
    expect(expected).toContain('ESCALATED');
  });
});
