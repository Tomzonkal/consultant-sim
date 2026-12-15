// ### For humans
// - Checks the backend without calling Claude: cards and calendars, the game clock and activity points, meetings,
//   delayed chat replies, the project economy (tasks, problems, acceptance, bankruptcy), backstage meetings, the debrief.
// - Uses the real example scenario and a temporary sessions folder; Claude is replaced by a scripted fake runner;
//   random calendar entries are off (SIM_NO_RANDOM) except in the test that checks them.
// - Run with `npm test`.

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'consultant-sim-'));
process.env.SIM_SESSIONS_DIR = tmp;
process.env.SIM_NO_RANDOM = '1';

let scenarios, sessions, prompts, calendar, clock, project, config, createEngine;
before(async () => {
  scenarios = await import('../lib/scenarios.js');
  sessions = await import('../lib/sessions.js');
  prompts = await import('../lib/prompts.js');
  calendar = await import('../lib/calendar.js');
  clock = await import('../lib/clock.js');
  project = await import('../lib/project.js');
  ({ config } = await import('../lib/config.js'));
  ({ createEngine } = await import('../lib/engine.js'));
});

const T = (day, h, m = 0) => (day - 1) * 1440 + h * 60 + m;

// For humans: a scripted stand-in for Claude that records every call.
function fakeRunner(script = () => ({ reply: 'ok', support_delta: 0, revealed: [], thought: '' })) {
  const calls = [];
  const run = async (args) => {
    calls.push(args);
    return script(args, calls);
  };
  return { run, calls };
}

const newSession = () => sessions.createSession({ scenarioId: 'dashboard-2-weeks', consultantName: 'Tomek' }).id;
const authors = (sid, ch) => sessions.readChannel(sid, ch).map((m) => m.author);
const patchState = (sid, fn) => {
  const s = sessions.loadState(sid);
  fn(s);
  sessions.saveState(s);
};

test('example scenario: cast, time frame, project and no warnings', () => {
  const s = scenarios.loadScenario('dashboard-2-weeks');
  assert.deepEqual(s.warnings, []);
  assert.deepEqual(s.characters.map((c) => c.id), ['anna', 'bartek', 'ewa', 'kuba', 'marek']);
  assert.deepEqual(s.characters.filter((c) => c.side === 'team').map((c) => c.rate), [1800, 1500, 1300]);
  assert.equal(s.start, T(1, 12));
  assert.deepEqual(s.meetings[0].participants, ['anna', 'marek']);
  assert.equal(s.budget, 25000);
  assert.equal(s.pointsDaily, 8);
  assert.deepEqual(s.tasks.map((t) => t.id), ['excel', 'kpi', 'model', 'etl', 'dash']);
  assert.deepEqual(s.tasks.find((t) => t.id === 'dash').deps, ['kpi', 'etl']);
  assert.deepEqual(s.milestones.map((m) => [m.id, m.amount, m.acceptor]), [['kpi-ok', 12000, 'marek'], ['data-ok', 15000, 'marek'], ['dash-ok', 30000, 'anna']]);
  const scope = s.problems.find((p) => p.id === 'scope');
  assert.deepEqual(scope.options[0].effects.trust, [{ id: 'anna', delta: 1 }, { id: 'marek', delta: -1 }]);
  assert.equal(scope.options[2].effects.talk, 'anna');
  assert.equal(s.backstage.length, 2);
  assert.ok(s.byId.anna.randomPool.length > 0);
});

test('clock: labels skip weekends and nights', () => {
  assert.equal(clock.fmt(T(4, 10), 1), 'Thu 4 · 10:00');
  assert.equal(clock.dateOf(6, 1), 8, 'day 6 is the Monday after the weekend');
  assert.equal(clock.fmt(clock.deadlineOf(10), 1), 'Mon 15 · 9:00');
  assert.equal(clock.normalize(T(1, 17)), T(2, 9));
  assert.equal(clock.nextTick(T(1, 16, 45)), T(2, 9));
});

