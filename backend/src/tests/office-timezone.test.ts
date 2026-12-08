/**
 * Owner, 2026-12-08: "Offices with no timezone show slot times in UTC." The organisation import created every office without a time zone, and the
 * availability code read such an office as UTC, so a rule written as 09:00 produced slots at 09:00 UTC that every staff screen (fixed to the
 * platform's business zone) shows as 12:00. An office with no zone is now read in BUSINESS_TIMEZONE (default Etc/GMT-3); new offices
 * always get a zone written; a zone must be a real name; and changing an office's zone rewrites its future unbooked slots (booked ones stay).
 * Real database; rows are created here and removed by tag.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { sequelize } from '../infrastructure/database/sequelize';
import { appConfig } from '../config/app.config';
import { Office } from '../infrastructure/database/models';
import { effectiveOfficeTimezone } from '../shared/time/office-timezone';
import { isValidTimeZone } from '../shared/time/zone';
import { AvailabilityService } from '../modules/scheduling/availability.service';
import { AvailabilityRepository } from '../modules/scheduling/availability.repository';
import { OfficeService } from '../modules/offices/office.service';
import { mapOfficeToDTO } from '../modules/offices/office.dto';
import { createOfficeSchema, updateOfficeSchema } from '../modules/offices/office.schema';

const TAG = 'OFFTZ-TEST';
const EMAIL = `${TAG.toLowerCase()}-host@examplecorp.example`;
let officeId = 0;
let hostId = 0;
let ruleId = 0;

const q = async (sql: string, replacements: Record<string, unknown> = {}) => {
  const [rows]: any = await sequelize.query(sql, { replacements });
  return rows as any[];
};
const cleanup = async () => {
  await sequelize.transaction(async (t) => {
    await sequelize.query(`SET LOCAL gms.platform_vault = 'unlocked'`, { transaction: t });
    const x = (sql: string) => sequelize.query(sql, { transaction: t });
    const offices = `(SELECT id FROM offices WHERE name LIKE '${TAG}%')`;
    await x(`DELETE FROM time_slots WHERE office_id IN ${offices}`);
    await x(`DELETE FROM recurring_availability WHERE office_id IN ${offices}`);
    await x(`DELETE FROM hosts WHERE office_id IN ${offices}`);
    await x(`DELETE FROM users WHERE email = '${EMAIL}'`);
    await x(`DELETE FROM departments WHERE office_id IN ${offices}`);
    await x(`DELETE FROM offices WHERE name LIKE '${TAG}%'`);
  });
};
/** The UTC hours (and how many slots) a rule's future unbooked slots sit at. */
const hoursOfFutureSlots = async (booked = false) =>
  (
    await q(
      `SELECT DISTINCT extract(hour FROM start_time AT TIME ZONE 'UTC')::int AS h FROM time_slots
        WHERE office_id = :o AND start_time > now() AND is_booked = :b ORDER BY 1`,
      { o: officeId, b: booked },
    )
  ).map((r) => r.h as number);

