/**
 * Pure time-zone name check, with no configuration behind it (the env schema uses it, so it must not import the config).
 * A zone is valid when Intl knows it ("Etc/GMT-3", "UTC"); anything else makes Intl throw a RangeError, which in the availability
 * code surfaced as a 500 on every rule, slot and booking of the office that held it.
 */
export function isValidTimeZone(zone: unknown): zone is string {
  if (typeof zone !== 'string' || zone.trim() === '') return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone.trim() });
    return true;
  } catch {
    return false;
  }
}
