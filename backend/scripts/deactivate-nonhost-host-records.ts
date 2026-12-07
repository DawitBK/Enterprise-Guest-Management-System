/**
 * One-off cleanup: stop people who are not hosts from being bookable as hosts.
 *
 * Background: `UserService.bulkImport` used to create a Host and a HostProfile for EVERY spreadsheet row, so each guest, receptionist and
 * administrator it imported appeared in the host lists and in the booking host picker, and a visit routed to one had nobody who could
 * approve it. The import is fixed (bulk-import-host-records.test.ts); this deals with the rows the old build already wrote.
 *
 * What it touches: `hosts` rows that are ACTIVE and whose person holds roles ONLY from {guest, reception, admin} (at least one of them) and
 * none of host, super_host, super_reception, super_admin. super_reception and super_host are left alone on purpose (escalation targets),
 * and so is the platform account. The rows are set to active = false: nothing is deleted (visits reference them and the foreign keys are
 * RESTRICT), a person's account and roles are untouched, and an administrator can reactivate a host from the Hosts screen. Safe to re-run.
 * DRY RUN BY DEFAULT: it prints counts (never a name or an address) and changes nothing unless --apply is given. It also counts the visits
 * still waiting on such a host, because those are the ones that are stuck; they are NOT moved, a person has to reassign them.
 *
 * Usage (from GMS/backend):
 *   dev:   node scripts/run-with-env.js development scripts/deactivate-nonhost-host-records.ts           (dry run)
 *          node scripts/run-with-env.js development scripts/deactivate-nonhost-host-records.ts --apply
 *   live:  node scripts/run-with-env.js production  scripts/deactivate-nonhost-host-records.ts           (dry run first)
 *          node scripts/run-with-env.js production  scripts/deactivate-nonhost-host-records.ts --apply
 * or `npm run hosts:deactivate-nonhosts[:prod] -- [--apply]`. Take a database backup before the first --apply on gmsprod.
 */

import { QueryTypes } from 'sequelize';
import { sequelize } from '../src/infrastructure/database/sequelize';

const CANDIDATES = `
  FROM hosts h
  JOIN users u ON u.id = h.user_id
  WHERE h.active = true
    AND u.email NOT LIKE '%@platform.invalid'
    AND EXISTS (
      SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id
       WHERE ur.user_id = u.id AND r.name IN ('guest', 'reception', 'admin')
    )
    AND NOT EXISTS (
      SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id
       WHERE ur.user_id = u.id AND r.name IN ('host', 'super_host', 'super_reception', 'super_admin')
    )
`;

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  await sequelize.authenticate();
  const dbName = (sequelize.config as { database?: string }).database;
  console.log(`Database: ${dbName}  (NODE_ENV=${process.env.NODE_ENV})`);
  console.log(apply ? 'Mode: APPLY (rows will be changed)' : 'Mode: DRY RUN (nothing is changed; pass --apply to deactivate)');

  const [{ n }] = await sequelize.query<{ n: string }>(`SELECT count(*)::text AS n ${CANDIDATES}`, { type: QueryTypes.SELECT });
  console.log(`Active host records that belong to people with no host role: ${n}`);

  const [{ stuck }] = await sequelize.query<{ stuck: string }>(
    `SELECT count(*)::text AS stuck FROM visits v
      WHERE v.deleted_at IS NULL
        AND v.status IN ('PENDING', 'RESCHEDULED', 'REASSIGNED', 'REASSIGNED_RESCHEDULED', 'ESCALATED', 'APPROVED')
        AND v.assigned_host_id IN (SELECT h.id ${CANDIDATES})`,
    { type: QueryTypes.SELECT },
  );
  console.log(`Visits still open and assigned to one of them (not moved by this script; reassign them): ${stuck}`);

  if (apply && Number(n) > 0) {
    const [, meta] = (await sequelize.query(`UPDATE hosts SET active = false WHERE id IN (SELECT h.id ${CANDIDATES})`)) as [
      unknown,
      { rowCount?: number },
    ];
    console.log(`Deactivated: ${meta?.rowCount ?? 'unknown number of'} host record(s).`);
  }
  await sequelize.close();
}

main().catch(async (err) => {
  console.error(err);
  await sequelize.close().catch(() => undefined);
  process.exit(1);
});