describe('office time zone', () => {
  beforeAll(async () => {
    await sequelize.authenticate();
    await cleanup();
    // An office exactly as the organisation import used to write it: no time zone.
    officeId = Number((await q(`INSERT INTO offices (name, timezone) VALUES ('${TAG} legacy office', NULL) RETURNING id`))[0].id);
    const dept = Number((await q(`INSERT INTO departments (name, office_id) VALUES ('${TAG} dept', :o) RETURNING id`, { o: officeId }))[0].id);
    const user = Number(
      (await q(`INSERT INTO users (full_name, email, password_hash, status, created_at, updated_at) VALUES ('${TAG} host', '${EMAIL}', 'x', 'ACTIVE', NOW(), NOW()) RETURNING id`))[0].id,
    );
    hostId = Number((await q(`INSERT INTO hosts (user_id, office_id, department_id) VALUES (:u, :o, :d) RETURNING id`, { u: user, o: officeId, d: dept }))[0].id);
    ruleId = Number(
      (
        await q(
          `INSERT INTO recurring_availability (host_id, office_id, recurrence_type, start_time, end_time, is_available, created_at, updated_at)
           VALUES (:h, :o, 'DAILY', '09:00:00', '10:00:00', true, NOW(), NOW()) RETURNING id`,
          { h: hostId, o: officeId },
        )
      )[0].id,
    );
  }, 60000);

  afterAll(async () => {
    await cleanup();
  }, 60000);

  it('the business zone is a real zone and is what an office without one falls back to, never UTC', () => {
    expect(isValidTimeZone(appConfig.businessTimezone)).toBe(true);
    expect(effectiveOfficeTimezone(null)).toBe(appConfig.businessTimezone);
    expect(effectiveOfficeTimezone('')).toBe(appConfig.businessTimezone);
    expect(effectiveOfficeTimezone('   ')).toBe(appConfig.businessTimezone);
    expect(effectiveOfficeTimezone('Mars/Phobos')).toBe(appConfig.businessTimezone); // not a zone: used to make Intl throw
    expect(effectiveOfficeTimezone('Africa/Nairobi')).toBe('Africa/Nairobi');
    expect(effectiveOfficeTimezone('UTC')).toBe('UTC'); // an office can still choose UTC on purpose
    expect(appConfig.businessTimezone).not.toBe('UTC');
  });

  it('the availability code reads a zone-less office in the business zone, and an unknown office too', async () => {
    expect(await new AvailabilityRepository().findOfficeTimezone(officeId)).toBe(appConfig.businessTimezone);
    expect(await (new AvailabilityService() as any).resolveOfficeTimezone(null)).toBe(appConfig.businessTimezone);
  });

  it('a 09:00 rule in a zone-less office produces slots at 09:00 local (06:00 UTC), not 09:00 UTC', async () => {
    await new AvailabilityService().rebuildOfficeSlots(officeId, 3);
    // Example City is UTC+3 all year, so local 09:00 to 10:00 is 06:00 to 07:00 UTC.
    expect(await hoursOfFutureSlots()).toEqual([6]);
  });

  it('changing the zone through the service rewrites future unbooked slots and leaves booked ones where they were', async () => {
    const slotId = Number(
      (
        await q(
          `INSERT INTO time_slots (host_id, office_id, availability_rule_id, start_time, end_time, is_booked, slot_state)
           VALUES (:h, :o, :r, now() + interval '2 days' + interval '5 minutes', now() + interval '2 days' + interval '35 minutes', true, 'BOOKED') RETURNING id`,
          { h: hostId, o: officeId, r: ruleId },
        )
      )[0].id,
    );
    const before = (await q(`SELECT start_time FROM time_slots WHERE id = :id`, { id: slotId }))[0].start_time;
    const dto = await new OfficeService().updateOffice(officeId, { timezone: 'UTC' });
    expect(dto.timezone).toBe('UTC');
    expect(await hoursOfFutureSlots()).toEqual([9]); // 09:00 local in a UTC office is 09:00 UTC
    const after = (await q(`SELECT start_time FROM time_slots WHERE id = :id`, { id: slotId }))[0].start_time;
    expect(new Date(after).getTime()).toBe(new Date(before).getTime()); // the booked slot did not move
    expect(await hoursOfFutureSlots(true)).toHaveLength(1);
  });

  it('saving the same zone again does not rebuild anything', async () => {
    const ids = (await q(`SELECT id FROM time_slots WHERE office_id = :o AND NOT is_booked AND start_time > now() ORDER BY id`, { o: officeId })).map((r) => r.id);
    await new OfficeService().updateOffice(officeId, { timezone: 'UTC' });
    const again = (await q(`SELECT id FROM time_slots WHERE office_id = :o AND NOT is_booked AND start_time > now() ORDER BY id`, { o: officeId })).map((r) => r.id);
    expect(again).toEqual(ids);
  });

  it('a new office with no zone gets the business zone written on the row; editing another field of an old one does not touch its zone', async () => {
    const made: any = await Office.create({ name: `${TAG} fresh office`, address: 'x', city: 'x', country: 'x', latitude: 9, longitude: 38 } as any);
    expect((await q(`SELECT timezone FROM offices WHERE id = :id`, { id: made.id }))[0].timezone).toBe(appConfig.businessTimezone);

    const legacy = Number((await q(`INSERT INTO offices (name, timezone) VALUES ('${TAG} legacy 2', NULL) RETURNING id`))[0].id);
    await new OfficeService().updateOffice(legacy, { city: 'Somewhere' });
    expect((await q(`SELECT timezone FROM offices WHERE id = :id`, { id: legacy }))[0].timezone).toBeNull();
    // ...but what it reports is the zone it is read in
    expect(mapOfficeToDTO({ id: legacy, name: 'x', address: 'x', city: 'x', country: 'x', timezone: null as any, active: true }).timezone).toBe(appConfig.businessTimezone);
  });

  it('the screens agree: no "slot times use UTC" text, and the shown zone comes from the same setting', () => {
    const frontend = path.resolve(__dirname, '..', '..', '..', 'frontend');
    const page = fs.readFileSync(path.join(frontend, 'app', 'admin', 'offices', 'page.tsx'), 'utf8');
    const datetime = fs.readFileSync(path.join(frontend, 'shared', 'lib', 'datetime.ts'), 'utf8');
    expect(page).not.toMatch(/slot times use UTC/);
    expect(page).toContain('timezone: GMS_TIMEZONE');
    expect(datetime).toContain('process.env.NEXT_PUBLIC_BUSINESS_TIMEZONE');
  });

  it('an office cannot be saved with a blank or invented zone', () => {
    const base = { name: 'Office', address: 'Some street', city: 'City', country: 'Country', latitude: 9, longitude: 38 };
    expect(createOfficeSchema.safeParse({ body: { ...base, timezone: 'Etc/GMT-3' } }).success).toBe(true);
    expect(createOfficeSchema.safeParse({ body: { ...base, timezone: 'UTC' } }).success).toBe(true);
    expect(createOfficeSchema.safeParse({ body: { ...base, timezone: 'Mars/Phobos' } }).success).toBe(false);
    expect(createOfficeSchema.safeParse({ body: { ...base, timezone: '' } }).success).toBe(false);
    expect(updateOfficeSchema.safeParse({ body: { timezone: 'Africa/Nairobi' } }).success).toBe(true);
    expect(updateOfficeSchema.safeParse({ body: { timezone: '' } }).success).toBe(false); // used to be saved, then read as UTC
    expect(updateOfficeSchema.safeParse({ body: { timezone: 'Mars/Phobos' } }).success).toBe(false);
    expect(updateOfficeSchema.safeParse({ body: { city: 'Elsewhere' } }).success).toBe(true);
  });
});
