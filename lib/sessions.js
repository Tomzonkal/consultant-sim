// ### For humans
// - One folder per training session: sessions/<id>/.
// - On start the scenario is copied in (scenario.md + agents/<id>/card.md), so editing cards later never changes a running session.
// - Chats are append-only files, channels/<channel>.jsonl (one message per line, stamped with game time `gt`);
//   hidden game state (clock, support, secrets, meetings) is state.json.
// - Meetings have a start, an end and a status: scheduled → live → done. Behind-the-scenes meetings between characters
//   ("backstage") are channels too, hidden from the consultant until trainer mode or the debrief.
// - The project (cash, tasks, milestones, problems, activity points) lives in state.json too; see project.js.
// - sessionView() is what the web page polls; hidden data is included only in trainer mode or after the debrief.

import fs from 'node:fs';
import path from 'node:path';
import { config, HttpError } from './config.js';
import { assertId, scenarioDir, loadScenario, loadScenarioFrom, publicCharacter } from './scenarios.js';
import { busyAt, eventsOn, freeSlots, slotIsFree } from './calendar.js';
import { initProject, mergeCalendars, generateDay, burnPerDay, effortOf, hasEconomy, teamOf, computeOutcome } from './project.js';
import { deadlineOf, dayOf, minuteOf, fmt, fmtLong, hhmm, dateOf, at, DAY_START } from './clock.js';

const SID_RE = /^\d{8}-\d{6}(-\d+)?-[a-z0-9][a-z0-9-]{0,40}$/;
export const MEETING_MINUTES = 60;

export function sessionDir(sid) {
  if (!SID_RE.test(String(sid || ''))) throw new HttpError(400, `Invalid session id: "${sid}".`);
  return path.join(config.sessionsDir, sid);
}

export function agentDir(sid, charId) {
  assertId(charId, 'character id');
  return path.join(sessionDir(sid), 'agents', charId);
}

function channelPath(sid, channelId) {
  assertId(channelId, 'channel id');
  return path.join(sessionDir(sid), 'channels', `${channelId}.jsonl`);
}

export function loadState(sid) {
  const file = path.join(sessionDir(sid), 'state.json');
  if (!fs.existsSync(file)) throw new HttpError(404, `There is no session "${sid}".`);
  return upgrade(JSON.parse(fs.readFileSync(file, 'utf8')));
}

// For humans: sessions started before the game clock existed get one (Monday 9:00) and their meetings run from then.
function upgrade(state) {
  state.log ??= [];
  state.tasks ??= {};
  state.milestones ??= {};
  state.problems ??= [];
  state.team ??= {};
  state.ledger ??= [];
  state.randomEvents ??= [];
  state.generatedDays ??= [];
  state.points ??= 8;
  state.cash ??= 0;
  state.startCash ??= 0;
  state.seed ??= 1;
  if (state.clock != null) return state;
  state.clock = at(1, DAY_START);
  state.days = 10;
  state.first = null;
  for (const ch of state.channels) {
    if (ch.type === 'meeting' && ch.start == null) Object.assign(ch, { start: state.clock, end: state.clock + MEETING_MINUTES, status: 'live' });
  }
  return state;
}

export function saveState(state) {
  const file = path.join(sessionDir(state.id), 'state.json');
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(state, null, 2));
  fs.renameSync(`${file}.tmp`, file);
}

// For humans: the session's frozen scenario, with this session's random entries and backstage meetings in the calendars.
export function loadSessionScenario(sid, state = loadState(sid)) {
  return mergeCalendars(loadScenarioFrom(sessionDir(sid), state.scenarioId), state);
}

export const meetingsOf = (state) => state.channels.filter((c) => c.type === 'meeting');

export function readChannel(sid, channelId) {
  const file = channelPath(sid, channelId);
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    });
}

export function readAllChannels(sid, state) {
  return Object.fromEntries(state.channels.map((ch) => [ch.id, readChannel(sid, ch.id)]));
}

export function appendMessage(sid, channelId, msg) {
  const full = { id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, ts: new Date().toISOString(), ...msg };
  fs.appendFileSync(channelPath(sid, channelId), `${JSON.stringify(full)}\n`);
  return full;
}

function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

