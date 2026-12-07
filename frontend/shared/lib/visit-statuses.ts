import {
  Clock,
  CheckCircle2,
  XCircle,
  CalendarClock,
  AlertTriangle,
  Ban,
  RefreshCw,
  UserCheck,
  Timer,
  CircleDot,
  CircleOff,
} from "lucide-react";
import type { ComponentType } from "react";

/**
 * Canonical visit status registry — single source of truth for all status
 * labels, colors, and icons used across every dashboard.
 */

export type VisitStatusKey =
  | "PENDING"
  | "APPROVED"
  | "DECLINED"
  | "RESCHEDULED"
  | "ESCALATED"
  | "CANCELLED"
  | "REASSIGNED"
  | "CHECKED_IN"
  | "IN_PROGRESS"
  | "COMPLETED"
  | "NO_SHOW"
  | "EXPIRED"
  | "REASSIGNED_RESCHEDULED";

export interface VisitStatusMeta {
  label: string;
  /** Tailwind: border + bg + text classes for badge rendering */
  badgeClasses: string;
  /** Tailwind: text color for icons and inline highlights */
  color: string;
  icon: ComponentType<{ className?: string }>;
  /** Short human description for tooltips / aria */
  description: string;
  /** If true, this status is for historical data only and shouldn't be used for new actions */
  isLegacy?: boolean;
}

export const VISIT_STATUSES: Record<VisitStatusKey, VisitStatusMeta> = {
  PENDING: {
    label: "Pending",
    badgeClasses: "border-amber-500/30 bg-amber-500/10 text-amber-400",
    color: "text-amber-400",
    icon: Clock,
    description: "Awaiting host decision",
  },
  APPROVED: {
    label: "Approved",
    badgeClasses: "border-emerald-500/30 bg-emerald-500/10 text-emerald-400",
    color: "text-emerald-400",
    icon: CheckCircle2,
    description: "Host approved, ready for check-in",
  },
  DECLINED: {
    label: "Declined",
    badgeClasses: "border-rose-500/30 bg-rose-500/10 text-rose-400",
    color: "text-rose-400",
    icon: XCircle,
    description: "Host declined the visit",
  },
  RESCHEDULED: {
    label: "Rescheduled",
    badgeClasses: "border-sky-500/30 bg-sky-500/10 text-sky-400",
    color: "text-sky-400",
    icon: CalendarClock,
    description: "Moved to a different time slot",
  },
  ESCALATED: {
    label: "Escalated",
    badgeClasses: "border-orange-500/30 bg-orange-500/10 text-orange-400",
    color: "text-orange-400",
    icon: AlertTriangle,
    description: "Sent to reception for intervention",
  },
  CANCELLED: {
    label: "Cancelled",
    badgeClasses: "border-slate-600/30 bg-slate-600/10 text-slate-400",
    color: "text-slate-400",
    icon: Ban,
    description: "Visit was cancelled",
  },
  REASSIGNED: {
    label: "Reassigned",
    badgeClasses: "border-violet-500/30 bg-violet-500/10 text-violet-400",
    color: "text-violet-400",
    icon: RefreshCw,
    description: "Transferred to a different host",
  },
  REASSIGNED_RESCHEDULED: {
    label: "Reassigned & Rescheduled",
    badgeClasses: "border-indigo-500/30 bg-indigo-500/10 text-indigo-400",
    color: "text-indigo-400",
    icon: CalendarClock,
    description: "Transferred to a new host and moved to a different time",
  },
  CHECKED_IN: {
    label: "Checked In",
    badgeClasses: "border-cyan-500/30 bg-cyan-500/10 text-cyan-400",
    color: "text-cyan-400",
    icon: UserCheck,
    description: "Guest arrived and checked in",
  },
  IN_PROGRESS: {
    label: "In Progress",
    badgeClasses: "border-blue-500/30 bg-blue-500/10 text-blue-400",
    color: "text-blue-400",
    icon: Timer,
    description: "Visit is actively underway",
  },
  COMPLETED: {
    label: "Completed",
    badgeClasses: "border-emerald-600/30 bg-emerald-600/10 text-emerald-300",
    color: "text-emerald-300",
    icon: CircleDot,
    description: "Visit finished successfully",
  },
  NO_SHOW: {
    label: "No Show",
    badgeClasses: "border-red-500/30 bg-red-500/10 text-red-400",
    color: "text-red-400",
    icon: CircleOff,
    description: "Guest did not arrive",
  },
  EXPIRED: {
    label: "Expired",
    badgeClasses: "border-slate-700/30 bg-slate-700/10 text-slate-500",
    color: "text-slate-500",
    icon: Clock,
    description: "Visit window has passed",
  },
};

