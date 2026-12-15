// ### For humans
// - Game time. A session runs over N working days (Mon–Fri), 9:00–17:00; the board meeting is day N+1 at 9:00.
// - Time is one number: minutes since day 1, 00:00 (day d, minute m → (d-1)*1440 + m). Day 1 is a Monday.
// - Helpers format time ("czw 4 · 10:20"), parse it ("d3 9:30"), and move it forward while skipping nights.
// - `first` is the day of the month of day 1 (optional), so labels can say "czw 4" instead of "czw (d4)".

export const DAY_START = 9 * 60;
export const DAY_END = 17 * 60;
export const WEEKDAYS = ['pon', 'wt', 'śr', 'czw', 'pt'];
const WEEKDAYS_LONG = ['poniedziałek', 'wtorek', 'środa', 'czwartek', 'piątek'];

export const at = (day, minute) => (day - 1) * 1440 + minute;
export const dayOf = (t) => Math.floor(t / 1440) + 1;
export const minuteOf = (t) => ((t % 1440) + 1440) % 1440;
export const weekdayOf = (day) => (((day - 1) % 5) + 5) % 5;
export const deadlineOf = (days) => at(days + 1, DAY_START);
export const hhmm = (m) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;

// Day of the month for a working day, skipping weekends (day 6 is the Monday after day 5).
export const dateOf = (day, first) => (first ? first + (day - 1) + 2 * Math.floor((day - 1) / 5) : null);

export function dayLabel(day, first) {
  const d = dateOf(day, first);
  return d ? `${WEEKDAYS[weekdayOf(day)]} ${d}` : `${WEEKDAYS[weekdayOf(day)]} (d${day})`;
}

export const fmt = (t, first) => `${dayLabel(dayOf(t), first)} · ${hhmm(minuteOf(t))}`;

export function fmtLong(t, first, days) {
  const day = dayOf(t);
  const d = dateOf(day, first);
  const progress = days && day <= days ? ` (dzień ${day} z ${days} dni roboczych)` : '';
  return `${WEEKDAYS_LONG[weekdayOf(day)]}${d ? ` ${d}-go` : ''}, godz. ${hhmm(minuteOf(t))}${progress}`;
}

// Pull a time into working hours: before 9:00 → 9:00 that day; 17:00 or later → 9:00 the next working day.
export function normalize(t) {
  const m = minuteOf(t);
  if (m < DAY_START) return at(dayOf(t), DAY_START);
  if (m >= DAY_END) return at(dayOf(t) + 1, DAY_START);
  return t;
}

export const addWork = (t, minutes) => normalize(t + minutes);

// The next half-hour mark in working time (10:10 → 10:30, 16:45 → next day 9:00).
export const nextTick = (t) => normalize(Math.floor(t / 30) * 30 + 30);

// "9", "9:30", "14.30" → minutes after midnight.
export function parseHour(s) {
  const m = String(s).trim().match(/^(\d{1,2})(?:[:.](\d{2}))?$/);
  if (!m) return null;
  const [h, mi] = [Number(m[1]), Number(m[2] || 0)];
  return h > 23 || mi > 59 ? null : h * 60 + mi;
}

// "d3 9:30" → game time.
export function parseMoment(s) {
  const m = String(s || '').trim().match(/^d(\d{1,2})\s+(\S+)$/i);
  if (!m) return null;
  const minute = parseHour(m[2]);
  return minute == null ? null : at(Number(m[1]), minute);
}
