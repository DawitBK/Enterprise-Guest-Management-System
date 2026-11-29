/**
 * Every text-length limit a person can run into in GMS: the browser's copy of backend/src/core/utils/limits.ts.
 *
 * Same numbers, enforced in three places that must never drift apart: the backend validators (which refuse with a message naming the field), the database
 * columns, and here (every form input reads its maxLength from this object, so typing stops where the server would refuse). The backend test
 * `src/tests/frontend-limits-parity.test.ts` reads THIS file and fails if a number differs from the backend's. Change a number in both files.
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