/** Ordered list of all status keys for filter dropdowns */
export const ALL_VISIT_STATUS_KEYS = [
  "PENDING",
  "APPROVED",
  "RESCHEDULED",
  "ESCALATED",
  "CHECKED_IN",
  "IN_PROGRESS",
  "COMPLETED",
  "DECLINED",
  "CANCELLED",
  "NO_SHOW",
  "EXPIRED",
  "REASSIGNED",
  "REASSIGNED_RESCHEDULED",
] as const satisfies readonly VisitStatusKey[];

/**
 * Canonical workflow states exposed in dashboard filters and manual status
 * controls. Deprecated/internal-only states like RECEIVED/REASSIGNED stay out
 * of operator-facing selectors, and ESCALATED/EXPIRED remain badge-only.
 */
export const DASHBOARD_VISIT_STATUS_KEYS = [
  "PENDING",
  "APPROVED",
  "RESCHEDULED",
  "CHECKED_IN",
  "IN_PROGRESS",
  "COMPLETED",
  "DECLINED",
  "CANCELLED",
  "NO_SHOW",
  "REASSIGNED",
  "REASSIGNED_RESCHEDULED",
] as const;

/**
 * Statuses a person can FILTER the visit lists by. Every stored status has visits behind it, and the backend filters by any of them, so the filter
 * offers all of them, including ESCALATED (the reception intervention queue) and EXPIRED, which the manual status control below must not offer.
 */
export const VISIT_FILTER_STATUS_KEYS = [
  ...DASHBOARD_VISIT_STATUS_KEYS,
  "ESCALATED",
  "EXPIRED",
] as const;

/**
 * Visits a person can still Approve or Decline from the screens: the backend's APPROVABLE_VISIT_STATUSES minus APPROVED (already decided).
 * ESCALATED is included so whoever an escalation lands on (management, reception) gets the same Approve / Decline buttons as for a new request.
 * visit-status-parity.test.ts ties this list to the backend.
 */
export const DECIDABLE_VISIT_STATUSES = ["PENDING", "ESCALATED"] as const;
export const isDecidableVisitStatus = (status?: string | null) =>
  (DECIDABLE_VISIT_STATUSES as readonly string[]).includes(String(status));

/**
 * Statuses the backend lets `PATCH /visits/:id/status` set: the operator list minus the three that need a new slot or host (those go through the
 * reschedule and reassign actions, which the backend insists on). Mirrors backend/src/modules/visits/visit-statuses.ts
 * (OPERATOR_VISIT_STATUSES minus DEDICATED_ENDPOINT_VISIT_STATUSES); backend/src/tests/visit-status-parity.test.ts fails if they drift.
 */
export const MANUAL_VISIT_STATUS_KEYS = [
  "PENDING",
  "APPROVED",
  "DECLINED",
  "CHECKED_IN",
  "IN_PROGRESS",
  "COMPLETED",
  "CANCELLED",
  "NO_SHOW",
] as const;

/**
 * The lifecycle: which status may follow which. A copy of VisitStateMachine.TRANSITIONS in the backend (core/status/VisitStateMachine.ts), kept
 * here so the screen offers only moves the server will accept instead of every status and then an "Illegal lifecycle transition" error.
 * backend/src/tests/visit-status-parity.test.ts reads this table and fails on any difference.
 */
