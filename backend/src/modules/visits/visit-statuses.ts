import {
  LEGACY_VISIT_LIFECYCLE_STATUSES,
  NON_OCCUPYING_VISIT_LIFECYCLE_STATUSES,
  STORED_VISIT_LIFECYCLE_STATUSES,
  TERMINAL_VISIT_LIFECYCLE_STATUSES,
  VISIT_LIFECYCLE_STATUSES,
} from "../../core/status/status-catalog";

export const OPERATOR_VISIT_STATUSES = [
  "PENDING",
  "APPROVED",
  "DECLINED",
  "RESCHEDULED",
  "REASSIGNED",
  "REASSIGNED_RESCHEDULED",
  "CHECKED_IN",
  "IN_PROGRESS",
  "COMPLETED",
  "CANCELLED",
  "NO_SHOW",
] as const;

export const DISPLAY_VISIT_STATUSES = VISIT_LIFECYCLE_STATUSES;
export const LEGACY_VISIT_STATUSES = LEGACY_VISIT_LIFECYCLE_STATUSES;
export const STORED_VISIT_STATUSES = STORED_VISIT_LIFECYCLE_STATUSES;
export const TERMINAL_VISIT_STATUSES = TERMINAL_VISIT_LIFECYCLE_STATUSES;
export const NON_OCCUPYING_VISIT_STATUSES = NON_OCCUPYING_VISIT_LIFECYCLE_STATUSES;
/**
 * Statuses `ApprovalService.decideVisit()` accepts. ESCALATED is here because the person a visit is escalated to
 * (management, reception) must decide it THROUGH the decision ledger: before this, Approve/Decline on an escalated visit
 * fell through to a plain status change that wrote no Approval row, no audit entry and told the guest nothing.
 * (frontend/shared/lib/visit-statuses.ts keeps `DECIDABLE_VISIT_STATUSES` for the screens; visit-status-parity.test.ts ties them.)
 */
export const APPROVABLE_VISIT_STATUSES = ["PENDING", "ESCALATED", "APPROVED"] as const;

/**
 * Legal lifecycle statuses that `PATCH /visits/:id/status` refuses, because reaching them means choosing a new time slot or a new host:
 * only `POST /visits/:id/reschedule` and `POST /visits/:id/reassign` may set them. The screen's manual status control must not offer them
 * (frontend/shared/lib/visit-statuses.ts keeps its own copy; backend/src/tests/visit-status-parity.test.ts ties the two together).
 */
export const DEDICATED_ENDPOINT_VISIT_STATUSES = ["RESCHEDULED", "REASSIGNED", "REASSIGNED_RESCHEDULED"] as const;

export const VISIT_STATUS_GROUPS = {
  READY_ARRIVALS: ["APPROVED", "CHECKED_IN", "IN_PROGRESS"],
} as const;

export type OperatorVisitStatus = (typeof OPERATOR_VISIT_STATUSES)[number];
