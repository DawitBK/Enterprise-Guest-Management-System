import { VISIT_STATUSES, type VisitStatusKey } from "./visit-statuses";

/**
 * How a visit is named in a message to staff: by its visit number (HO6-261207-016), never by the database id, which means nothing to the
 * person reading it. A visit that has no number yet (older rows) falls back to "Visit #id".
 */
export const visitLabel = (visit: { id: number; reference_number?: string | null }): string =>
  visit.reference_number || `Visit #${visit.id}`;

/** A status in the words the screens use ("Checked In"), not the stored code ("CHECKED_IN"). */
export const statusWords = (status: string): string => VISIT_STATUSES[status as VisitStatusKey]?.label ?? status;
