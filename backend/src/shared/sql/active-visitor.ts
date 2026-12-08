import { TERMINAL_VISIT_LIFECYCLE_STATUSES, VISIT_STATUS_APPROVED, VISIT_STATUS_CHECKED_IN, VISIT_STATUS_IN_PROGRESS } from '../../core/status/status-catalog';

/**
 * ONE definition of an "active visitor", used by the dashboard tile (operations.repository.ts) and by the guest list's `active` filter
 * (guest.repository.ts), so the number on the tile and the list it opens always agree.
 *
 * Found 2026-12-07: the admin Guests tile said "Active Visitors 10" and clicking it listed 0 guests. The tile counted guests with an approved,
 * checked-in or in-progress visit OR any future visit; the list counted only guests with a future visit. Both also counted a guest whose only
 * upcoming visit was cancelled, declined or expired, and the list counted archived visits.
 *
 * A guest is active when they have a visit that has not been archived and is either happening or approved now (APPROVED, CHECKED_IN,
 * IN_PROGRESS) or still ahead of us and not finished (any future visit that is not CANCELLED, DECLINED, COMPLETED, EXPIRED or NO_SHOW).
 *
 * The values come from the status catalogue, never from a request, so they are written straight into the SQL.
 */
const quote = (values: readonly string[]) => values.map((value) => `'${value}'`).join(', ');

export const ACTIVE_VISITOR_NOW_STATUSES = [VISIT_STATUS_APPROVED, VISIT_STATUS_CHECKED_IN, VISIT_STATUS_IN_PROGRESS] as const;

/** A predicate over one row of `visits`; pass the table alias (`'v'`) when the query aliases it, nothing when it does not. */
export const activeVisitorPredicate = (alias = ''): string => {
  const col = (name: string) => (alias ? `${alias}.${name}` : name);
  return (
    `${col('deleted_at')} IS NULL AND (` +
    `${col('status')} IN (${quote(ACTIVE_VISITOR_NOW_STATUSES)}) ` +
    `OR (${col('scheduled_start')} > NOW() AND ${col('status')} NOT IN (${quote(TERMINAL_VISIT_LIFECYCLE_STATUSES)}))` +
    `)`
  );
};
