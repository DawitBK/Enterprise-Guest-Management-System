/**
 * Where a notification leads, in one place for the bell in the portal header and the notification centre page.
 *
 * Both used to guess from the type alone, and the centre page did not lead anywhere at all (a row only marked itself read), so a host told
 * "visit escalated to you" had to go and find the visit. The server now puts `visit_id` in the metadata of every visit notification: a
 * staff member opens that visit's panel in place, a guest goes to that visit's page.
 */
export type NotificationLike = { type: string; metadata?: Record<string, unknown> | null };

export type NotificationTarget =
  | { kind: 'visit-panel'; visitId: number; label: string }
  | { kind: 'link'; href: string; label: string }
  | { kind: 'none' };

export const visitIdOf = (item: NotificationLike): number | null => {
  const raw = item.metadata?.visit_id;
  const id = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : NaN;
  return Number.isInteger(id) && id > 0 ? id : null;
};

/** `homeHref` is the portal the viewer is in: /dashboard (guest), /host, /reception or /admin. */
export function notificationTarget(item: NotificationLike, homeHref: string): NotificationTarget {
  const isGuest = homeHref === '/dashboard';

  // All three end with the guest needing a new booking; the visit itself is closed and has nothing left to open.
  if (isGuest && (item.type === 'REBOOK_VISIT' || item.type === 'VISIT_EXPIRED' || item.type === 'VISIT_NO_SHOW')) {
    return { kind: 'link', href: '/dashboard/book', label: 'Book a new visit' };
  }

  const visitId = visitIdOf(item);
  if (visitId) {
    return isGuest
      ? { kind: 'link', href: `/dashboard/visits/${visitId}`, label: 'Open visit' }
      : { kind: 'visit-panel', visitId, label: 'Open visit' };
  }

  if (item.type.includes('ESCALATED')) {
    if (homeHref === '/reception') return { kind: 'link', href: '/reception/visits?status=ESCALATED', label: 'Open escalated visits' };
    if (homeHref === '/host') return { kind: 'link', href: '/host/visits?status=ESCALATED', label: 'Open escalated visits' };
    if (homeHref === '/admin') return { kind: 'link', href: '/admin/visits', label: 'Open visits' };
    return { kind: 'link', href: '/dashboard/visits', label: 'Open visits' };
  }
  if (item.type.includes('CHECKIN') && homeHref === '/reception') {
    return { kind: 'link', href: '/reception/checkin', label: 'Open check-in' };
  }
  if (item.type.includes('VISIT') || item.type.includes('CREDENTIAL')) {
    return { kind: 'link', href: isGuest ? '/dashboard/visits' : `${homeHref}/visits`, label: 'Open visits' };
  }
  return { kind: 'none' };
}
