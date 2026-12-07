"use client";

import { useState } from "react";
import { Loader2, XCircle } from "lucide-react";
import { toast } from "sonner";
import { useVisitDecision } from "./hooks";
import { GMS_LIMITS } from "@shared/lib/limits";
import { visitLabel } from "@shared/lib/visit-label";

/** The part of a visit the decision flow needs: its id for the call, its number for the words on screen. */
export type DecisionVisitRef = { id: number; reference_number?: string | null };

type DeclineDialogProps = {
  visit: DecisionVisitRef | null;
  isPending: boolean;
  onConfirm: (reason: string) => void;
  onCancel: () => void;
};

/**
 * Declining a visit tells the guest and records the decision, so it asks first and takes an optional reason.
 * The reason is stored on the approval row (`approvals.reason`, up to GMS_LIMITS.approvalReason) and shown to staff in the visit panels;
 * the guest's notice does not repeat it. Before this dialog existed the column and its limit were in place and nothing could fill them.
 */
function DeclineReasonDialog({ visit, isPending, onConfirm, onCancel }: DeclineDialogProps) {
  const [reason, setReason] = useState("");
  if (!visit) return null;
  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center px-4">
      <button
        type="button"
        aria-label="Close decline dialog"
        className="absolute inset-0 bg-slate-950/70"
        onClick={isPending ? undefined : onCancel}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="decline-visit-title"
        className="relative w-full max-w-md rounded-2xl border border-slate-800 bg-slate-950 p-6 text-slate-100 shadow-2xl"
      >
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-rose-500/10 text-rose-400">
            <XCircle className="h-5 w-5" />
          </div>
          <div>
            <h2 id="decline-visit-title" className="text-base font-semibold">
              Decline {visitLabel(visit)}?
            </h2>
            <p className="text-xs text-slate-400">The guest is told their request was declined.</p>
          </div>
        </div>
        <label className="mt-5 block text-xs font-semibold uppercase tracking-[0.15em] text-slate-500" htmlFor="decline-visit-reason">
          Reason (optional)
        </label>
        <textarea
          id="decline-visit-reason"
          value={reason}
          maxLength={GMS_LIMITS.approvalReason}
          onChange={(event) => setReason(event.target.value)}
          rows={3}
          placeholder="Kept for staff in the visit record"
          className="mt-2 w-full rounded-xl border border-slate-800 bg-slate-900/60 px-3 py-2 text-sm text-slate-100 outline-none placeholder:text-slate-600 focus:border-rose-500/60"
        />
        <p className="mt-1 text-right text-[10px] text-slate-600">
          {reason.length}/{GMS_LIMITS.approvalReason}
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" className="ui-btn ui-btn-secondary px-4 py-2 text-sm" onClick={onCancel} disabled={isPending}>
            Keep pending
          </button>
          <button
            type="button"
            className="ui-btn px-4 py-2 text-sm font-semibold bg-rose-600 text-white hover:bg-rose-500 disabled:opacity-60"
            onClick={() => onConfirm(reason.trim())}
            disabled={isPending}
          >
            {isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : "Decline visit"}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * The one way every console (administrator, host, reception) approves or declines a visit: it names the visit by its number in the
 * confirmation message, asks before declining, and carries the optional reason. Render `dialog` once in the page.
 */
export function useVisitDecisionFlow(onDone?: () => void) {
  const mutation = useVisitDecision();
  const [declineTarget, setDeclineTarget] = useState<DecisionVisitRef | null>(null);

  const run = (visit: DecisionVisitRef, decision: "APPROVED" | "DECLINED", reason?: string) => {
    mutation.mutate(
      { visitId: visit.id, decision, ...(reason ? { reason } : {}) },
      {
        onSuccess: () => {
          toast.success(`${visitLabel(visit)} ${decision === "APPROVED" ? "approved" : "declined"}.`);
          setDeclineTarget(null);
          onDone?.();
        },
        onError: (error: unknown) => {
          const response = (error as { response?: { data?: { error?: { message?: string }; message?: string } } })?.response?.data;
          toast.error(response?.error?.message ?? response?.message ?? "We could not update the decision right now.");
        },
      },
    );
  };

  return {
    approve: (visit: DecisionVisitRef) => run(visit, "APPROVED"),
    askDecline: (visit: DecisionVisitRef) => setDeclineTarget(visit),
    isPending: mutation.isPending,
    dialog: (
      <DeclineReasonDialog
        key={declineTarget?.id ?? "closed"}
        visit={declineTarget}
        isPending={mutation.isPending}
        onConfirm={(reason) => declineTarget && run(declineTarget, "DECLINED", reason)}
        onCancel={() => setDeclineTarget(null)}
      />
    ),
  };
}
