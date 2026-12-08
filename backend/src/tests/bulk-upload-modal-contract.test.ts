import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from '@jest/globals';

/**
 * The user import (bulk-import-strict.test.ts) refuses a file with any problem as one 400/403 whose error.details.rows lists every row, and it never
 * guesses: a blank role is refused for a new person, names must match what exists. The upload dialog must agree with that:
 *  - it must not invent values the file does not hold (a role defaulted to "host", a name taken from any two-word cell such as an office),
 *  - it must show the server's list of problems (a toast with the first message would hide the other rows),
 *  - its template must carry the real offices, departments and services (a REFERENCE sheet) so the names in a filled-in file can match.
 * The frontend has no test runner, so this reads the dialog's source, as the other contract tests do.
 */
const PAGE = path.resolve(__dirname, '..', '..', '..', 'frontend', 'features', 'guests', 'components', 'BulkUploadModal.tsx');
const source = fs.readFileSync(PAGE, 'utf8').replace(/\r\n/g, '\n');

describe('bulk user upload dialog', () => {
  it('does not default a missing role or guess a name from another cell', () => {
    const start = source.indexOf('const mappedRows = json.map');
    expect(start).toBeGreaterThan(-1);
    const mapping = source.slice(start, source.indexOf('});', start));
    expect(mapping).not.toMatch(/roles:[^\n]*\|\|\s*['"]host['"]/);
    expect(mapping).not.toContain('split(\' \').length');
    expect(mapping).not.toMatch(/full_name:[^\n]*split\('@'\)/);
  });

  it('shows the server\'s per-row problems and says nothing was imported', () => {
    expect(source).toContain('err?.response?.data?.error');
    expect(source).toContain('apiError?.details?.rows');
    expect(source).toContain('Nothing was imported.');
    expect(source).toContain('data-testid="bulk-import-problems"');
  });

  it('ships the real offices, departments and services in the template', () => {
    expect(source).toContain('catalogApi.listOffices()');
    expect(source).toContain('catalogApi.listDepartments()');
    expect(source).toContain('catalogApi.listServices()');
    expect(source).toContain('"REFERENCE"');
  });
});
