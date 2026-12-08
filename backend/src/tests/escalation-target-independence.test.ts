import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from '@jest/globals';

/**
 * Found 2026-12-07 clicking the reception and admin visit boards in a real browser: "Assign To" and "Target Manager" were bound to the SAME
 * state (selectedHostById). Picking a manager for an escalation also selected that person under Assign To and armed Reassign, so a click on
 * Reassign moved the visit to the manager without escalating it; and picking an ordinary host under Assign To armed "Confirm Escalation" for
 * somebody the server refuses (only a super host / super reception may be an escalation target).
 *
 * The frontend has no test runner, so this reads the two screens (the same way visit-status-parity.test.ts reads visit-statuses.ts) and fails
 * if the escalation controls are wired to the assignment state again.
 */
const ROOT = path.resolve(__dirname, '..', '..', '..', 'frontend', 'app');
const SCREENS = [
  { name: 'admin visit board', file: path.join(ROOT, 'admin', 'visits', 'page.tsx') },
  { name: 'reception visit board', file: path.join(ROOT, 'reception', 'visits', 'page.tsx') },
];
const read = (file: string) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');

describe.each(SCREENS)('$name: escalation target is independent of "Assign To"', ({ file }) => {
  const source = read(file);

  it('the escalate handler reads its own target state, not the host picked for reassignment', () => {
    const m = source.match(/const handleEscalate = async \(visit: Visit\) => \{([\s\S]*?)\n  \};/);
    expect(m).not.toBeNull();
    const body = m![1];
    expect(body).toContain('escalationTargetById[visit.id]');
    expect(body).not.toContain('selectedHostById');
  });

  it('the Target Manager select is bound to the escalation target only', () => {
    const m = source.match(/<select\s+value=\{(\w+)\}\s+onChange=\{\((?:e|event)\) => (\w+)\((?:e|event)\.target\.value\)\}\s+className="ui-input text-sm border-amber-500\/20/);
    expect(m).not.toBeNull();
    expect(m![1]).toBe('escalationTargetId');
    expect(m![2]).toBe('setEscalationTargetId');
  });

  it('Confirm Escalation is armed by the escalation target, Reassign by the assignment host', () => {
    expect(source).toContain('disabled={escalatePending || !escalationTargetId}');
    expect(source).not.toContain('disabled={escalatePending || !selectedHostId}');
    expect(source).toMatch(/disabled=\{reassignPending \|\| !selectedHostId\}|onClick=\{onReassign\}/);
  });

  it('every use of the routing panel passes the escalation target props', () => {
    const uses = source.match(/<AdminRoutingControls[\s\S]*?\/>/g) ?? [];
    expect(uses.length).toBeGreaterThan(0);
    for (const use of uses) {
      expect(use).toContain('escalationTargetId=');
      expect(use).toContain('setEscalationTargetId=');
    }
  });
});