export const VISIT_TRANSITIONS: Record<VisitStatusKey, readonly VisitStatusKey[]> = {
  PENDING: ["APPROVED", "DECLINED", "CANCELLED", "EXPIRED", "ESCALATED", "REASSIGNED", "REASSIGNED_RESCHEDULED"],
  APPROVED: ["CHECKED_IN", "CANCELLED", "NO_SHOW", "RESCHEDULED", "EXPIRED", "ESCALATED", "REASSIGNED", "REASSIGNED_RESCHEDULED"],
  DECLINED: ["PENDING"],
  RESCHEDULED: ["PENDING", "APPROVED", "CANCELLED", "ESCALATED", "REASSIGNED", "REASSIGNED_RESCHEDULED", "EXPIRED"],
  REASSIGNED: ["PENDING", "APPROVED", "DECLINED", "CANCELLED", "ESCALATED", "REASSIGNED", "REASSIGNED_RESCHEDULED", "EXPIRED"],
  REASSIGNED_RESCHEDULED: ["PENDING", "APPROVED", "DECLINED", "CANCELLED", "ESCALATED", "REASSIGNED", "REASSIGNED_RESCHEDULED", "EXPIRED"],
  CHECKED_IN: ["IN_PROGRESS", "COMPLETED", "CANCELLED"],
  IN_PROGRESS: ["COMPLETED", "ESCALATED"],
  COMPLETED: [],
  CANCELLED: ["PENDING"],
  NO_SHOW: ["RESCHEDULED", "CANCELLED"],
  ESCALATED: ["APPROVED", "DECLINED", "CHECKED_IN", "CANCELLED", "REASSIGNED", "EXPIRED"],
  EXPIRED: ["RESCHEDULED", "CANCELLED"],
};

/**
 * What the manual status control offers for a visit that is in `current`: the visit's own status (so the box shows where it is, including
 * ESCALATED and EXPIRED, which are not selectable targets) plus every manual status the lifecycle allows next.
 */
export function manualStatusOptions(current: string): VisitStatusKey[] {
  const next = (VISIT_TRANSITIONS as Record<string, readonly VisitStatusKey[] | undefined>)[current] ?? [];
  const options = MANUAL_VISIT_STATUS_KEYS.filter((s) => s !== current && next.includes(s));
  return (current in VISIT_STATUSES ? [current as VisitStatusKey, ...options] : options);
}

/** Statuses that are considered "active" (not terminal) */
export const ACTIVE_STATUSES: VisitStatusKey[] = [
  "PENDING",
  "APPROVED",
  "RESCHEDULED",
  "ESCALATED",
  "REASSIGNED",
  "REASSIGNED_RESCHEDULED",
  "CHECKED_IN",
  "IN_PROGRESS",
];

/**
 * Statuses that are terminal (no further transitions). Mirrors the backend's TERMINAL_VISIT_LIFECYCLE_STATUSES (NO_SHOW was missing here);
 * visit-status-parity.test.ts fails on any difference. Only a finished visit can be archived (the server refuses a live one), so the
 * Archive button is offered on these and no others.
 */
export const TERMINAL_VISIT_STATUS_KEYS = ["CANCELLED", "DECLINED", "COMPLETED", "EXPIRED", "NO_SHOW"] as const;
export const TERMINAL_STATUSES: VisitStatusKey[] = [...TERMINAL_VISIT_STATUS_KEYS];
export const isArchivableVisitStatus = (status?: string | null) =>
  (TERMINAL_VISIT_STATUS_KEYS as readonly string[]).includes(String(status));

/**
 * Get the status metadata for a given status string.
 * Falls back to a neutral "Unknown" style if the status is not recognized.
 */
export function getStatusMeta(status: string): VisitStatusMeta {
  const key = status.toUpperCase() as VisitStatusKey;
  return (
    VISIT_STATUSES[key] ?? {
      label: status,
      badgeClasses: "border-slate-700 bg-slate-800 text-slate-400",
      color: "text-slate-400",
      icon: Clock,
      description: "Unknown status",
      }
  );
}

export function readableVisitStatus(status: string) {
  return getStatusMeta(status).label;
}
