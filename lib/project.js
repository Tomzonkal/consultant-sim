// ### For humans
// - The project economy: cash, daily team cost, tasks with a hidden real effort, random problems, milestones paid on acceptance.
// - The consultant's daily activity points (meetings spend them; unused points carry over, up to one day's worth).
// - Each day's random calendar entries and behind-the-scenes meetings between characters (seeded, so a session is repeatable).
// - Pure functions over the session state and scenario; engine.js calls them as the clock moves and adds the Claude calls.

import { busyAt } from './calendar.js';
import { DAY_START, DAY_END, at, dayOf, minuteOf, normalize } from './clock.js';
import { clamp } from './text.js';
import { config } from './config.js';

// For humans: small seeded random generator (mulberry32) and a string hash to derive per-day / per-task seeds.
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export const hash = (s) => [...String(s)].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) | 0, 7) >>> 0;

const DEFAULT_POOL = {
  client: ['Urgent call from a customer', 'Internal meeting', 'Weekly review'],
  team: ['Helping another project', 'Company all-hands', 'Code review'],
};

const consultantMeetings = (state) => state.channels.filter((c) => c.type === 'meeting');
export const teamOf = (scenario) => scenario.characters.filter((c) => c.side === 'team');
export const hasEconomy = (scenario) => scenario.tasks.length > 0 && scenario.milestones.length > 0;
export const effortOf = (scenario, taskId) => scenario.tasks.find((t) => t.id === taskId)?.effortH ?? 8;

export function bumpSupport(state, charId, delta) {
  if (!(charId in state.support) || !delta) return;
  state.support[charId] = clamp(state.support[charId] + delta, -5, 5);
  state.supportHistory[charId].push(state.support[charId]);
}

export function log(state, text, kind = 'info') {
  state.log.push({ t: state.clock, text, kind });
  if (state.log.length > 200) state.log.splice(0, state.log.length - 200);
}

export function initProject(state, scenario) {
  state.seed = scenario.seed ?? Math.floor(Math.random() * 2 ** 31);
  state.points = scenario.pointsDaily;
  state.cash = scenario.budget;
  state.startCash = scenario.budget;
  state.ledger = scenario.budget ? [{ t: state.clock, amount: scenario.budget, label: 'Starting budget' }] : [];
  state.team = Object.fromEntries(teamOf(scenario).map((c) => [c.id, { onProject: true }]));
  state.tasks = Object.fromEntries(
    scenario.tasks.map((t) => [t.id, { status: 'todo', assignee: null, doneH: 0, extraH: 0, quality: 0, estimateH: null, brief: '', deliverable: '', waitFor: null, armed: [], armedOnce: false }]),
  );
  state.milestones = Object.fromEntries(scenario.milestones.map((m) => [m.id, { status: 'open', feedback: '' }]));
  state.problems = [];
  state.randomEvents = [];
  state.generatedDays = [];
  state.log = [];
  state.outcome = null;
}

// For humans: put this session's random entries and behind-the-scenes meetings into the characters' calendars.
export function mergeCalendars(scenario, state) {
  for (const ev of state.randomEvents || []) {
    scenario.byId[ev.char]?.calendar.push({ days: [ev.day], weekdays: null, from: ev.from, to: ev.to, title: ev.title, private: false, random: true });
  }
  for (const b of state.channels.filter((c) => c.type === 'backstage')) {
    const names = b.participants.map((id) => scenario.byId[id]?.name.split(' ')[0]).join(', ');
    for (const id of b.participants) {
      scenario.byId[id]?.calendar.push({ days: [dayOf(b.start)], weekdays: null, from: minuteOf(b.start), to: minuteOf(b.end), title: `${b.title} (${names})`, private: false, backstage: b.id });
    }
  }
  return scenario;
}

function freeFor(char, start, minutes, meetings) {
  for (let s = start; s < start + minutes; s += 5) if (busyAt(char, s, meetings)) return false;
  return true;
}

// For humans: a new working day: refill points (with carry-over) and roll that day's random calendar entries and backstage meetings.
export function startDay(state, scenario, day) {
  const carry = clamp(state.points, 0, scenario.pointsDaily);
  state.points = scenario.pointsDaily + carry;
  generateDay(state, scenario, day);
  log(state, `New day. You have ${state.points} activity points${carry ? ` (${carry} carried over from yesterday)` : ''}.`, 'day');
}

export function generateDay(state, scenario, day) {
  if (state.generatedDays.includes(day) || day > state.days) return;
  state.generatedDays.push(day);
  if (config.noRandom) return;
  const r = rng(state.seed + day * 7919);
  const meetings = consultantMeetings(state);
  const notBefore = (s) => s >= state.clock;

  for (const b of scenario.backstage) {
    if (r() >= b.chance) continue;
    const people = b.participants.map((id) => scenario.byId[id]).filter(Boolean);
    if (people.length < 2) continue;
    const options = [];
    for (let m = DAY_START; m + 60 <= DAY_END; m += 30) {
      const s = at(day, m);
      if (notBefore(s) && people.every((c) => freeFor(c, s, 60, meetings))) options.push(s);
    }
    if (!options.length) continue;
    const start = options[Math.floor(r() * options.length)];
    const n = state.channels.filter((c) => c.type === 'backstage').length + 1;
    const ch = { id: `backstage-${n}`, type: 'backstage', title: b.title, participants: people.map((c) => c.id), start, end: start + 60, status: 'scheduled' };
    state.channels.push(ch);
    const names = people.map((c) => c.name.split(' ')[0]).join(', ');
    for (const c of people) c.calendar.push({ days: [day], weekdays: null, from: minuteOf(start), to: minuteOf(start) + 60, title: `${b.title} (${names})`, private: false, backstage: ch.id });
  }

  for (const c of scenario.characters) {
    const pool = c.randomPool.length ? c.randomPool : DEFAULT_POOL[c.side];
    const count = r() < 0.35 ? 0 : r() < 0.75 ? 1 : 2;
    for (let k = 0; k < count; k++) {
      const len = r() < 0.5 ? 30 : 60;
      const title = pool[Math.floor(r() * pool.length)];
      for (let tries = 0; tries < 12; tries++) {
        const m = DAY_START + 30 * Math.floor(r() * ((DAY_END - DAY_START - len) / 30 + 1));
        const s = at(day, m);
        if (notBefore(s) && freeFor(c, s, len, meetings)) {
          state.randomEvents.push({ char: c.id, day, from: m, to: m + len, title });
          c.calendar.push({ days: [day], weekdays: null, from: m, to: m + len, title, private: false, random: true });
          break;
        }
      }
    }
  }
}

