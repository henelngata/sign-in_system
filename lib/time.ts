/** East Africa Time (UTC+3) unless TIMEZONE says otherwise. */
export const timezone = process.env.TIMEZONE || 'Africa/Nairobi';

const dayFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
});
const timeFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: timezone, hour: '2-digit', minute: '2-digit', hour12: false,
});
const stampFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: timezone, dateStyle: 'medium', timeStyle: 'medium',
});
const longDateFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
});

const hourFmt = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: 'numeric', hour12: false });

/** "Good morning" / "Good afternoon" / "Good evening" in the configured timezone. */
export function greeting(d = new Date()) {
  const h = Number(hourFmt.format(d));
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

/** Today's calendar date (YYYY-MM-DD) in the configured timezone. */
export const localDay = (d = new Date()) => dayFmt.format(d);
export const localTime = (iso?: string | null) => (iso ? timeFmt.format(new Date(iso)) : '');
export const localStamp = (iso?: string | null) => (iso ? stampFmt.format(new Date(iso)) : '');
export const longDate = (day: string) => longDateFmt.format(new Date(`${day}T12:00:00Z`));
export const nowIso = () => new Date().toISOString();
export const isDay = (s: unknown): s is string =>
  typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));

export function shiftDay(day: string, delta: number) {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------- Late arrivals
//
// REPORTING_TIME (HH:MM, default 08:00) and LATE_GRACE_MINUTES (default 0): a sign-in after
// reporting time + grace counts as late. Set REPORTING_TIME=off to stop flagging.
const minutesOf = (hhmm: string) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};
export const reportingTime = () => {
  const raw = (process.env.REPORTING_TIME ?? '08:00').trim();
  return minutesOf(raw) === null ? null : raw.padStart(5, '0');
};
const lateAfterMinutes = () => {
  const r = reportingTime();
  return r === null ? null : minutesOf(r)! + Math.max(0, Number(process.env.LATE_GRACE_MINUTES || 0) || 0);
};
/** True when this sign-in (ISO time) was after reporting time + grace, in the configured timezone. */
export function isLate(signInIso?: string | null) {
  const limit = lateAfterMinutes();
  if (limit === null || !signInIso) return false;
  return minutesOf(localTime(signInIso))! > limit;
}