test('calendar lines and effects parse; bad lines become warnings', () => {
  const { events, warnings } = calendar.parseCalendar('- daily 9-9:30 | Daily\n- tue,thu 14-16 | Committee\n- d3-d4 10-12 | Workshop | private\n- tomorrow 9-10 | ???');
  assert.equal(events.length, 3);
  assert.equal(warnings.length, 1);
  const c = { id: 'x', calendar: events };
  assert.equal(calendar.busyAt(c, T(2, 15)).title, 'Committee');
  assert.equal(calendar.busyAt(c, T(3, 11)).private, true);
  assert.equal(calendar.busyAt(c, T(1, 18)).title, 'outside working hours');
  const { effects, warnings: w2 } = scenarios.parseEffects('time +6h, quality -1, cost 2500, trust anna +1, talk marek, magic');
  assert.deepEqual(effects, { hours: 6, quality: -1, cost: 2500, trust: [{ id: 'anna', delta: 1 }], talk: 'marek' });
  assert.equal(w2.length, 1);
});

test('busy time chains blocks and includes meetings with the consultant; free slots respect both', () => {
  const s = scenarios.loadScenario('dashboard-2-weeks');
  const meetings = [{ id: 'm', status: 'scheduled', participants: ['ewa'], start: T(3, 11), end: T(3, 12), title: 'X' }];
  assert.equal(calendar.busyAt(s.byId.ewa, T(3, 10), meetings).until, T(3, 12), 'training then a meeting');
  const slots = calendar.freeSlots({ characters: s.characters, participants: ['anna', 'marek'], meetings: [], from: T(1, 13), deadline: clock.deadlineOf(10) });
  assert.equal(slots[0], T(2, 10), 'Monday afternoon Marek closes the month; Tuesday 9–10 both have standing meetings');
});

test('session start: kick-off live at Monday 12:00, its points spent, project ready', () => {
  const sid = newSession();
  const state = sessions.loadState(sid);
  assert.equal(state.clock, T(1, 12));
  assert.equal(state.channels.find((c) => c.id === 'kickoff').status, 'live');
  assert.equal(state.points, 5, '8 points minus the kick-off');
  assert.equal(state.cash, 25000);
  assert.deepEqual(Object.values(state.tasks).map((t) => t.status), ['todo', 'todo', 'todo', 'todo', 'todo']);
  assert.deepEqual(authors(sid, 'team'), ['bartek', 'kuba']);
  const view = sessions.sessionView(sid);
  assert.equal(view.project.burnPerDay, 4600);
  assert.equal(view.project.runwayDays, 5.4);
  assert.equal(view.characters.find((c) => c.id === 'anna').calendar.find((b) => b.day === 6 && b.private).title, 'Busy');
});

test('memory: client characters never see other people’s 1:1s; the team hears about client meetings', () => {
  const scenario = scenarios.loadScenario('dashboard-2-weeks');
  const channels = [
    { id: 'kickoff', type: 'meeting', title: 'K', participants: ['anna', 'marek'], start: T(1, 12), end: T(1, 13), status: 'live' },
    { id: 'dm-anna', type: 'dm', title: 'Anna', participants: ['anna'] },
    { id: 'team', type: 'team', title: 'Team', participants: ['bartek', 'ewa', 'kuba'] },
    { id: 'backstage-1', type: 'backstage', title: 'Budget', participants: ['anna', 'marek'], start: T(1, 14), end: T(1, 15), status: 'done' },
  ];
  const ids = (char) => prompts.visibleChannels(channels, scenario.byId[char]).map((c) => c.id);
  assert.deepEqual(ids('marek'), ['kickoff', 'backstage-1']);
  assert.deepEqual(ids('bartek'), ['kickoff', 'team']);
  const memory = prompts.memoryFor({
    char: scenario.byId.marek,
    channels,
    messagesByChannel: { kickoff: [{ author: 'consultant', text: 'Hi', gt: T(1, 12) }], 'dm-anna': [{ author: 'anna', text: 'SECRET' }] },
    scenario,
    consultantName: 'Tomek',
    currentId: 'kickoff',
    first: 1,
  });
  assert.match(memory, /\[Mon 1 · 12:00\] Tomek \(consultant\): Hi/);
  assert.doesNotMatch(memory, /SECRET/);
});

