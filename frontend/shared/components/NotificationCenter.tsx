'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, Bell, CheckCheck, Filter, Loader2 } from 'lucide-react';
import { useMarkAllNotificationsRead, useMarkNotificationRead, useNotificationsPage } from '@features/notifications/hooks';
import PaginationControls from '@shared/components/PaginationControls';
import { notificationTarget } from '@shared/lib/notification-links';
import { useManagementStore } from '@state/management.store';

type FilterMode = 'all' | 'unread';
const PAGE_SIZE = 15;

/**
 * The notification centre of every portal. It was four byte-identical page files whose copy spoke of "your guest journey" to a host, an
 * administrator and reception, and whose rows could only be marked read. `homeHref` is the portal it sits in; each row now leads to what
 * it is about (see shared/lib/notification-links.ts).
 */
export default function NotificationCenter({ homeHref }: { homeHref: '/dashboard' | '/host' | '/reception' | '/admin' }) {
  const isGuest = homeHref === '/dashboard';
  const [filter, setFilter] = useState<FilterMode>('all');
  const [page, setPage] = useState(1);
  const notificationsQuery = useNotificationsPage({ page, limit: PAGE_SIZE });
  const markReadMutation = useMarkNotificationRead();
  const markAllMutation = useMarkAllNotificationsRead();
  const { open: openPanel } = useManagementStore();

  const notifications = useMemo(() => notificationsQuery.data?.data ?? [], [notificationsQuery.data]);
  const filteredNotifications = useMemo(
    () => notifications.filter((item) => (filter === 'unread' ? !item.is_read : true)),
    [filter, notifications]
  );
  const unreadCount = notifications.filter((item) => !item.is_read).length;
  const totalPages = notificationsQuery.data?.meta?.totalPages ?? 1;

  const changeFilter = (mode: FilterMode) => {
    setFilter(mode);
    setPage(1);
  };

  return (
    <div className="space-y-8">
      <section className="ui-hero">
        <p className="text-xs uppercase tracking-[0.35em] text-slate-500">Notification center</p>
        <h1 className="mt-3 text-3xl font-semibold tracking-tight text-white sm:text-4xl">
          {isGuest
            ? 'Track approvals, credential updates, and arrival instructions.'
            : 'Requests, escalations and arrivals that concern you.'}
        </h1>
        <p className="mt-3 max-w-2xl text-sm leading-6 text-slate-400 sm:text-base">
          {isGuest
            ? "Everything that changes in your guest journey lands here so you don't have to guess the latest visit state."
            : 'Every visit waiting for your decision, handed to you, moved or cancelled lands here. Open one to act on it.'}
        </p>
      </section>

      <section className="ui-card ui-card-elevated">
        <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div className="flex items-center gap-3">
            <Bell className="h-5 w-5 text-cyan-400" />
            <div>
              <p className="text-lg font-semibold text-white">{unreadCount} unread update{unreadCount === 1 ? '' : 's'}</p>
              <p className="text-sm text-slate-400">Mark updates as handled once you&apos;ve reviewed them.</p>
            </div>
          </div>

          <div className="flex flex-wrap gap-3">
            <div className="inline-flex rounded-full border border-slate-800 bg-slate-950 p-1" role="tablist" aria-label="Notification filter">
              {(['all', 'unread'] as FilterMode[]).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => changeFilter(mode)}
                  role="tab"
                  aria-selected={filter === mode}
                  className={`rounded-full px-4 py-2 text-sm transition ${
                    filter === mode ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <span className="inline-flex items-center gap-2">
                    <Filter className="h-4 w-4" />
                    {mode === 'all' ? 'All' : 'Unread'}
                  </span>
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => markAllMutation.mutate()}
              disabled={markAllMutation.isPending || unreadCount === 0}
              className="ui-btn ui-btn-secondary"
            >
              {markAllMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCheck className="h-4 w-4" />}
              Mark all read
            </button>
          </div>
        </div>

        {notificationsQuery.isLoading ? (
          <div className="mt-8 grid gap-3">
            {Array.from({ length: 5 }).map((_, index) => (
              <div key={index} className="h-24 animate-pulse rounded-2xl bg-slate-800/70" />
            ))}
          </div>
        ) : notificationsQuery.isError ? (
          <div className="mt-8 rounded-2xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-200">
            Notifications are unavailable right now.
          </div>
        ) : filteredNotifications.length === 0 ? (
          <div className="mt-8 rounded-2xl border border-dashed border-slate-800 bg-slate-950/60 p-5 text-sm text-slate-400">
            {filter === 'unread' ? 'You are all caught up.' : 'No notifications yet. Visit and credential updates will appear here.'}
          </div>
        ) : (
          <div className="mt-8 space-y-3">
            {filteredNotifications.map((notification) => {
              const target = notificationTarget(notification, homeHref);
              const markRead = () => {
                if (!notification.is_read) markReadMutation.mutate(notification.id);
              };
              return (
                <div
                  key={notification.id}
                  className={`rounded-2xl border p-4 transition ${
                    notification.is_read
                      ? 'border-slate-800 bg-slate-950/60 text-slate-400'
                      : 'border-cyan-500/20 bg-cyan-500/10 text-slate-100'
                  }`}
                >
                  <div className="flex items-start justify-between gap-4">
                    <button
                      type="button"
                      onClick={markRead}
                      className="block min-w-0 flex-1 text-left"
                      aria-label={`${notification.is_read ? 'Read' : 'Unread'} notification: ${notification.title}`}
                    >
                      <p className="font-medium">{notification.title}</p>
                      <p className="mt-1 text-sm">{notification.message}</p>
                    </button>
                    <span className="rounded-full border border-slate-700 px-3 py-1 text-[11px] uppercase tracking-[0.22em] text-slate-300">
                      {notification.is_read ? 'Read' : 'New'}
                    </span>
                  </div>
                  {target.kind !== 'none' && (
                    <div className="mt-4">
                      {target.kind === 'visit-panel' ? (
                        <button
                          type="button"
                          onClick={() => {
                            markRead();
                            openPanel('VISIT', target.visitId);
                          }}
                          className="ui-btn ui-btn-primary inline-flex items-center gap-2"
                        >
                          {target.label}
                          <ArrowRight className="h-4 w-4" />
                        </button>
                      ) : (
                        <Link href={target.href} onClick={markRead} className="ui-btn ui-btn-primary inline-flex items-center gap-2">
                          {target.label}
                          <ArrowRight className="h-4 w-4" />
                        </Link>
                      )}
                    </div>
                  )}
                  <p className="mt-3 text-xs uppercase tracking-[0.22em] text-slate-500">
                    {new Date(notification.created_at).toLocaleString()}
                  </p>
                </div>
              );
            })}
          </div>
        )}

        <PaginationControls
          page={page}
          onPageChange={setPage}
          hasPrevious={page > 1}
          hasNext={page < totalPages}
          totalPages={totalPages}
          isLoading={notificationsQuery.isLoading}
        />
      </section>
    </div>
  );
}
