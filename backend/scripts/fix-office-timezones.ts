/**
 * One-off repair: give every office that has no (or a mistyped) time zone the platform's business zone, and write its future slots again in it.
 *
 * Background: the organisation import created every office without a time zone, and the availability code read such an office as UTC. A rule
 * written as 09:00 therefore produced slots at 09:00 UTC, which every staff screen (fixed to Etc/GMT-3) shows as 12:00. Since 2026-12-08
 * an office with no zone is read in BUSINESS_TIMEZONE (default Etc/GMT-3) and new offices always get one written; this deals with the
 * rows and slots the old code already wrote.
 *
 * What it touches, per affected office: `offices.timezone` is set to BUSINESS_TIMEZONE, and for every availability rule of that office the future
 * UNBOOKED slots are removed and written again in that zone (the same rebuild the Offices screen does when an administrator changes a zone).
 * Booked slots, visits, rules and people are not touched, so nobody's appointment moves. Safe to re-run: once the zones are set, nothing is left.
 * DRY RUN BY DEFAULT: it prints, per office, how many rules, future unbooked slots (would be rebuilt) and future BOOKED slots (stay as they are,
 * so they may sit at the old hour; a person may want to check them) there are, and changes nothing unless --apply is given.
 * In production --apply also needs I_UNDERSTAND_THIS_CHANGES_SLOTS=<the database name>.
 *
 * Usage (from GMS/backend):
 *   dev:   node scripts/run-with-env.js development scripts/fix-office-timezones.ts            (dry run)
 *          node scripts/run-with-env.js development scripts/fix-office-timezones.ts --apply
 *   live:  node scripts/run-with-env.js production  scripts/fix-office-timezones.ts            (dry run first)
 *          I_UNDERSTAND_THIS_CHANGES_SLOTS=gmsprod node scripts/run-with-env.js production scripts/fix-office-timezones.ts --apply
 * or `npm run offices:timezones[:prod] -- [--apply]`. Take a database backup before the first --apply on gmsprod.
 */
import { QueryTypes } from 'sequelize';
import { sequelize } from '../src/infrastructure/database/sequelize';
import { appConfig } from '../src/config/app.config';
import { isValidTimeZone } from '../src/shared/time/zone';
import { AvailabilityService } from '../src/modules/scheduling/availability.service';

interface OfficeRow {
  id: string;
  name: string;
  timezone: string | null;
  rules: string;
  unbooked: string;
  booked: string;
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  await sequelize.authenticate();
  const dbName = String((sequelize.config as { database?: string }).database ?? '');
  console.log(`Database: ${dbName}  (NODE_ENV=${process.env.NODE_ENV})`);
  console.log(`Business time zone: ${appConfig.businessTimezone}`);
  console.log(apply ? 'Mode: APPLY (zones and future unbooked slots will be changed)' : 'Mode: DRY RUN (nothing is changed; pass --apply)');

  if (apply && appConfig.isProduction && process.env.I_UNDERSTAND_THIS_CHANGES_SLOTS !== dbName) {
    console.error(`Refusing: in production, --apply needs I_UNDERSTAND_THIS_CHANGES_SLOTS=${dbName}`);
    await sequelize.close();
    process.exit(2);
  }

  const offices = await sequelize.query<OfficeRow>(
    `SELECT o.id::text AS id, o.name, o.timezone,
            (SELECT count(*) FROM recurring_availability r WHERE r.office_id = o.id)::text AS rules,
            (SELECT count(*) FROM time_slots s WHERE s.office_id = o.id AND s.start_time > now() AND NOT s.is_booked)::text AS unbooked,
            (SELECT count(*) FROM time_slots s WHERE s.office_id = o.id AND s.start_time > now() AND s.is_booked)::text AS booked
       FROM offices o ORDER BY o.id`,
    { type: QueryTypes.SELECT },
  );
  const affected = offices.filter((o) => !o.timezone || !o.timezone.trim() || !isValidTimeZone(o.timezone));
  console.log(`Offices: ${offices.length}; with no zone or a zone that is not a real name: ${affected.length}`);
  for (const o of affected) {
    const why = !o.timezone || !o.timezone.trim() ? 'no zone' : `unknown zone "${o.timezone}"`;
    console.log(`  #${o.id} ${o.name}: ${why}; rules ${o.rules}; future unbooked slots ${o.unbooked} (rebuilt); future booked slots ${o.booked} (kept)`);
  }

  if (apply && affected.length > 0) {
    const availability = new AvailabilityService();
    for (const o of affected) {
      await sequelize.query(`UPDATE offices SET timezone = :zone, updated_at = now() WHERE id = :id`, {
        replacements: { zone: appConfig.businessTimezone, id: o.id },
      });
      const rebuilt = await availability.rebuildOfficeSlots(Number(o.id));
      console.log(`  #${o.id} ${o.name}: zone set to ${appConfig.businessTimezone}; ${rebuilt} rule(s) rebuilt`);
    }
  }
  await sequelize.close();
}

main().catch(async (err) => {
  console.error(err);
  await sequelize.close().catch(() => undefined);
  process.exit(1);
});