test('meeting line: director picks speakers, replies recorded with hidden effects, clock +7 min', async () => {
  const sid = newSession();
  const { run, calls } = fakeRunner(({ kind, cwd }) => {
    if (kind === 'director') return { speakers: ['marek', 'nobody', 'anna'] };
    const who = path.basename(cwd);
    return { reply: `answer ${who}`, support_delta: who === 'marek' ? 5 : -1, revealed: ['version', 'made-up'], thought: `thought ${who}` };
  });
  await createEngine({ run }).postMessage(sid, 'kickoff', 'Marek, which version of the summary is the right one?');
  assert.deepEqual(authors(sid, 'kickoff').slice(-3), ['consultant', 'marek', 'anna']);
  const state = sessions.loadState(sid);
  assert.equal(state.clock, T(1, 12, 7));
  assert.equal(state.support.marek, 1, 'delta is clamped to +2');
  assert.deepEqual(state.revealed.marek, ['version'], 'unknown secret ids are ignored');
  const marekCall = calls.find((c) => c.kind === 'character' && c.cwd.endsWith(path.join('agents', 'marek')));
  assert.match(marekCall.prompt, /Now: Monday 1, 12:00/);
  assert.match(marekCall.prompt, /PROJECT STATUS \(what you know as the client\)/);
  assert.doesNotMatch(marekCall.prompt, /Project budget/, 'the client does not see the consultancy’s budget');
});

test('chat: a free person answers 10 minutes later; a busy one when free, as a late answer', async () => {
  const sid = newSession();
  const { run, calls } = fakeRunner();
  const engine = createEngine({ run });
  await engine.postMessage(sid, 'dm-bartek', 'Hi, what does the plan look like?');
  const bartek = sessions.readChannel(sid, 'dm-bartek');
  assert.deepEqual(bartek.map((m) => m.author), ['consultant', 'bartek']);
  assert.equal(bartek[1].gt, T(1, 12, 10));
  await engine.postMessage(sid, 'dm-anna', 'Anna, do you have a moment after the kick-off?');
  assert.deepEqual(authors(sid, 'dm-anna'), ['consultant'], 'Anna is in the kick-off until 13:00');
  await engine.advanceClock(sid, 'hour');
  const reply = sessions.readChannel(sid, 'dm-anna').at(-1);
  assert.equal(reply.author, 'anna');
  assert.equal(reply.gt, T(1, 13));
  assert.match(calls.at(-1).prompt, /You are replying to messages that were waiting/);
  const state = sessions.loadState(sid);
  assert.equal(state.channels.find((c) => c.id === 'kickoff').ghosted, true);
  assert.equal(state.support.anna, 0, 'skipping a meeting costs trust');
});

test('a meeting ends after 8 consultant lines; then the team comments on it', async () => {
  const sid = newSession();
  const { run } = fakeRunner(({ kind }) => (kind === 'director' ? { speakers: ['anna'] } : { reply: 'ok', support_delta: 0, revealed: [], thought: '' }));
  const engine = createEngine({ run });
  for (let i = 1; i <= 8; i++) await engine.postMessage(sid, 'kickoff', `point ${i}`);
  const state = sessions.loadState(sid);
  assert.equal(state.channels.find((c) => c.id === 'kickoff').status, 'done');
  assert.equal(state.clock, T(1, 13));
  assert.equal(authors(sid, 'team').at(-1), 'bartek');
  assert.throws(() => engine.postMessage(sid, 'kickoff', 'one more thing'), /already over/);
});

test('scheduling: busy slots refused, a free slot becomes a meeting that costs points when it starts', async () => {
  const sid = newSession();
  const engine = createEngine(fakeRunner());
  assert.throws(() => engine.scheduleMeeting(sid, { participants: ['anna'], start: T(2, 9) }), /busy/);
  const [slot] = sessions.findSlots(sid, ['anna', 'marek']);
  assert.equal(slot.label, 'Tue 2 · 10:00');
  const ch = engine.scheduleMeeting(sid, { title: 'KPI', participants: ['anna', 'marek'], start: slot.start });
  await engine.idle(sid);
  assert.throws(() => engine.postMessage(sid, ch.id, 'hi'), /starts Tue 2 · 10:00/);
  await engine.joinMeeting(sid, ch.id);
  const state = sessions.loadState(sid);
  assert.equal(state.clock, T(2, 10));
  assert.equal(state.channels.find((c) => c.id === ch.id).status, 'live');
  assert.equal(state.points, 8 + 5 - 3, 'new day: 8 + 5 carried over, minus the meeting');
});

