import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from '@jest/globals';
import { createDepartmentSchema } from '../modules/departments/department.schema';

/**
 * Found 2026-12-07 creating two departments in a row on the admin Departments screen as a global administrator: the first save worked, the
 * second failed with "Office id has an invalid value". Office ids are bigint columns, so the API sends them as strings ("3"); the form's reset
 * after a save filled the office with `offices[0]?.id` as it came (a string) and the create schema, correctly, accepts a number only. The reset
 * also pre-selected the first office, which the form does not do when it first opens ("Select office"), so a second department could land in an
 * office nobody chose.
 *
 * The frontend has no test runner, so this reads the screen (the way visit-status-parity.test.ts reads visit-statuses.ts) and fails if the reset
 * can hand the form a raw API id again. The schema half pins the other side of the contract: a string office id stays refused.
 */
const PAGE = path.resolve(__dirname, '..', '..', '..', 'frontend', 'app', 'admin', 'departments', 'page.tsx');
const source = fs.readFileSync(PAGE, 'utf8').replace(/\r\n/g, '\n');

describe('admin Departments form: the office id is always a number', () => {
  const reset = source.match(/const resetForm = \(\) => \{([\s\S]*?)\n  \};/);

  it('has a resetForm to check', () => {
    expect(reset).not.toBeNull();
  });

  it('never fills the office from a raw list entry (offices[0]?.id is a string from the API)', () => {
    expect(reset![1]).not.toMatch(/offices\[\d+\]/);
  });

  it('wraps what it uses for the office in Number(...), as the other form paths do', () => {
    const office = reset![1].match(/office_id:\s*([^\n]+(?:\n[^\n]+)?)/);
    expect(office).not.toBeNull();
    expect(office![1]).toMatch(/Number\(officeId\)/);
    expect(office![1]).toMatch(/Number\(officeFilter/);
  });

  it('the create schema still refuses an office id sent as a string', () => {
    expect(createDepartmentSchema.safeParse({ body: { name: 'Finance', office_id: '3' } }).success).toBe(false);
    expect(createDepartmentSchema.safeParse({ body: { name: 'Finance', office_id: 3 } }).success).toBe(true);
  });
});

describe('admin Departments form: editing cannot offer a move the API refuses', () => {
  it('the Parent Office select is disabled while a department is being edited, with the reason shown', () => {
    const select = source.match(/<select\s+value=\{form\.office_id\}[\s\S]*?<\/select>/);
    expect(select).not.toBeNull();
    expect(select![0]).toContain('disabled={officeScopedAdmin || editingId !== null}');
    expect(source).toContain('A department stays in the office it was created in');
  });
});