export const burnPerDay = (state, scenario) => teamOf(scenario).reduce((sum, c) => sum + (state.team[c.id]?.onProject ? c.rate : 0), 0);

// For humans: the team works and costs money from `from` to `to` (working hours only, in 15-minute steps).
// A task moves only while its developer is on the project and free; it may hit an armed problem or finish.
export function simulateWork(state, scenario, from, to) {
  const meetings = consultantMeetings(state);
  const team = teamOf(scenario);
  const costByDay = {};
  const completed = [];
  const opened = [];
  let t = from;
  while (t < to) {
    const m = minuteOf(t);
    if (m < DAY_START || m >= DAY_END) {
      t = normalize(t);
      continue;
    }
    const step = Math.min(15, to - t, at(dayOf(t), DAY_END) - t);
    const day = dayOf(t);
    for (const c of team) if (state.team[c.id]?.onProject) costByDay[day] = (costByDay[day] || 0) + (c.rate / 480) * step;
    for (const [id, task] of Object.entries(state.tasks)) {
      if (task.status !== 'active') continue;
      const dev = scenario.byId[task.assignee];
      if (!dev || !state.team[dev.id]?.onProject || busyAt(dev, t, meetings)) continue;
      task.doneH += step / 60;
      const hit = task.armed.find((a) => !a.fired && task.doneH >= a.atH);
      if (hit) {
        hit.fired = true;
        task.status = 'blocked';
        state.problems.push({ id: hit.id, task: id, status: 'open', openedAt: t + step });
        opened.push(state.problems.length - 1);
      } else if (task.doneH >= effortOf(scenario, id) + task.extraH) {
        task.status = 'done';
        task.doneAt = t + step;
        completed.push(id);
      }
    }
    t += step;
  }
  for (const [day, cost] of Object.entries(costByDay)) charge(state, cost, `Team: day ${day}`, Number(day));
  return { completed, opened };
}

function charge(state, amount, label, day) {
  state.cash = Math.round((state.cash - amount) * 100) / 100;
  const last = state.ledger.at(-1);
  if (last && last.label === label) last.amount = Math.round((last.amount - amount) * 100) / 100;
  else state.ledger.push({ t: day ? at(day, DAY_END) : state.clock, amount: -Math.round(amount * 100) / 100, label });
}

export function pay(state, amount, label) {
  state.cash = Math.round((state.cash + amount) * 100) / 100;
  state.ledger.push({ t: state.clock, amount, label });
}

// For humans: a task gets its random problems when it starts (once): each scenario problem for it rolls its chance.
export function armProblems(state, scenario, taskId) {
  const task = state.tasks[taskId];
  if (task.armedOnce) return;
  task.armedOnce = true;
  const r = rng(state.seed + hash(`problem:${taskId}`));
  const effort = effortOf(scenario, taskId);
  for (const p of scenario.problems.filter((x) => x.task === taskId)) {
    if (r() < p.chance) task.armed.push({ id: p.id, atH: effort * (0.2 + r() * 0.5), fired: false });
  }
}

// The team's estimate: the real effort ±20%, rounded to half days.
export function estimateFor(state, scenario, taskId) {
  const r = rng(state.seed + hash(`estimate:${taskId}`));
  return Math.max(4, Math.round((effortOf(scenario, taskId) * (0.8 + r() * 0.45)) / 4) * 4);
}

export function applyEffects(state, effects, taskId, label) {
  const task = state.tasks[taskId];
  if (effects.hours) task.extraH += effects.hours;
  if (effects.quality) task.quality += effects.quality;
  if (effects.cost) charge(state, effects.cost, label);
  for (const tr of effects.trust) bumpSupport(state, tr.id, tr.delta);
  if (effects.talk) {
    task.status = 'waiting';
    task.waitFor = { who: effects.talk, since: state.clock };
  } else {
    task.status = 'active';
  }
}

export const OUTCOME_TEXT = {
  success: 'Success: the dashboard was accepted and the project made a profit.',
  'no-profit': 'The dashboard was accepted, but the project made no profit.',
  'not-accepted': 'Lost: the client did not accept the dashboard and will not pay.',
  bankrupt: 'Lost: the money ran out.',
};

export function computeOutcome(state, scenario) {
  if (!hasEconomy(scenario)) return null;
  const final = scenario.milestones.at(-1);
  const profit = Math.round(state.cash - state.startCash);
  let result;
  if (state.cash < 0) result = 'bankrupt';
  else if (state.milestones[final.id]?.status !== 'accepted') result = 'not-accepted';
  else result = profit > 0 ? 'success' : 'no-profit';
  return { result, profit, cash: Math.round(state.cash), text: OUTCOME_TEXT[result] };
}
