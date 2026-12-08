/**
 * Three-layer parity for every text limit: the backend validators, the database columns and the frontend inputs say the same number.
 *
 * Found by comparing the layers: several validators had no `.max()` (a 300-character name was refused by the DATABASE with "One or more values in this request are
 * not in a valid format", naming no field) and the forms had no maxLength at all (only 3 inputs of the whole app). Now core/utils/limits.ts is the one list, every
 * validator uses it, and frontend/shared/lib/limits.ts is its copy, read here as text so the two can never differ without this test failing.
 */
import fs from 'node:fs';
import path from 'node:path';
import { GMS_LIMITS, tooLong } from '../core/utils/limits';
import { createUserSchema, updateUserSchema } from '../modules/users/user.schema';
import { userRegistrationSchema, userCredentialsSchema } from '../modules/auth/auth.schema';
import { createOfficeSchema, updateOfficeSchema } from '../modules/offices/office.schema';
import { createDepartmentSchema } from '../modules/departments/department.schema';
import { createServiceSchema } from '../modules/services/service.schema';
import { updateOwnGuestProfileSchema } from '../modules/guests/guest.schema';
import { createVisitSchema } from '../modules/visits/visit.schema';

const frontendFile = path.resolve(__dirname, '../../../frontend/shared/lib/limits.ts');
const frontend = fs.readFileSync(frontendFile, 'utf8');
const frontendLimits: Record<string, number> = {};
for (const m of frontend.matchAll(/^\s*([A-Za-z]+):\s*(\d+),/gm)) frontendLimits[m[1] as string] = Number(m[2]);

describe('frontend/shared/lib/limits.ts is a copy of core/utils/limits.ts', () => {
  it('has exactly the same keys and numbers', () => {
    expect(frontendLimits).toEqual({ ...GMS_LIMITS });
  });

  it('every GMS_LIMITS.<key> used anywhere in the frontend names a key that exists', () => {
    const root = path.resolve(__dirname, '../../../frontend');
    const bad: string[] = [];
    let used = 0;
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (['node_modules', '.next', '.next-mirror'].includes(e.name)) continue;
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.tsx?$/.test(e.name)) {
          for (const m of fs.readFileSync(p, 'utf8').matchAll(/GMS_LIMITS\.([A-Za-z]+)/g)) {
            used++;
            if (!((m[1] as string) in GMS_LIMITS)) bad.push(`${path.relative(root, p)}: ${m[1]}`);
          }
        }
      }
    };
    walk(root);
    expect(bad).toEqual([]);
    expect(used).toBeGreaterThan(40); // the forms really do read it
  });
});

const over = (key: keyof typeof GMS_LIMITS, extra = 1): string => 'x'.repeat(GMS_LIMITS[key] + extra);
const messages = (r: { success: boolean; error?: { issues: Array<{ message: string }> } }): string[] => (r.success ? [] : (r.error as { issues: Array<{ message: string }> }).issues.map((i) => i.message));
const OK_USER = { email: 'a@b.co', password: 'secret1', roles: ['guest'] };