// For humans: start a session: freeze a copy of the scenario, set the clock, create channels, write opening messages.
export function createSession({ scenarioId, consultantName }) {
  const scenario = loadScenario(scenarioId);
  if (!scenario.characters.length) throw new HttpError(400, 'The scenario has no characters.');
  let sid = `${stamp()}-${scenarioId}`;
  for (let n = 2; fs.existsSync(path.join(config.sessionsDir, sid)); n++) sid = `${stamp()}-${n}-${scenarioId}`;
  const dir = sessionDir(sid);
  fs.mkdirSync(path.join(dir, 'channels'), { recursive: true });
  fs.cpSync(path.join(scenarioDir(scenarioId), 'scenario.md'), path.join(dir, 'scenario.md'));
  fs.cpSync(path.join(scenarioDir(scenarioId), 'agents'), path.join(dir, 'agents'), { recursive: true });

  const channels = scenario.meetings
    .filter((m) => m.participants.length)
    .map((m) => ({
      id: m.id,
      type: 'meeting',
      title: m.title,
      participants: m.participants,
      start: m.start,
      end: m.start + MEETING_MINUTES,
      status: m.start <= scenario.start ? 'live' : 'scheduled',
    }));
  const team = scenario.characters.filter((c) => c.side === 'team');
  if (team.length) channels.push({ id: 'team', type: 'team', title: 'Team', participants: team.map((c) => c.id) });

  const state = {
    id: sid,
    scenarioId,
    scenarioTitle: scenario.title,
    consultantName: String(consultantName || '').trim().slice(0, 40) || 'Consultant',
    createdAt: new Date().toISOString(),
    status: 'active',
    clock: scenario.start,
    days: scenario.days,
    first: scenario.first,
    channels,
    support: {},
    supportHistory: {},
    revealed: {},
    notes: {},
    teamTurn: 0,
  };
  for (const c of scenario.characters) {
    state.support[c.id] = c.startSupport;
    state.supportHistory[c.id] = [c.startSupport];
    state.revealed[c.id] = [];
  }
  initProject(state, scenario);
  for (const m of channels.filter((c) => c.status === 'live')) state.points = Math.max(0, state.points - (m.participants.length === 1 ? scenario.costTalk : scenario.costMeeting));
  generateDay(state, scenario, dayOf(state.clock));
  saveState(state);
  for (const o of scenario.opening) {
    if (channels.some((ch) => ch.id === o.channel) && scenario.byId[o.author]) {
      appendMessage(sid, o.channel, { author: o.author, text: o.text, gt: state.clock });
    }
  }
  return { id: sid };
}

// For humans: 1:1 chats ("dm-<character>") are created the first time the consultant writes there.
export function ensureChannel(state, scenario, channelId) {
  const existing = state.channels.find((c) => c.id === channelId);
  if (existing) return existing;
  const m = String(channelId).match(/^dm-([a-z0-9-]+)$/);
  const char = m && scenario.byId[m[1]];
  if (!char) throw new HttpError(404, `There is no channel "${channelId}".`);
  const ch = { id: channelId, type: 'dm', title: char.name, participants: [char.id] };
  state.channels.push(ch);
  return ch;
}

export function findSlots(sid, participants) {
  const state = loadState(sid);
  const scenario = loadSessionScenario(sid);
  const people = [...new Set((participants || []).filter((p) => scenario.byId[p]))];
  if (!people.length) throw new HttpError(400, 'Pick at least one person.');
  const slots = freeSlots({
    characters: scenario.characters,
    participants: people,
    meetings: meetingsOf(state),
    from: state.clock + 1,
    deadline: deadlineOf(state.days),
  });
  return slots.map((t) => ({ start: t, label: fmt(t, state.first) }));
}

