// ### For humans
// - Parses a role card's "## Calendar" section and answers "is this person busy at time t, and until when?".
// - Line format: "- <days> <from>-<to> | <title> [| private]". Days: mon, tue, wed, thu, fri, a range (mon-fri),
//   a list (tue,thu), "daily", or concrete working days (d3, d3-d5, d2,d7).
// - A person is also busy in any meeting with the consultant they were invited to.
// - freeSlots() finds hours when all invited people and the consultant are free.

import { DAY_START, DAY_END, at, dayOf, minuteOf, weekdayOf, parseHour, normalize } from './clock.js';
import { normalize as plain, listItems } from './text.js';

const WEEKDAY_INDEX = { mon: 0, tue: 1, wed: 2, thu: 3, fri: 4 };
export const ACTIVE = new Set(['scheduled', 'live']);

function parseDays(spec) {
  const s = plain(spec);
  if (s === 'daily') return { weekdays: [0, 1, 2, 3, 4], days: null };
  const weekdays = [];
  const days = [];
  for (const part of s.split(',')) {
    const d = part.match(/^d(\d{1,2})(?:-d?(\d{1,2}))?$/);
    const w = part.match(/^([a-z]+)(?:-([a-z]+))?$/);
    if (d) {
      const [a, b] = [Number(d[1]), Number(d[2] || d[1])];
      for (let i = a; i <= b; i++) days.push(i);
    } else if (w && w[1] in WEEKDAY_INDEX && (!w[2] || w[2] in WEEKDAY_INDEX)) {
      const [a, b] = [WEEKDAY_INDEX[w[1]], WEEKDAY_INDEX[w[2] || w[1]]];
      for (let i = a; i <= b; i++) weekdays.push(i);
    } else {
      return null;
    }
  }
  return { weekdays: weekdays.length ? weekdays : null, days: days.length ? days : null };
}

export function parseCalendar(content) {
  const events = [];
  const warnings = [];
  for (const line of listItems(content)) {
    const [head, title, flag] = line.split('|').map((x) => x.trim());
    const m = head.match(/^(\S+)\s+([\d:.]+)\s*-\s*([\d:.]+)$/);
    const when = m && parseDays(m[1]);
    const from = m && parseHour(m[2]);
    const to = m && parseHour(m[3]);
    if (!when || from == null || to == null || to <= from || !title) {
      warnings.push(`calendar: can't read the line "${line}"`);
      continue;
    }
    events.push({ ...when, from, to, title, private: plain(flag || '').startsWith('private') });
  }
  return { events, warnings };
}

const occursOn = (ev, day) => !!(ev.days?.includes(day) || ev.weekdays?.includes(weekdayOf(day)));

export function eventsOn(char, day) {
  return char.calendar
    .filter((ev) => occursOn(ev, day))
    .map((ev) => ({ day, from: ev.from, to: ev.to, title: ev.title, private: ev.private }))
    .sort((a, b) => a.from - b.from);
}

// For humans: one reason this person can't talk at t (calendar entry, another meeting, after hours), or null.
function blockAt(char, t, meetings, exceptMeeting) {
  const day = dayOf(t);
  const m = minuteOf(t);
  if (m < DAY_START || m >= DAY_END) return { title: 'outside working hours', private: false, until: normalize(t) };
  const ev = char.calendar.find((e) => occursOn(e, day) && e.from <= m && m < e.to);
  if (ev) return { title: ev.title, private: ev.private, until: at(day, ev.to) };
  const mt = meetings.find((x) => x.id !== exceptMeeting && ACTIVE.has(x.status) && x.participants.includes(char.id) && x.start <= t && t < x.end);
  if (mt) return { title: `meeting with the consultant: ${mt.title}`, private: false, until: mt.end, meeting: mt.id };
  return null;
}

// Busy at t? Returns the first reason and when the person is free again (back-to-back blocks are chained).
export function busyAt(char, t, meetings = [], { exceptMeeting } = {}) {
  const first = blockAt(char, t, meetings, exceptMeeting);
  if (!first) return null;
  let until = first.until;
  for (let i = 0; i < 50; i++) {
    const next = blockAt(char, until, meetings, exceptMeeting);
    if (!next || next.until <= until) break;
    until = next.until;
  }
  return { ...first, until };
}

// For humans: can this group (and the consultant) meet for `duration` minutes from `start`?
export function slotIsFree({ characters, participants, meetings, start, duration = 60 }) {
  if (minuteOf(start) < DAY_START || minuteOf(start) + duration > DAY_END) return false;
  const people = characters.filter((c) => participants.includes(c.id));
  for (let s = start; s < start + duration; s += 5) {
    if (meetings.some((x) => ACTIVE.has(x.status) && x.start <= s && s < x.end)) return false;
    if (people.some((c) => blockAt(c, s, meetings))) return false;
  }
  return true;
}

// Next free hours for a meeting, at most `perDay` per day so the list spans several days.
export function freeSlots({ characters, participants, meetings, from, deadline, duration = 60, limit = 8, perDay = 3 }) {
  const out = [];
  const perDayCount = {};
  let t = normalize(Math.ceil(from / 30) * 30);
  while (t < deadline && out.length < limit) {
    const day = dayOf(t);
    if ((perDayCount[day] || 0) < perDay && slotIsFree({ characters, participants, meetings, start: t, duration })) {
      out.push(t);
      perDayCount[day] = (perDayCount[day] || 0) + 1;
      t += duration;
    } else {
      t = normalize(t + 30);
    }
  }
  return out;
}
