/**
 * Every text-length limit a person can run into in GMS, in ONE place.
 *
 * The same number is enforced three times and must never drift apart: here (the validators refuse with a message that NAMES the field), in the database
 * (the VARCHAR(255) columns), and in the browser (frontend/shared/lib/limits.ts, which every form input reads for its maxLength).
 * `src/tests/frontend-limits-parity.test.ts` reads the frontend copy and fails if a number differs.
 *
 * Why it exists: several validators had no `.max()` at all, so a 300-character name passed validation and was stopped by the DATABASE, which answered
 * "One or more values in this request are not in a valid format." naming no field; and the forms had no maxLength, so nothing stopped the typing.
 * 255 = the column width. `text` columns (office address, visit purpose) have no database limit, so these are product limits chosen to be generous.
 */
export const GMS_LIMITS = {
  fullName: 255,
  email: 255,
  phone: 255,
  company: 255,
  governmentId: 255,
  emergencyContact: 255,
  officeName: 255,
  officeAddress: 1000,
  city: 255,
  country: 255,
  timezone: 255,
  departmentName: 100,
  serviceName: 100,
  purpose: 2000,
  guestNotes: 2000,
  visitNote: 500,
  visitReason: 500,
  feedbackComment: 1000,
  approvalReason: 500,
  credentialReason: 500,
  availabilityLabel: 120,
  availabilityNotes: 500,
  messageContent: 8000,
  documentUrl: 2000,
} as const;

export type GmsLimitKey = keyof typeof GMS_LIMITS;

/** The message for a field that is too long, naming the field. */
export const tooLong = (label: string, key: GmsLimitKey): string => `${label} can be at most ${GMS_LIMITS[key]} characters.`;