// For humans: put a one-hour meeting in everyone's calendar, if the slot is really free for all of them and the consultant.
export function scheduleMeeting(sid, { title, participants, start }) {
  const state = loadState(sid);
  if (state.status !== 'active') throw new HttpError(409, 'The session has ended.');
  const scenario = loadSessionScenario(sid);
  const people = [...new Set((participants || []).filter((p) => scenario.byId[p]))];
  if (!people.length) throw new HttpError(400, 'Pick at least one person.');
  const t = Number(start);
  if (!Number.isInteger(t) || t < state.clock || t + MEETING_MINUTES > deadlineOf(state.days)) {
    throw new HttpError(400, 'This slot is in the past or falls after the board meeting.');
  }
  if (!slotIsFree({ characters: scenario.characters, participants: people, meetings: meetingsOf(state), start: t })) {
    throw new HttpError(409, 'Someone is busy at that time. Pick another slot.');
  }
  let n = meetingsOf(state).length + 1;
  while (state.channels.some((c) => c.id === `meeting-${n}`)) n++;
  const defaultTitle = people.length === 1 ? `Talk with ${scenario.byId[people[0]].name}` : `Meeting ${n}`;
  const ch = {
    id: `meeting-${n}`,
    type: 'meeting',
    title: String(title || '').trim().slice(0, 60) || defaultTitle,
    participants: people,
    start: t,
    end: t + MEETING_MINUTES,
    status: 'scheduled',
  };
  state.channels.push(ch);
  saveState(state);
  return ch;
}

export function saveNote(sid, charId, text) {
  const state = loadState(sid);
  assertId(charId, 'character id');
  state.notes[charId] = String(text || '').slice(0, 5000);
  saveState(state);
  return { ok: true };
}

// For humans: the home page list; a session that can't be loaded (e.g. an old Polish-format one) is skipped, not fatal.
export function listSessions() {
  if (!fs.existsSync(config.sessionsDir)) return [];
  return fs
    .readdirSync(config.sessionsDir)
    .filter((sid) => SID_RE.test(sid) && fs.existsSync(path.join(config.sessionsDir, sid, 'state.json')))
    .sort()
    .reverse()
    .flatMap((sid) => {
      try {
        const s = loadState(sid);
        loadSessionScenario(sid, s);
        return [{ id: sid, scenarioTitle: s.scenarioTitle, consultantName: s.consultantName, createdAt: s.createdAt, status: s.status }];
      } catch {
        return [];
      }
    });
}

export function readDebrief(sid) {
  const file = path.join(sessionDir(sid), 'debrief.json');
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
}

// For humans: what the "Project" view shows: money, points, milestones, tasks, open decisions, team, ledger and log.
function projectView(state, scenario, reveal) {
  const burn = burnPerDay(state, scenario);
  const taskTitle = (id) => scenario.tasks.find((t) => t.id === id)?.title ?? id;
  return {
    enabled: hasEconomy(scenario),
    cash: Math.round(state.cash),
    startCash: state.startCash,
    burnPerDay: burn,
    runwayDays: burn ? Math.round((state.cash / burn) * 10) / 10 : null,
    points: state.points,
    pointsDaily: scenario.pointsDaily,
    costMeeting: scenario.costMeeting,
    costTalk: scenario.costTalk,
    outcome: state.status === 'done' || state.outcome ? (state.outcome ?? computeOutcome(state, scenario)) : null,
    milestones: scenario.milestones.map((m) => {
      const st = state.milestones[m.id] || { status: 'open' };
      return {
        ...m,
        acceptorName: scenario.byId[m.acceptor]?.name ?? m.acceptor,
        status: st.status,
        feedback: st.feedback || '',
        ready: m.requires.every((r) => state.tasks[r]?.status === 'done'),
        requiresTitles: m.requires.map(taskTitle),
      };
    }),
    tasks: scenario.tasks.map((t) => {
      const st = state.tasks[t.id];
      const total = effortOf(scenario, t.id) + st.extraH;
      return {
        id: t.id,
        title: t.title,
        desc: t.desc,
        who: t.who,
        deps: t.deps.map(taskTitle),
        canStart: t.deps.every((d) => state.tasks[d]?.status === 'done'),
        status: st.status,
        assignee: st.assignee,
        estimateH: st.estimateH,
        progress: Math.min(1, st.doneH / total),
        remainingH: Math.max(0, Math.round((total - st.doneH) * 2) / 2),
        waitFor: st.waitFor ? { who: st.waitFor.who, name: scenario.byId[st.waitFor.who]?.name ?? st.waitFor.who } : null,
        deliverable: st.deliverable,
        quality: reveal ? st.quality : undefined,
      };
    }),
    problems: state.problems.map((p, index) => {
      const def = scenario.problems.find((x) => x.id === p.id);
      return {
        index,
        id: p.id,
        task: p.task,
        taskTitle: taskTitle(p.task),
        text: def?.text ?? p.id,
        status: p.status,
        choice: p.choice ?? null,
        options: (def?.options ?? []).map((o) => ({ label: o.label, effects: o.effects })),
      };
    }),
    team: teamOf(scenario).map((c) => {
      const active = Object.entries(state.tasks).find(([, t]) => t.assignee === c.id && ['active', 'blocked', 'waiting'].includes(t.status));
      return { id: c.id, name: c.name, role: c.role, color: c.color, rate: c.rate, onProject: !!state.team[c.id]?.onProject, task: active ? taskTitle(active[0]) : null };
    }),
    ledger: state.ledger.slice(-12).map((e) => ({ ...e, label: e.label, amount: Math.round(e.amount), when: fmt(e.t, state.first) })),
    log: state.log.slice(-25).map((e) => ({ ...e, when: fmt(e.t, state.first) })),
  };
}

