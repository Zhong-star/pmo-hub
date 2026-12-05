/** Every PMO Hub module shows times in the business timezone, never in UTC. */
export const BUSINESS_TIME_ZONE = 'America/Sao_Paulo';

const timestampFormatter = new Intl.DateTimeFormat('en-US', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: BUSINESS_TIME_ZONE,
});

const calendarDateFormatter = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' });

/** Format an instant as "Dec 5, 2026, 3:04 PM" in São Paulo time. Invalid input is returned unchanged. */
export function formatTimestamp(value: string | Date): string {
  const date = typeof value === 'string' ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) return typeof value === 'string' ? value : '';
  return timestampFormatter.format(date);
}

/** Format a date-only value ("2026-12-19") as "Dec 19, 2026" without shifting the calendar day. */
export function formatCalendarDate(value: string): string {
  const date = new Date(`${value.slice(0, 10)}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) return value;
  return calendarDateFormatter.format(date);
}

/** Format a date-only period as "Dec 19, 2026 – Jan 18, 2027". Missing ends show an em dash. */
export function formatDateRange(start?: string | null, end?: string | null): string {
  const from = start ? formatCalendarDate(start) : '—';
  const to = end ? formatCalendarDate(end) : '—';
  return `${from} – ${to}`;
}
