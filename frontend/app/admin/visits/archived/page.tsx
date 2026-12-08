"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArchiveRestore, ArrowLeft, Building, Clock, Loader2, User as UserIcon } from "lucide-react";
import { toast } from "sonner";
import PaginationControls from "@shared/components/PaginationControls";
import { RoleGate } from "@shared/components/RoleGate";
import { useVisitsList } from "@features/visits/hooks";
import { useRestoreManagedVisit } from "@features/management/hooks";
import { DEFAULT_PAGE_SIZE } from "@shared/lib/pagination";
import { formatDateTime } from "@shared/lib/datetime";
import { statusWords, visitLabel } from "@shared/lib/visit-label";
import { VISIT_STATUSES, type VisitStatusKey } from "@shared/lib/visit-statuses";

/**
 * Archived visits: the visits an administrator archived (they leave every other list; their history is kept). This is the only screen that shows
 * them, and the only place to bring one back. Listing and restoring are administrator-only on the backend too; an office administrator sees only
 * their own office's.
 */
export default function ArchivedVisitsPage() {
  return (
    <RoleGate allow={["admin"]} fallbackHref="/admin">
      <ArchivedVisitsContent />
    </RoleGate>
  );
}

function ArchivedVisitsContent() {
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [confirmingId, setConfirmingId] = useState<number | null>(null);
  const restoreMutation = useRestoreManagedVisit();

  // The list is searched a moment after typing stops, not on every key.
  useEffect(() => {
    const timer = setTimeout(() => setSearch(searchInput.trim()), 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const visitsQuery = useVisitsList({
    page,
    limit: DEFAULT_PAGE_SIZE,
    archived: "true",
    q: search || undefined,
    sort_by: "scheduled_start",
    sort_order: "desc",
  });

  const visits = visitsQuery.data?.data ?? [];
  const meta = visitsQuery.data?.meta;
  const total = meta?.total ?? 0;

  const restore = async (visit: { id: number; reference_number?: string | null }) => {
    try {
      await restoreMutation.mutateAsync(visit.id);
      toast.success(`${visitLabel(visit)} restored. It is back in the visit lists.`);
      setConfirmingId(null);
      // The last visit on the last page was just restored: step back so the page is not empty.
      if (visits.length === 1 && page > 1) setPage(page - 1);
    } catch (err: unknown) {
      const message = (err as { response?: { data?: { error?: { message?: string } } } })?.response?.data?.error?.message;
      toast.error(message ?? `Unable to restore ${visitLabel(visit)}.`);
    }
  };

  return (
    <div className="space-y-8">
      <section className="ui-hero">
        <Link href="/admin/visits" className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-widest text-slate-400 hover:text-white">
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          Back to the visit console
        </Link>
        <h1 className="mt-4 text-3xl font-semibold tracking-tight text-white">Archived visits</h1>
        <p className="mt-3 max-w-3xl text-sm leading-6 text-slate-400">
          Visits an administrator archived. They are out of every list, but their history, notes and rating are kept. Restoring one puts it back in the
          visit lists with the status it had when it was archived.
        </p>
      </section>

      <section className="ui-card ui-card-elevated">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h2 className="text-2xl font-semibold text-white">Archive</h2>
            <p className="mt-2 text-sm text-slate-400" role="status">
              {visitsQuery.isLoading ? "Loading archived visits…" : `${total} archived ${total === 1 ? "visit" : "visits"}${search ? ` ${total === 1 ? "matches" : "match"} your search` : ""}.`}
            </p>
          </div>
          <input
            type="search"
            aria-label="Search archived visits"
            placeholder="Visit number, guest or host…"
            value={searchInput}
            onChange={(event) => {
              setSearchInput(event.target.value);
              setPage(1);
            }}
            className="ui-input w-full sm:w-80"
          />
        </div>

        {visitsQuery.isLoading ? (
          <div className="mt-8 grid gap-4">
            {Array.from({ length: 3 }).map((_, index) => (
              <div key={index} className="h-24 animate-pulse rounded-2xl bg-slate-800/70" />
            ))}
          </div>
        ) : visitsQuery.isError ? (
          <div className="mt-8 rounded-2xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-300" role="alert">
            We couldn&apos;t load the archived visits right now.
          </div>
        ) : visits.length === 0 ? (
          <div className="mt-8 rounded-2xl border border-dashed border-slate-800 p-8 text-center text-sm text-slate-400">
            {search ? "No archived visit matches that search." : "Nothing has been archived."}
          </div>
        ) : (
          <div className="mt-8 grid gap-4" data-testid="archived-visits">
            {visits.map((visit) => {
              const statusMeta = VISIT_STATUSES[visit.status as VisitStatusKey];
              const confirming = confirmingId === visit.id;
              return (
                <article key={visit.id} className="rounded-2xl border border-slate-800 bg-slate-950/70 p-5" data-testid="archived-visit-row">
                  <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-3">
                        <h3 className="text-lg font-semibold text-white">{visitLabel(visit)}</h3>
                        <span className={`rounded-full border px-3 py-1 text-xs uppercase tracking-[0.2em] ${statusMeta?.badgeClasses ?? "border-slate-700 text-slate-300"}`}>
                          {statusWords(visit.status)}
                        </span>
                      </div>
                      <div className="mt-3 grid gap-2 text-sm text-slate-400 md:grid-cols-2">
                        <span className="inline-flex items-center gap-2">
                          <UserIcon className="h-4 w-4" aria-hidden="true" />
                          {visit.guest?.name ?? "Unknown guest"}
                          {visit.host?.name ? ` · host ${visit.host.name}` : ""}
                        </span>
                        <span className="inline-flex items-center gap-2">
                          <Building className="h-4 w-4" aria-hidden="true" />
                          {[visit.office?.name, visit.department?.name].filter(Boolean).join(" · ") || "No office"}
                        </span>
                        <span className="inline-flex items-center gap-2">
                          <Clock className="h-4 w-4" aria-hidden="true" />
                          Scheduled {formatDateTime(visit.scheduled_start)}
                        </span>
                        <span className="inline-flex items-center gap-2">
                          <ArchiveRestore className="h-4 w-4" aria-hidden="true" />
                          Archived {formatDateTime(visit.archived_at)}
                        </span>
                      </div>
                    </div>

                    {confirming ? (
                      <div className="flex flex-wrap items-center gap-3" role="group" aria-label={`Confirm restoring ${visitLabel(visit)}`}>
                        <span className="text-sm text-slate-300">Put {visitLabel(visit)} back in the lists?</span>
                        <button
                          type="button"
                          onClick={() => void restore(visit)}
                          disabled={restoreMutation.isPending}
                          className="ui-btn border-emerald-500/50 bg-emerald-500/10 px-4 py-2 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/20"
                        >
                          {restoreMutation.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <ArchiveRestore className="h-3.5 w-3.5" aria-hidden="true" />}
                          Yes, restore
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmingId(null)}
                          disabled={restoreMutation.isPending}
                          className="ui-btn ui-btn-secondary px-4 py-2 text-xs"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        aria-label={`Restore ${visitLabel(visit)}`}
                        onClick={() => setConfirmingId(visit.id)}
                        className="ui-btn border-emerald-500/50 bg-emerald-500/10 px-4 py-2 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/20"
                      >
                        <ArchiveRestore className="h-3.5 w-3.5" aria-hidden="true" />
                        Restore
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}

        {meta && meta.totalPages > 1 ? (
          <PaginationControls
            page={page}
            onPageChange={(next) => {
              setConfirmingId(null);
              setPage(next);
            }}
            hasPrevious={page > 1}
            hasNext={page < meta.totalPages}
            totalPages={meta.totalPages}
            isLoading={visitsQuery.isFetching}
          />
        ) : null}
      </section>
    </div>
  );
}