// For humans: a person's calendar for the whole session; private entries show as "Busy" unless revealed.
function calendarFor(c, state, reveal) {
  const blocks = [];
  for (let day = 1; day <= state.days; day++) {
    for (const b of eventsOn(c, day)) blocks.push({ ...b, title: b.private && !reveal ? 'Busy' : b.title });
  }
  for (const m of meetingsOf(state)) {
    if (!m.participants.includes(c.id)) continue;
    blocks.push({ day: dayOf(m.start), from: minuteOf(m.start), to: minuteOf(m.end), title: `With you: ${m.title}`, withYou: true, private: false });
  }
  return blocks;
}

// For humans: everything the web page needs in one response. Hidden data only in trainer mode or once the session is over.
export function sessionView(sid, { trainer = false, engineStatus = {} } = {}) {
  const state = loadState(sid);
  const scenario = loadSessionScenario(sid, state);
  const reveal = trainer || state.status === 'done';
  const meetings = meetingsOf(state);
  const deadline = deadlineOf(state.days);
  const channels = state.channels.filter((ch) => reveal || ch.type !== 'backstage').map((ch) => ({ ...ch, messages: readChannel(sid, ch.id) }));
  for (const c of scenario.characters) {
    if (!channels.some((ch) => ch.id === `dm-${c.id}`)) {
      channels.push({ id: `dm-${c.id}`, type: 'dm', title: c.name, participants: [c.id], messages: [] });
    }
  }
  const day = dayOf(state.clock);
  return {
    id: sid,
    scenarioId: state.scenarioId,
    scenarioTitle: state.scenarioTitle,
    consultantName: state.consultantName,
    status: state.status,
    debriefError: state.debriefError || null,
    brief: scenario.brief,
    goal: scenario.goal,
    revealed: reveal,
    time: {
      clock: state.clock,
      day,
      days: state.days,
      first: state.first,
      label: fmt(state.clock, state.first),
      long: fmtLong(state.clock, state.first, state.days),
      deadline,
      deadlineLabel: fmt(deadline, state.first),
      daysLeft: Math.max(0, state.days - day + 1),
      dates: Array.from({ length: state.days }, (_, i) => dateOf(i + 1, state.first)),
    },
    characters: scenario.characters.map((c) => {
      const busy = busyAt(c, state.clock, meetings);
      return {
        ...publicCharacter(c),
        calendar: calendarFor(c, state, reveal),
        busy: busy ? { title: busy.private && !reveal ? 'Busy' : busy.title, until: busy.until, untilLabel: hhmm(minuteOf(busy.until)), untilDay: dayOf(busy.until) } : null,
        ...(reveal
          ? {
              body: c.body,
              support: state.support[c.id],
              supportHistory: state.supportHistory[c.id],
              secrets: c.secrets.map((s) => ({ ...s, revealed: state.revealed[c.id].includes(s.id) })),
            }
          : {}),
      };
    }),
    channels: channels.map((ch) => ({
      ...ch,
      ...(ch.start != null ? { startLabel: fmt(ch.start, state.first), endLabel: hhmm(minuteOf(ch.end)) } : {}),
      messages: ch.messages.map((m) => (reveal ? m : { id: m.id, ts: m.ts, gt: m.gt, author: m.author, text: m.text })),
    })),
    notes: state.notes,
    project: projectView(state, scenario, reveal),
    busy: engineStatus.busy || null,
    queued: engineStatus.queued || 0,
    debrief: state.status === 'done' ? readDebrief(sid) : null,
  };
}