test('a one-person meeting is face to face: no director, costs the talk price', async () => {
  const sid = newSession();
  const { run, calls } = fakeRunner();
  const engine = createEngine({ run });
  const [slot] = sessions.findSlots(sid, ['kuba']);
  assert.equal(slot.start, T(1, 13), 'right after the kick-off');
  const ch = engine.scheduleMeeting(sid, { participants: ['kuba'], start: slot.start });
  assert.equal(ch.title, 'Talk with Kuba Nowicki');
  await engine.joinMeeting(sid, ch.id);
  assert.equal(sessions.loadState(sid).points, 5 - 2);
  await engine.postMessage(sid, ch.id, 'Which tools have you built dashboards with?');
  assert.deepEqual(authors(sid, ch.id).filter((a) => a !== 'system'), ['consultant', 'kuba']);
  assert.equal(calls.filter((c) => c.kind === 'director').length, 0);
});

test('no points left ends your day at once; leftover points carry over to tomorrow', async () => {
  const sid = newSession();
  const engine = createEngine(fakeRunner());
  await engine.endMeeting(sid, 'kickoff');
  patchState(sid, (s) => (s.points = 0));
  await engine.postMessage(sid, 'dm-bartek', 'That is it for today.');
  let state = sessions.loadState(sid);
  assert.equal(state.clock, T(2, 9));
  assert.equal(state.points, 8);
  assert.ok(state.log.some((e) => /out of activity points/.test(e.text)));
  await engine.advanceClock(sid, 'tomorrow');
  state = sessions.loadState(sid);
  assert.equal(state.points, 16, 'a full unused day carries over');
});

test('team work: an assigned task progresses only in the developer’s free time and costs money', async () => {
  const sid = newSession();
  const engine = createEngine(fakeRunner(({ kind }) => ({ reply: kind === 'character' ? 'Inventory: 5 files, 3 versions of sales.' : 'ok', support_delta: 0, revealed: [], thought: '' })));
  assert.throws(() => engine.assignTask(sid, 'kpi', 'bartek'), /First finish: Excel inventory/);
  await engine.assignTask(sid, 'excel', 'ewa', 'Check all the sales files.');
  patchState(sid, (s) => (s.tasks.excel.armed = []));
  await engine.advanceClock(sid, 'tomorrow');
  let state = sessions.loadState(sid);
  assert.equal(state.tasks.excel.status, 'active', 'Ewa worked Monday 12:10–17:00 only');
  assert.ok(Math.abs(state.cash - (25000 - 4600 * (5 / 8))) < 1, `cash ${state.cash}`);
  await engine.advanceClock(sid, 'tomorrow');
  state = sessions.loadState(sid);
  assert.equal(state.tasks.excel.status, 'done');
  assert.match(state.tasks.excel.deliverable, /Inventory/);
  assert.ok(state.log.some((e) => e.text === 'Done: "Excel inventory".'));
});

test('a problem blocks the task until you decide; "talk to Marek" waits for that talk', async () => {
  const sid = newSession();
  const { run, calls } = fakeRunner();
  const engine = createEngine({ run });
  await engine.endMeeting(sid, 'kickoff');
  await engine.assignTask(sid, 'excel', 'ewa');
  patchState(sid, (s) => (s.tasks.excel.armed = [{ id: 'versions', atH: 1, fired: false }]));
  await engine.advanceClock(sid, 'hour');
  await engine.advanceClock(sid, 'hour');
  let state = sessions.loadState(sid);
  assert.equal(state.tasks.excel.status, 'blocked');
  assert.equal(state.problems[0].status, 'open');
  assert.match(calls.findLast((c) => c.kind === 'character').prompt, /you ran into a problem: There are three versions/);
  await engine.resolveProblem(sid, 0, 0);
  state = sessions.loadState(sid);
  assert.equal(state.tasks.excel.status, 'waiting');
  await engine.advanceClock(sid, 'tomorrow');
  await engine.advanceClock(sid, 'hour');
  await engine.postMessage(sid, 'dm-marek', 'Marek, which version of Sales_final is the right one?');
  await engine.advanceClock(sid, 'hour');
  state = sessions.loadState(sid);
  assert.equal(state.tasks.excel.status, 'active');
  assert.ok(state.log.some((e) => /After the talk with Marek Zieliński/.test(e.text)));
});