describe('every validator refuses one character over the limit, and names the field', () => {
  it('users: name, email, phone', () => {
    expect(createUserSchema.safeParse({ body: { ...OK_USER, full_name: 'x'.repeat(GMS_LIMITS.fullName) } }).success).toBe(true);
    expect(messages(createUserSchema.safeParse({ body: { ...OK_USER, full_name: over('fullName') } }))).toContain(tooLong('Name', 'fullName'));
    expect(messages(createUserSchema.safeParse({ body: { ...OK_USER, phone: '1'.repeat(GMS_LIMITS.phone + 1) } }))).toContain(tooLong('Phone number', 'phone'));
    expect(messages(createUserSchema.safeParse({ body: { ...OK_USER, email: 'a'.repeat(GMS_LIMITS.email) + '@b.co' } })).join()).toMatch(/at most 255/);
    expect(messages(updateUserSchema.safeParse({ body: { full_name: over('fullName') } }))).toContain(tooLong('Name', 'fullName'));
  });

  it('registration and sign-in', () => {
    const body = { email: 'a@b.co', password: 'secret1' };
    expect(messages(userRegistrationSchema.safeParse({ body: { ...body, company: over('company') } }))).toContain(tooLong('Company', 'company'));
    expect(messages(userRegistrationSchema.safeParse({ body: { ...body, government_id: over('governmentId') } }))).toContain(tooLong('Government ID', 'governmentId'));
    expect(messages(userRegistrationSchema.safeParse({ body: { ...body, full_name: over('fullName') } }))).toContain(tooLong('Name', 'fullName'));
    expect(messages(userCredentialsSchema.safeParse({ body: { email: 'a'.repeat(300) + '@b.co', password: 'x'.repeat(8) } })).join()).toMatch(/at most 255/);
  });

  it('offices, departments, services', () => {
    const office = { name: 'HQ', address: '12345', city: 'Addis', country: 'ET', timezone: 'Etc/GMT-3', latitude: 1, longitude: 1 };
    expect(createOfficeSchema.safeParse({ body: office }).success).toBe(true);
    for (const [field, key, label] of [['name', 'officeName', 'Office name'], ['address', 'officeAddress', 'Address'], ['city', 'city', 'City'], ['country', 'country', 'Country'], ['timezone', 'timezone', 'Timezone']] as const) {
      expect(messages(createOfficeSchema.safeParse({ body: { ...office, [field]: over(key) } }))).toContain(tooLong(label, key));
      expect(messages(updateOfficeSchema.safeParse({ body: { [field]: over(key) } }))).toContain(tooLong(label, key));
    }
    expect(messages(createDepartmentSchema.safeParse({ body: { name: over('departmentName'), office_id: 1 } }))).toContain(tooLong('Department name', 'departmentName'));
    expect(messages(createServiceSchema.safeParse({ body: { name: over('serviceName'), department_id: 1, duration_minutes: 30 } }))).toContain(tooLong('Service name', 'serviceName'));
  });

  it('guest profile and visit booking', () => {
    for (const [field, key, label] of [['company', 'company', 'Company'], ['government_id', 'governmentId', 'Government ID'], ['notes', 'guestNotes', 'Notes'], ['emergency_contact_name', 'emergencyContact', 'Emergency contact name'], ['emergency_contact_phone', 'phone', 'Emergency contact phone']] as const) {
      expect(messages(updateOwnGuestProfileSchema.safeParse({ body: { [field]: over(key) } }))).toContain(tooLong(label, key));
    }
    const visit = { office_id: 1, time_slot_id: 1 };
    expect(messages(createVisitSchema.safeParse({ body: { ...visit, purpose: over('purpose') } }))).toContain(tooLong('Purpose', 'purpose'));
    expect(messages(createVisitSchema.safeParse({ body: { ...visit, guest_payload: { full_name: over('fullName'), email: 'a@b.co' } } }))).toContain(tooLong('Guest name', 'fullName'));
  });
});

describe('"use client" is the first statement of every frontend file that has it', () => {
  it('no file has code or an import before the directive (tsc and lint accept it; only next build fails)', () => {
    const root = path.resolve(__dirname, '../../../frontend');
    const bad: string[] = [];
    let seen = 0;
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (['node_modules', '.next', '.next-mirror'].includes(e.name)) continue;
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(tsx|ts|jsx|js)$/.test(e.name)) {
          const text = fs.readFileSync(p, 'utf8');
          const at = text.search(/^\s*(['"])use client\1\s*;?/m);
          if (at < 0) continue;
          seen++;
          const before = text.slice(0, at).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '').trim();
          if (before) bad.push(`${path.relative(root, p)}: ${JSON.stringify(before.slice(0, 60))}`);
        }
      }
    };
    walk(root);
    expect(seen).toBeGreaterThan(20);
    expect(bad).toEqual([]);
  });
});
