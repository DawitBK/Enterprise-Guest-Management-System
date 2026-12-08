import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from '@jest/globals';

/**
 * Found 2026-12-07 clicking the admin Services screen in a real browser (as a global administrator):
 *  1. Editing a service that already had two hosts showed NO host ticked. Host ids are bigint columns and reach the browser as strings; the
 *     form kept them as strings and compared them with Number(h.id), and "8" never equals 8. A host could not be un-ticked to be removed.
 *  2. A repeated name or a too-short name toasted "Failed to save service.", because the screen read `data.message` and the API puts the reason
 *     at `data.error.message`.
 *  3. Archive and Restore said nothing on success and nothing on failure.
 *
 * The frontend has no test runner, so this reads the screen (as visit-status-parity.test.ts does) and fails if any of the three comes back.
 */
const PAGE = path.resolve(__dirname, '..', '..', '..', 'frontend', 'app', 'admin', 'services', 'AdminServicesPage.tsx');
const source = fs.readFileSync(PAGE, 'utf8').replace(/\r\n/g, '\n');

describe('admin Services screen', () => {
  it('startEdit keeps host ids as numbers, the type the checkboxes compare with', () => {
    const m = source.match(/const startEdit = \(service: any\) => \{([\s\S]*?)\n  \};/);
    expect(m).not.toBeNull();
    expect(m![1]).toMatch(/host_ids:\s*service\.hosts\?\.map\(\(h: any\) => Number\(h\.id\)\)/);
  });

  it('a failed save shows the API reason (error.message) before any fallback', () => {
    const m = source.match(/const submit = async[\s\S]*?\n  \};/);
    expect(m).not.toBeNull();
    expect(m![0]).toContain('err?.response?.data?.error?.message');
    expect(m![0].indexOf('data?.error?.message')).toBeLessThan(m![0].indexOf('Failed to save service.'));
  });

  it.each([
    ['archive', 'deleteMutation', 'Service archived.'],
    ['restore', 'restoreMutation', 'Service restored.'],
  ])('%s tells the person what happened, on success and on failure', (_name, mutation, success) => {
    const start = source.indexOf(`${mutation}.mutate(s.id, {`);
    expect(start).toBeGreaterThan(-1);
    const call = source.slice(start, source.indexOf('});', start));
    expect(call).toContain(`toast.success("${success}")`);
    expect(call).toContain('onError');
    expect(call).toContain('reasonOf(');
  });
});