test('acceptance: accepted pays and costs points; rejected opens fixes', async () => {
  const sid = newSession();
  let verdict = false;
  const engine = createEngine(
    fakeRunner(({ kind }) =>
      kind === 'acceptance'
        ? { accepted: verdict, reply: verdict ? 'Accepted.' : 'Revenue after adjustments is missing.', thought: '', support_delta: 0 }
        : { reply: 'ok', support_delta: 0, revealed: [], thought: '' },
    ),
  );
  assert.throws(() => engine.requestAcceptance(sid, 'kpi-ok'), /First finish/);
  patchState(sid, (s) => Object.assign(s.tasks.kpi, { status: 'done', assignee: 'bartek', deliverable: 'KPIs: revenue, margin' }));
  await engine.requestAcceptance(sid, 'kpi-ok');
  let state = sessions.loadState(sid);
  assert.equal(state.milestones['kpi-ok'].status, 'rejected');
  assert.equal(state.points, 3);
  assert.equal(authors(sid, 'dm-marek').join(), 'consultant,marek');
  await engine.rework(sid, 'kpi');
  state = sessions.loadState(sid);
  assert.equal(state.tasks.kpi.status, 'active');
  assert.equal(state.tasks.kpi.extraH, 2);
  patchState(sid, (s) => (s.tasks.kpi.status = 'done'));
  verdict = true;
  await engine.requestAcceptance(sid, 'kpi-ok');
  state = sessions.loadState(sid);
  assert.equal(state.milestones['kpi-ok'].status, 'accepted');
  assert.ok(Math.abs(state.cash - (25000 + 12000)) < 300, `cash ${state.cash} (minus a little team time)`);
  assert.throws(() => engine.requestAcceptance(sid, 'kpi-ok'), /already accepted/);
});

test('taking someone off the project stops their cost; they cannot get tasks', () => {
  const sid = newSession();
  const engine = createEngine(fakeRunner());
  engine.setOnProject(sid, 'kuba', false);
  assert.equal(sessions.sessionView(sid).project.burnPerDay, 3300);
  patchState(sid, (s) => ['excel', 'kpi', 'model', 'etl'].forEach((id) => (s.tasks[id].status = 'done')));
  assert.throws(() => engine.assignTask(sid, 'dash', 'kuba'), /not on the project/);
});

test('running out of money ends the session as a loss', async () => {
  const sid = newSession();
  const { run, calls } = fakeRunner(({ kind }) => (kind === 'coach' ? { score: 5, summary: 'Bankrupt.', characters: [], key_moments: [], tips: [] } : { reply: 'ok', support_delta: 0, revealed: [], thought: '' }));
  const engine = createEngine({ run });
  patchState(sid, (s) => (s.cash = 100));
  await engine.advanceClock(sid, 'hour');
  const state = sessions.loadState(sid);
  assert.equal(state.status, 'done');
  assert.equal(state.endedBy, 'bankrupt');
  assert.equal(state.outcome.result, 'bankrupt');
  assert.match(calls.at(-1).prompt, /PROJECT AND MONEY/);
});

test('reaching the board meeting without the dashboard accepted is a loss', async () => {
  const sid = newSession();
  const engine = createEngine(fakeRunner(({ kind }) => (kind === 'coach' ? { score: 10, summary: '', characters: [], key_moments: [], tips: [] } : { reply: 'ok', support_delta: 0, revealed: [], thought: '' })));
  for (const who of ['bartek', 'ewa', 'kuba']) engine.setOnProject(sid, who, false);
  for (let i = 0; i < 12 && sessions.loadState(sid).status === 'active'; i++) await engine.advanceClock(sid, 'tomorrow');
  const state = sessions.loadState(sid);
  assert.equal(state.endedBy, 'deadline');
  assert.equal(state.outcome.result, 'not-accepted');
  assert.equal(sessions.readDebrief(sid).outcome.result, 'not-accepted');
});

