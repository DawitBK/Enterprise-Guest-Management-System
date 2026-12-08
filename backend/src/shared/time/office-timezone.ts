import { appConfig } from '../../config/app.config';
import { isValidTimeZone } from './zone';

/**
 * The zone an office's local times ("09:00" in an availability rule, a slot's start) are read in.
 *
 * An office that has none of its own (the organisation import created every office without one, so most real offices) used to be read as UTC,
 * while every staff screen shows times in the platform's business zone: a rule written as 09:00 produced slots that read 12:00 on screen. The
 * fallback is the business zone (BUSINESS_TIMEZONE, default Etc/GMT-3, the same setting name DMS uses), not UTC. A stored value that
 * is not a real zone name falls back the same way instead of throwing.
 */
export function effectiveOfficeTimezone(stored: unknown): string {
  return isValidTimeZone(stored) ? stored.trim() : appConfig.businessTimezone;
}

/**
 * A moment as text for a message (a notification, an alert line), in the business zone and in the form the staff screens use ("Dec 8, 2026, 9:00 AM").
 * Messages used to call toLocaleString() on the server, which writes the time in whatever zone the server process runs in: right on a server set to
 * Example City, three hours off on one set to UTC. An invalid date reads "unknown time" rather than throwing.
 */
export function formatBusinessDateTime(value: unknown): string {
  const date = value instanceof Date ? value : new Date(value as string | number);
  if (Number.isNaN(date.getTime())) return 'unknown time';
  return new Intl.DateTimeFormat('en-US', {
    timeZone: appConfig.businessTimezone,
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(date);
}

/** The time of day only, same zone ("9:00 AM"). */
export function formatBusinessTime(value: unknown): string {
  const date = value instanceof Date ? value : new Date(value as string | number);
  if (Number.isNaN(date.getTime())) return 'unknown time';
  return new Intl.DateTimeFormat('en-US', { timeZone: appConfig.businessTimezone, hour: 'numeric', minute: '2-digit' }).format(date);
}