test('random days: entries land in free time; backstage meetings get a summary and shift trust', async () => {
  config.noRandom = false;
  try {
    const scenario = scenarios.loadScenario('dashboard-2-weeks');
    const state = { clock: T(2, 9), days: 10, seed: 42, generatedDays: [], randomEvents: [], channels: [], points: 0 };
    project.generateDay(state, scenario, 2);
    assert.ok(state.randomEvents.length > 0);
    const plain = scenarios.loadScenario('dashboard-2-weeks');
    for (const ev of state.randomEvents) {
      for (let m = ev.from; m < ev.to; m += 5) assert.equal(calendar.busyAt(plain.byId[ev.char], T(2, 0) + m), null, `${ev.char}: ${ev.title} overlaps the card calendar`);
    }
  } finally {
    config.noRandom = true;
  }
  const sid = newSession();
  const { run, calls } = fakeRunner(({ kind }) =>
    kind === 'backstage'
      ? { summary: 'Marek tells Anna the consultant knows nothing about the adjustments.', support: [{ id: 'anna', delta: -1 }, { id: 'marek', delta: 0 }] }
      : { reply: 'ok', support_delta: 0, revealed: [], thought: '' },
  );
  patchState(sid, (s) => s.channels.push({ id: 'backstage-1', type: 'backstage', title: 'Budget and the board', participants: ['anna', 'marek'], start: T(1, 14), end: T(1, 15), status: 'scheduled' }));
  assert.ok(sessions.sessionView(sid).characters.find((c) => c.id === 'anna').calendar.some((b) => b.title === 'Budget and the board (Anna, Marek)'));
  const engine = createEngine({ run });
  for (let i = 0; i < 3; i++) await engine.advanceClock(sid, 'hour');
  assert.equal(authors(sid, 'backstage-1').join(), 'narrator');
  assert.equal(sessions.loadState(sid).support.anna, 1 - 1 - 1, 'missed kick-off -1, backstage -1');
  assert.ok(calls.some((c) => c.kind === 'backstage' && /CARD:/.test(c.prompt)));
  assert.equal(sessions.sessionView(sid).channels.some((c) => c.id === 'backstage-1'), false, 'hidden outside trainer mode');
  assert.equal(sessions.sessionView(sid, { trainer: true }).channels.some((c) => c.id === 'backstage-1'), true);
});

test('a failed character call leaves a visible note and is not retried on every tick', async () => {
  const sid = newSession();
  const { run, calls } = fakeRunner(() => {
    throw new Error('limit');
  });
  const engine = createEngine({ run });
  await engine.postMessage(sid, 'dm-bartek', 'Hi');
  await engine.advanceClock(sid, 'hour');
  const msgs = sessions.readChannel(sid, 'dm-bartek');
  assert.match(msgs.at(-1).text, /Bartek Grabowski is not answering \(limit\)/);
  assert.equal(calls.filter((c) => c.kind === 'character' && c.cwd.endsWith('bartek')).length, 1);
});

test('ending the session runs the coach, writes the debrief and reveals hidden data', async () => {
  const sid = newSession();
  const { run, calls } = fakeRunner(({ kind }) =>
    kind === 'coach'
      ? { score: 140, summary: 'Good.', characters: [{ id: 'anna', comment: 'Ok', discovered: ['promise'], missed: [] }], key_moments: [], tips: ['Ask in a 1:1'] }
      : { reply: 'ok', support_delta: 0, revealed: [], thought: '' },
  );
  const engine = createEngine({ run });
  await engine.endSession(sid);
  assert.match(calls.at(-1).prompt, /Real KPIs/);
  const view = sessions.sessionView(sid);
  assert.equal(view.status, 'done');
  assert.equal(view.debrief.score, 100, 'score is clamped');
  assert.equal(view.debrief.outcome.result, 'not-accepted');
  assert.ok(view.characters[0].body, 'cards are revealed after the debrief');
  assert.ok(fs.existsSync(path.join(tmp, sid, 'debrief.md')));
  assert.throws(() => engine.postMessage(sid, 'kickoff', 'more'), /session has ended/);
});

test('ids with path tricks are rejected', () => {
  assert.throws(() => sessions.readChannel('20260101-000000-x', '../state'), /Invalid/);
  assert.throws(() => scenarios.readScenarioFiles('../etc'), /Invalid/);
});
