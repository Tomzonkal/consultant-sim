// ### For humans
// - The game master. It owns the session clock and everything that happens as time passes.
// - Meetings (live; one person = a face-to-face talk) cost activity points; the director picks who speaks, each character
//   answers (one Claude call in its own folder). An hour, at most 8 consultant lines; missing one costs trust.
// - Chats (1:1 and the team channel) cost 10 minutes per message; a busy person answers at their next free time.
// - Moving the clock: the team works and costs money, tasks finish or hit problems, meetings start and end, characters meet
//   behind the scenes, waiting replies arrive. No points left = the consultant's day ends. The board meeting ends the session.
// - Project actions: estimate, assign (with a brief), take people on/off the project, decide on problems, ask for acceptance
//   (the acceptor judges the results against hidden expectations and pays), order fixes after a rejection.
// - Work for one session runs one step at a time (a queue), so chat files and state.json never get two writers.

import fs from 'node:fs';
import path from 'node:path';
import { config, HttpError } from './config.js';
import { runClaude } from './claude.js';
import { clamp } from './text.js';
import { busyAt } from './calendar.js';
import { addWork, nextTick, normalize, deadlineOf, dayOf, at, DAY_START, fmt, hhmm, minuteOf } from './clock.js';
import {
  simulateWork,
  startDay,
  applyEffects,
  armProblems,
  estimateFor,
  pay,
  log,
  bumpSupport,
  computeOutcome,
  hasEconomy,
  teamOf,
  effortOf,
} from './project.js';
import {
  loadState,
  saveState,
  loadSessionScenario,
  readChannel,
  readAllChannels,
  appendMessage,
  ensureChannel,
  meetingsOf,
  sessionDir,
  agentDir,
  scheduleMeeting as scheduleInCalendar,
} from './sessions.js';
import {
  CHARACTER_SCHEMA,
  DIRECTOR_SCHEMA,
  COACH_SCHEMA,
  BACKSTAGE_SCHEMA,
  ACCEPTANCE_SCHEMA,
  DIRECTOR_SYSTEM,
  COACH_SYSTEM,
  BACKSTAGE_SYSTEM,
  characterSystem,
  characterPrompt,
  directorPrompt,
  coachPrompt,
  backstagePrompt,
  acceptancePrompt,
  deliverableInstructions,
  problemInstructions,
  estimateInstructions,
  memoryFor,
} from './prompts.js';

export const CHAT_MINUTES = 10;
export const MEETING_LINE_MINUTES = 7;
export const MEETING_MAX_LINES = 8;

export function createEngine({ run = runClaude } = {}) {
  const queues = new Map(); // sid -> tail of that session's job chain
  const waiting = new Map(); // sid -> unfinished jobs
  const busy = new Map(); // sid -> { channel, who }

  function enqueue(sid, job) {
    waiting.set(sid, (waiting.get(sid) || 0) + 1);
    const tail = (queues.get(sid) || Promise.resolve())
      .then(job)
      .catch((e) => console.error(`[${sid}]`, e))
      .finally(() => waiting.set(sid, waiting.get(sid) - 1));
    queues.set(sid, tail);
    return tail;
  }

  function activeState(sid) {
    const state = loadState(sid);
    if (state.status !== 'active') throw new HttpError(409, 'The session has ended.');
    return state;
  }

  function meeting(state, channelId) {
    const ch = state.channels.find((c) => c.id === channelId);
    if (!ch || ch.type !== 'meeting') throw new HttpError(404, `There is no meeting "${channelId}".`);
    return ch;
  }

  const taskDef = (scenario, id) => {
    const t = scenario.tasks.find((x) => x.id === id);
    if (!t) throw new HttpError(404, `There is no task "${id}".`);
    return t;
  };

  // ------------------------------------------------------------ conversation actions

  function postMessage(sid, channelId, text) {
    const state = activeState(sid);
    const body = String(text || '').trim();
    if (!body) throw new HttpError(400, 'Empty message.');
    if (body.length > 4000) throw new HttpError(400, 'The message is too long (max 4000 characters).');
    const scenario = loadSessionScenario(sid, state);
    const ch = ensureChannel(state, scenario, channelId);
    if (ch.type === 'meeting' && ch.status === 'scheduled') {
      throw new HttpError(409, `The meeting "${ch.title}" starts ${fmt(ch.start, state.first)}. Join it or advance time.`);
    }
    if (ch.type === 'meeting' && ch.status !== 'live') throw new HttpError(409, 'This meeting is already over.');
    if (ch.type === 'backstage') throw new HttpError(403, 'You were not part of this meeting.');
    saveState(state);
    appendMessage(sid, channelId, { author: 'consultant', text: body, gt: state.clock });
    return enqueue(sid, () => afterConsultantMessage(sid, channelId));
  }

  function continueTalk(sid, channelId) {
    const ch = meeting(activeState(sid), channelId);
    if (ch.status !== 'live') throw new HttpError(409, 'The conversation only continues in a meeting that is in progress.');
    if (ch.participants.length < 2) throw new HttpError(400, 'There is only one person in this meeting.');
    return enqueue(sid, async () => {
      await meetingRound(sid, channelId, 'continue');
      const now = loadState(sid);
      const live = now.channels.find((c) => c.id === channelId);
      if (live.status === 'live') await advance(sid, Math.min(now.clock + MEETING_LINE_MINUTES, live.end - 1));
    });
  }

  function scheduleMeeting(sid, body) {
    activeState(sid);
    const ch = scheduleInCalendar(sid, body);
    enqueue(sid, () => advance(sid, loadState(sid).clock));
    return ch;
  }

  function joinMeeting(sid, channelId) {
    const ch = meeting(activeState(sid), channelId);
    if (ch.status !== 'scheduled') return Promise.resolve();
    return enqueue(sid, () => advance(sid, ch.start));
  }

  function endMeeting(sid, channelId) {
    const ch = meeting(activeState(sid), channelId);
    if (ch.status !== 'live') return Promise.resolve();
    return enqueue(sid, () => advance(sid, ch.end));
  }

  function advanceClock(sid, mode) {
    const state = activeState(sid);
    let target;
    if (mode === 'hour') target = addWork(state.clock, 60);
    else if (mode === 'tomorrow') target = at(dayOf(state.clock) + 1, DAY_START);
    else if (mode === 'next-meeting') {
      const next = meetingsOf(state)
        .filter((m) => m.status === 'scheduled')
        .sort((a, b) => a.start - b.start)[0];
      if (!next) throw new HttpError(400, 'You have no scheduled meetings.');
      target = next.start;
    } else throw new HttpError(400, 'Unknown way to advance time.');
    return enqueue(sid, () => advance(sid, target));
  }

  function endSession(sid) {
    const state = activeState(sid);
    return enqueue(sid, () => finish(sid, state.clock >= deadlineOf(state.days) ? 'deadline' : 'consultant'));
  }

  // ------------------------------------------------------------ project actions

  function requestEstimate(sid, taskId) {
    const state = activeState(sid);
    const scenario = loadSessionScenario(sid, state);
    const def = taskDef(scenario, taskId);
    const who = def.who || teamOf(scenario)[0]?.id;
    if (!who) throw new HttpError(400, 'The scenario has no team.');
    return enqueue(sid, async () => {
      const st = loadState(sid);
      const hours = estimateFor(st, scenario, taskId);
      st.tasks[taskId].estimateH = hours;
      saveState(st);
      await speak(sid, 'team', who, 'project', estimateInstructions(def, hours));
    });
  }

  function assignTask(sid, taskId, who, brief) {
    const state = activeState(sid);
    const scenario = loadSessionScenario(sid, state);
    const def = taskDef(scenario, taskId);
    const task = state.tasks[taskId];
    if (task.status !== 'todo') throw new HttpError(409, 'This task is already assigned.');
    const missing = def.deps.filter((d) => state.tasks[d]?.status !== 'done');
    if (missing.length) throw new HttpError(409, `First finish: ${missing.map((d) => taskDef(scenario, d).title).join(', ')}.`);
    const dev = scenario.byId[who];
    if (!dev || dev.side !== 'team') throw new HttpError(400, 'You can only assign tasks to people on your team.');
    if (!state.team[who]?.onProject) throw new HttpError(409, `${dev.name} is not on the project right now.`);
    Object.assign(task, { status: 'active', assignee: who, brief: String(brief || '').trim().slice(0, 3000), startedAt: state.clock });
    armProblems(state, scenario, taskId);
    log(state, `Assigned "${def.title}" to ${dev.name}.`);
    saveState(state);
    if (!state.channels.some((c) => c.id === 'team')) return Promise.resolve();
    appendMessage(sid, 'team', { author: 'consultant', text: `Assigning "${def.title}" to ${dev.name.split(' ')[0]}.${task.brief ? `\nBrief: ${task.brief}` : ''}`, gt: state.clock });
    return enqueue(sid, () => afterConsultantMessage(sid, 'team'));
  }

  function setOnProject(sid, who, on) {
    const state = activeState(sid);
    const scenario = loadSessionScenario(sid, state);
    const dev = scenario.byId[who];
    if (!dev || dev.side !== 'team') throw new HttpError(400, 'This person is not on your team.');
    state.team[who] = { onProject: !!on };
    log(state, on ? `${dev.name} is back on the project (${dev.rate} PLN/day).` : `${dev.name} leaves the project and stops costing money.`);
    saveState(state);
    return { ok: true };
  }

  function resolveProblem(sid, index, optionIndex) {
    const state = activeState(sid);
    const scenario = loadSessionScenario(sid, state);
    const p = state.problems[Number(index)];
    if (!p || p.status !== 'open') throw new HttpError(409, 'This decision has already been made.');
    const def = scenario.problems.find((x) => x.id === p.id);
    const opt = def?.options[Number(optionIndex)];
    if (!opt) throw new HttpError(400, 'There is no such option.');
    Object.assign(p, { status: 'resolved', choice: opt.label, quality: opt.effects.quality, resolvedAt: state.clock });
    applyEffects(state, opt.effects, p.task, `Decision: ${opt.label}`);
    log(state, `Decision: ${opt.label}.`);
    saveState(state);
    if (state.channels.some((c) => c.id === 'team')) appendMessage(sid, 'team', { author: 'consultant', text: `Decision on "${def.text}": ${opt.label}.`, gt: state.clock });
    return enqueue(sid, async () => {
      if (loadState(sid).cash < 0 && hasEconomy(scenario)) return finish(sid, 'bankrupt');
      return afterConsultantMessage(sid, 'team');
    });
  }

  function requestAcceptance(sid, milestoneId) {
    const state = activeState(sid);
    const scenario = loadSessionScenario(sid, state);
    const m = scenario.milestones.find((x) => x.id === milestoneId);
    if (!m) throw new HttpError(404, `There is no milestone "${milestoneId}".`);
    const st = state.milestones[m.id];
    if (st.status === 'accepted') throw new HttpError(409, 'This milestone is already accepted.');
    if (st.status === 'review') throw new HttpError(409, 'Acceptance is already in progress.');
    const missing = m.requires.filter((r) => state.tasks[r]?.status !== 'done');
    if (missing.length) throw new HttpError(409, `First finish: ${missing.map((r) => taskDef(scenario, r).title).join(', ')}.`);
    if (state.points < scenario.costTalk) throw new HttpError(409, `Not enough activity points (acceptance costs ${scenario.costTalk} pts). End the day and come back tomorrow.`);
    state.points -= scenario.costTalk;
    st.status = 'review';
    log(state, `Asked for acceptance of "${m.title}" (${scenario.costTalk} pts).`);
    saveState(state);
    return enqueue(sid, () => acceptance(sid, m.id));
  }

  function rework(sid, taskId) {
    const state = activeState(sid);
    const scenario = loadSessionScenario(sid, state);
    const def = taskDef(scenario, taskId);
    const task = state.tasks[taskId];
    const rejected = scenario.milestones.filter((m) => m.requires.includes(taskId) && state.milestones[m.id].status === 'rejected');
    if (task.status !== 'done' || !rejected.length) throw new HttpError(409, 'You can order rework only after a rejected acceptance.');
    const feedback = rejected.map((m) => state.milestones[m.id].feedback).join(' ');
    task.extraH += Math.max(2, Math.round(effortOf(scenario, taskId) * 0.25));
    task.quality = Math.min(1, task.quality + 2);
    task.status = 'active';
    task.reworkNote = feedback;
    for (const m of rejected) state.milestones[m.id].status = 'open';
    log(state, `Rework on "${def.title}".`);
    saveState(state);
    if (!state.channels.some((c) => c.id === 'team')) return Promise.resolve();
    appendMessage(sid, 'team', { author: 'consultant', text: `Rework on "${def.title}". Client feedback: ${feedback}`, gt: state.clock });
    return enqueue(sid, () => afterConsultantMessage(sid, 'team'));
  }

  // ------------------------------------------------------------ time

  async function afterConsultantMessage(sid, channelId) {
    const state = loadState(sid);
    if (state.status !== 'active') return;
    const ch = state.channels.find((c) => c.id === channelId);
    if (!ch) return;
    if (ch.type !== 'meeting') return advance(sid, addWork(state.clock, CHAT_MINUTES));
    if (ch.status !== 'live') return;
    await meetingRound(sid, channelId, 'consultant');
    const lines = readChannel(sid, channelId).filter((m) => m.author === 'consultant').length;
    if (lines >= MEETING_MAX_LINES) return advance(sid, ch.end);
    return advance(sid, Math.min(loadState(sid).clock + MEETING_LINE_MINUTES, ch.end - 1));
  }

  const outOfPoints = (state) =>
    state.points <= 0 && !meetingsOf(state).some((m) => m.status === 'live') && minuteOf(state.clock) !== DAY_START;

  // For humans: move the clock to `target` in half-hour steps. After each step: meetings start/end, waiting tasks resume,
  // free people answer chats. With no activity points left the consultant's day ends at once (the team works until 17:00).
  async function advance(sid, target) {
    await applyTransitions(sid);
    for (let step = 0; step < 2000; step++) {
      const state = loadState(sid);
      if (state.status !== 'active') return;
      if (state.clock >= deadlineOf(state.days)) return finish(sid, 'deadline');
      if (outOfPoints(state)) {
        log(state, 'You are out of activity points. Your day ends; the team works until 17:00.', 'day');
        saveState(state);
        await moveClock(sid, at(dayOf(state.clock) + 1, DAY_START));
      } else if (state.clock >= target) {
        return;
      } else {
        await moveClock(sid, normalize(Math.min(target, nextTick(state.clock))));
      }
      await applyTransitions(sid);
      await checkWaiting(sid);
      await deliverPending(sid);
    }
  }

  // For humans: the team works (and costs) up to `to`; new days refill points and roll random calendar entries.
  async function moveClock(sid, to) {
    const state = loadState(sid);
    if (state.status !== 'active') return;
    const scenario = loadSessionScenario(sid, state);
    const fromDay = dayOf(state.clock);
    const { completed, opened } = simulateWork(state, scenario, state.clock, to);
    state.clock = to;
    for (let d = fromDay + 1; d <= Math.min(dayOf(to), state.days); d++) startDay(state, scenario, d);
    for (const id of completed) log(state, `Done: "${taskDef(scenario, id).title}".`, 'good');
    for (const i of opened) {
      const p = state.problems[i];
      log(state, `Problem in "${taskDef(scenario, p.task).title}". The team is waiting for your decision.`, 'bad');
    }
    saveState(state);
    if (state.cash < 0 && hasEconomy(scenario)) return finish(sid, 'bankrupt');
    for (const i of opened) await announceProblem(sid, i);
    for (const id of completed) await announceDone(sid, id);
  }

  async function applyTransitions(sid) {
    const state = loadState(sid);
    if (state.status !== 'active') return;
    const scenario = loadSessionScenario(sid, state);
    const started = [];
    const ended = [];
    const backstageDone = [];
    for (const m of meetingsOf(state)) {
      if (m.status === 'scheduled' && m.start <= state.clock) {
        m.status = 'live';
        started.push(m);
        if (m.end > state.clock) state.points = Math.max(0, state.points - (m.participants.length === 1 ? scenario.costTalk : scenario.costMeeting));
      }
      if (m.status === 'live' && m.end <= state.clock) {
        m.status = 'done';
        m.ghosted = !readChannel(sid, m.id).some((x) => x.author === 'consultant');
        if (m.ghosted) for (const id of m.participants) bumpSupport(state, id, -1);
        ended.push(m);
      }
    }
    for (const b of state.channels.filter((c) => c.type === 'backstage')) {
      if (b.status === 'scheduled' && b.end <= state.clock) {
        b.status = 'done';
        backstageDone.push(b);
      }
    }
    if (!started.length && !ended.length && !backstageDone.length) return;
    saveState(state);
    for (const m of started.filter((x) => !ended.includes(x))) {
      const cost = m.participants.length === 1 ? scenario.costTalk : scenario.costMeeting;
      appendMessage(sid, m.id, { author: 'system', text: `The meeting has started (${fmt(m.start, state.first)}–${hhmm(minuteOf(m.end))}). Everyone is here. Cost: ${cost} pts.`, gt: m.start });
    }
    for (const m of ended) {
      const text = m.ghosted
        ? 'You did not show up. The participants waited in vain and lost some trust in you.'
        : 'The meeting has ended.';
      appendMessage(sid, m.id, { author: 'system', text, gt: m.end });
    }
    for (const m of ended) {
      const clientFacing = m.participants.some((id) => scenario.byId[id]?.side === 'client');
      if (!m.ghosted && clientFacing) await teamReaction(sid, m);
    }
    for (const b of backstageDone) await backstageMeeting(sid, b);
  }

  // For humans: tasks waiting for a talk resume once the consultant wrote to that person and got an answer.
  async function checkWaiting(sid) {
    const state = loadState(sid);
    if (state.status !== 'active') return;
    const scenario = loadSessionScenario(sid, state);
    let changed = false;
    for (const [id, task] of Object.entries(state.tasks)) {
      if (task.status !== 'waiting' || !task.waitFor) continue;
      const { who, since } = task.waitFor;
      const talked = state.channels
        .filter((c) => (c.type === 'dm' || c.type === 'meeting') && c.participants.includes(who))
        .some((c) => {
          const msgs = readChannel(sid, c.id);
          const i = msgs.findIndex((m) => m.author === 'consultant' && (m.gt ?? 0) >= since);
          return i >= 0 && msgs.slice(i + 1).some((m) => m.author === who);
        });
      if (talked) {
        task.status = 'active';
        task.waitFor = null;
        log(state, `After the talk with ${scenario.byId[who]?.name ?? who}, "${taskDef(scenario, id).title}" is back in progress.`, 'good');
        changed = true;
      }
    }
    if (changed) saveState(state);
  }

  // For humans: answer chats where the consultant's message is still waiting, by whoever is free right now.
  async function deliverPending(sid) {
    const state = loadState(sid);
    if (state.status !== 'active') return;
    const scenario = loadSessionScenario(sid, state);
    const meetings = meetingsOf(state);
    for (const ch of state.channels.filter((c) => c.type === 'dm' || c.type === 'team')) {
      const msgs = readChannel(sid, ch.id);
      if (msgs.at(-1)?.author !== 'consultant') continue;
      const free = ch.participants.filter((id) => scenario.byId[id] && !busyAt(scenario.byId[id], state.clock, meetings));
      if (!free.length) continue;
      const lastAnswer = msgs.findLastIndex((m) => m.author !== 'consultant');
      const waitingSince = msgs[lastAnswer + 1]?.gt ?? state.clock;
      const mode = state.clock - waitingSince > 30 ? 'late' : 'reply';
      const speakers = free.length === 1 ? free : await chooseSpeakers(sid, ch, scenario, state, 'consultant', free);
      for (const id of speakers) await speak(sid, ch.id, id, mode);
    }
  }

  async function finish(sid, endedBy) {
    const state = loadState(sid);
    if (state.status !== 'active') return;
    const scenario = loadSessionScenario(sid, state);
    state.status = 'debriefing';
    state.endedBy = endedBy;
    state.outcome = computeOutcome(state, scenario);
    delete state.debriefError;
    const why = { bankrupt: 'The money ran out. The project is stopped.', deadline: 'The board meets. Time is up.', consultant: 'You end the session.' };
    log(state, why[endedBy] || why.consultant, endedBy === 'consultant' ? 'info' : 'bad');
    saveState(state);
    await debrief(sid);
  }

  // ------------------------------------------------------------ talking

  async function meetingRound(sid, channelId, trigger) {
    const state = loadState(sid);
    if (state.status !== 'active') return;
    const scenario = loadSessionScenario(sid, state);
    const ch = state.channels.find((c) => c.id === channelId);
    if (!ch || ch.status !== 'live') return;
    const lines = readChannel(sid, channelId).filter((m) => m.author === 'consultant').length;
    const closing = lines >= MEETING_MAX_LINES - 1 || state.clock + 15 >= ch.end;
    const extra = closing ? 'The meeting is about to end. You may propose a wrap-up or ask about next steps.' : '';
    const speakers = await chooseSpeakers(sid, ch, scenario, state, trigger);
    for (const id of speakers) await speak(sid, channelId, id, trigger === 'continue' ? 'continue' : 'reply', extra);
  }

  async function chooseSpeakers(sid, ch, scenario, state, trigger, candidates) {
    const present = (candidates || ch.participants).filter((id) => scenario.byId[id]);
    if (present.length <= 1) return present;
    const messages = readChannel(sid, ch.id);
    busy.set(sid, { channel: ch.id, who: 'director' });
    try {
      const out = await run({
        kind: 'director',
        system: DIRECTOR_SYSTEM,
        prompt: directorPrompt({ channel: { ...ch, participants: present }, scenario, consultantName: state.consultantName, messages, trigger, first: state.first }),
        model: config.models.director,
        schema: DIRECTOR_SCHEMA,
        cwd: sessionDir(sid),
        fake: { participants: present },
      });
      const picked = [...new Set((out?.speakers || []).map(String).filter((id) => present.includes(id)))].slice(0, 2);
      if (picked.length) return picked;
    } catch (e) {
      console.error(`[${sid}] director:`, e.message);
    } finally {
      busy.delete(sid);
    }
    return [fallbackSpeaker(present, messages, scenario)];
  }

  // For humans: one character speaks: build its memory, call Claude in its folder, record the reply and hidden effects.
  // Returns the appended message (or null), so project code can keep a task's result text.
  async function speak(sid, channelId, charId, mode, extra = '') {
    const state = loadState(sid);
    const scenario = loadSessionScenario(sid, state);
    const char = scenario.byId[charId];
    const channel = state.channels.find((c) => c.id === channelId);
    if (!char || !channel) return null;
    const memory = memoryFor({
      char,
      channels: state.channels,
      messagesByChannel: readAllChannels(sid, state),
      scenario,
      consultantName: state.consultantName,
      currentId: channelId,
      first: state.first,
    });
    const system = characterSystem({ char, scenario, consultantName: state.consultantName });
    const prompt = characterPrompt({
      char,
      channel,
      scenario,
      state,
      consultantName: state.consultantName,
      memory,
      support: state.support[charId],
      revealedIds: state.revealed[charId] || [],
      mode,
      extra,
      time: { clock: state.clock, days: state.days, first: state.first, meetings: meetingsOf(state) },
    });
    busy.set(sid, { channel: channelId, who: charId });
    try {
      const out = await run({
        kind: 'character',
        system,
        prompt,
        model: config.models.character,
        effort: config.characterEffort,
        schema: CHARACTER_SCHEMA,
        cwd: agentDir(sid, charId),
        fake: { name: char.name },
      });
      const reply = String(out?.reply || '').trim();
      if (!reply) return null;
      const st = loadState(sid);
      const delta = clamp(Math.round(Number(out.support_delta) || 0), -2, 2);
      bumpSupport(st, charId, delta);
      const known = new Set(char.secrets.map((s) => s.id));
      const newly = [...new Set((out.revealed || []).map(String))].filter((id) => known.has(id) && !st.revealed[charId].includes(id));
      st.revealed[charId].push(...newly);
      saveState(st);
      writeTrace(sid, charId, { system, prompt, out });
      return appendMessage(sid, channelId, { author: charId, text: reply, gt: st.clock, thought: String(out.thought || ''), supportDelta: delta, revealed: newly });
    } catch (e) {
      appendMessage(sid, channelId, { author: 'system', text: `${char.name} is not answering (${e.message}). Try again in a moment.`, gt: loadState(sid).clock });
      return null;
    } finally {
      busy.delete(sid);
    }
  }

  async function teamReaction(sid, meetingCh) {
    const state = loadState(sid);
    const scenario = loadSessionScenario(sid, state);
    const team = teamOf(scenario);
    if (!team.length || !state.channels.some((c) => c.id === 'team')) return;
    const who = team[(state.teamTurn || 0) % team.length];
    state.teamTurn = (state.teamTurn || 0) + 1;
    saveState(state);
    await speak(sid, 'team', who.id, 'proactive', `The client meeting "${meetingCh.title}" has just ended. Comment on what it means for the team.`);
  }

  async function announceProblem(sid, index) {
    const state = loadState(sid);
    const scenario = loadSessionScenario(sid, state);
    const p = state.problems[index];
    const def = scenario.problems.find((x) => x.id === p.id);
    const task = state.tasks[p.task];
    if (!def || !task?.assignee) return;
    await speak(sid, 'team', task.assignee, 'project', problemInstructions(taskDef(scenario, p.task), def));
  }

  async function announceDone(sid, taskId) {
    const state = loadState(sid);
    const scenario = loadSessionScenario(sid, state);
    const task = state.tasks[taskId];
    if (!task?.assignee) return;
    const msg = await speak(sid, 'team', task.assignee, 'project', deliverableInstructions({ def: taskDef(scenario, taskId), task, state, scenario }));
    if (msg) {
      const st = loadState(sid);
      st.tasks[taskId].deliverable = msg.text;
      saveState(st);
    }
  }

  // For humans: two or more characters met without the consultant; Claude writes what they told each other and how it shifts their mood.
  async function backstageMeeting(sid, ch) {
    const state = loadState(sid);
    const scenario = loadSessionScenario(sid, state);
    const people = ch.participants.map((id) => scenario.byId[id]).filter(Boolean);
    busy.set(sid, { channel: ch.id, who: 'backstage' });
    try {
      const out = await run({
        kind: 'backstage',
        system: BACKSTAGE_SYSTEM,
        prompt: backstagePrompt({ ch, people, state, scenario, messagesByChannel: readAllChannels(sid, state) }),
        model: config.models.character,
        effort: config.characterEffort,
        schema: BACKSTAGE_SCHEMA,
        cwd: sessionDir(sid),
        fake: { ids: ch.participants },
      });
      const st = loadState(sid);
      const deltas = (out.support || []).filter((d) => ch.participants.includes(d.id)).map((d) => ({ id: d.id, delta: clamp(Math.round(Number(d.delta) || 0), -1, 1) }));
      for (const d of deltas) bumpSupport(st, d.id, d.delta);
      saveState(st);
      appendMessage(sid, ch.id, { author: 'narrator', text: String(out.summary || '').trim() || '(a conversation of no consequence for the project)', gt: ch.end, deltas });
    } catch (e) {
      appendMessage(sid, ch.id, { author: 'system', text: `Could not describe the meeting (${e.message}).`, gt: ch.end });
    } finally {
      busy.delete(sid);
    }
  }

  // For humans: the acceptor reads the results and judges them against their hidden expectations; acceptance pays.
  async function acceptance(sid, milestoneId) {
    const state = loadState(sid);
    if (state.status !== 'active') return;
    const scenario = loadSessionScenario(sid, state);
    const m = scenario.milestones.find((x) => x.id === milestoneId);
    const acceptor = scenario.byId[m.acceptor];
    const channelId = `dm-${acceptor.id}`;
    ensureChannel(state, scenario, channelId);
    saveState(state);
    const delivered = m.requires.map((r) => `${taskDef(scenario, r).title}:\n${state.tasks[r].deliverable || '(the team did not describe the result)'}`).join('\n\n');
    appendMessage(sid, channelId, { author: 'consultant', text: `Request for acceptance: "${m.title}". Here are the results:\n\n${delivered}`, gt: state.clock });
    const shortcuts = state.problems
      .filter((p) => m.requires.includes(p.task) && p.status === 'resolved')
      .map((p) => `${scenario.problems.find((x) => x.id === p.id)?.text ?? p.id} Decision: ${p.choice}.`);
    const memory = memoryFor({ char: acceptor, channels: state.channels, messagesByChannel: readAllChannels(sid, state), scenario, consultantName: state.consultantName, currentId: channelId, first: state.first });
    busy.set(sid, { channel: channelId, who: acceptor.id });
    try {
      const out = await run({
        kind: 'acceptance',
        system: characterSystem({ char: acceptor, scenario, consultantName: state.consultantName }),
        prompt: acceptancePrompt({ char: acceptor, milestone: m, memory, shortcuts, quality: m.requires.reduce((q, r) => q + state.tasks[r].quality, 0), support: state.support[acceptor.id], state, scenario }),
        model: config.models.character,
        schema: ACCEPTANCE_SCHEMA,
        cwd: agentDir(sid, acceptor.id),
        fake: {},
      });
      const st = loadState(sid);
      const delta = clamp(Math.round(Number(out.support_delta) || 0), -2, 2);
      bumpSupport(st, acceptor.id, delta);
      if (out.accepted) {
        st.milestones[m.id] = { status: 'accepted', feedback: '' };
        pay(st, m.amount, `Acceptance: ${m.title}`);
        log(st, `Acceptance of "${m.title}": ${acceptor.name} accepts. The client pays ${m.amount.toLocaleString('en-US')} PLN.`, 'good');
      } else {
        st.milestones[m.id] = { status: 'rejected', feedback: String(out.reply || '') };
        log(st, `Acceptance of "${m.title}": ${acceptor.name} rejects it. The feedback is in the 1:1 chat.`, 'bad');
      }
      saveState(st);
      appendMessage(sid, channelId, { author: acceptor.id, text: String(out.reply || '').trim(), gt: st.clock, thought: String(out.thought || ''), supportDelta: delta, revealed: [] });
    } catch (e) {
      const st = loadState(sid);
      st.milestones[m.id] = { status: 'open', feedback: '' };
      st.points += scenario.costTalk;
      saveState(st);
      appendMessage(sid, channelId, { author: 'system', text: `${acceptor.name} is not answering (${e.message}). Your points are back; ask for acceptance again.`, gt: st.clock });
    } finally {
      busy.delete(sid);
    }
  }

  // For humans: the coach reads everything (full cards, chats with times, hidden thoughts, money, decisions) and grades the session.
  async function debrief(sid) {
    const state = loadState(sid);
    const scenario = loadSessionScenario(sid, state);
    busy.set(sid, { channel: null, who: 'coach' });
    try {
      const out = await run({
        kind: 'coach',
        system: COACH_SYSTEM,
        prompt: coachPrompt({ scenario, state, messagesByChannel: readAllChannels(sid, state) }),
        model: config.models.coach,
        schema: COACH_SCHEMA,
        cwd: sessionDir(sid),
        fake: { ids: scenario.characters.map((c) => c.id) },
      });
      const result = buildDebrief(out, state, scenario);
      fs.writeFileSync(path.join(sessionDir(sid), 'debrief.json'), JSON.stringify(result, null, 2));
      fs.writeFileSync(path.join(sessionDir(sid), 'debrief.md'), debriefMarkdown(result, state));
      const st = loadState(sid);
      st.status = 'done';
      saveState(st);
    } catch (e) {
      const st = loadState(sid);
      st.status = 'active';
      st.debriefError = e.message;
      saveState(st);
    } finally {
      busy.delete(sid);
    }
  }

  return {
    postMessage,
    continueTalk,
    scheduleMeeting,
    joinMeeting,
    endMeeting,
    advanceClock,
    endSession,
    requestEstimate,
    assignTask,
    setOnProject,
    resolveProblem,
    requestAcceptance,
    rework,
    status: (sid) => ({ busy: busy.get(sid) || null, queued: waiting.get(sid) || 0 }),
    idle: (sid) => queues.get(sid) || Promise.resolve(),
  };
}

function fallbackSpeaker(present, messages, scenario) {
  const lastConsultant = [...messages].reverse().find((m) => m.author === 'consultant');
  const text = (lastConsultant?.text || '').toLowerCase();
  const named = present.find((id) => text.includes(scenario.byId[id].name.split(' ')[0].toLowerCase()));
  if (named) return named;
  const lastSpeaker = [...messages].reverse().find((m) => present.includes(m.author))?.author;
  return present.find((id) => id !== lastSpeaker) || present[0];
}

function writeTrace(sid, charId, { system, prompt, out }) {
  const file = path.join(agentDir(sid, charId), 'last-call.md');
  fs.writeFileSync(
    file,
    `# Last call\n\n## System\n\n${system}\n\n## Message\n\n${prompt}\n\n## Answer\n\n\`\`\`json\n${JSON.stringify(out, null, 2)}\n\`\`\`\n`,
  );
}

function buildDebrief(out, state, scenario) {
  const byId = Object.fromEntries((out.characters || []).map((c) => [c.id, c]));
  return {
    score: clamp(Math.round(Number(out.score) || 0), 0, 100),
    summary: String(out.summary || ''),
    endedBy: state.endedBy || 'consultant',
    endedAt: fmt(state.clock, state.first),
    outcome: state.outcome || computeOutcome(state, scenario),
    characters: scenario.characters.map((c) => ({
      id: c.id,
      name: c.name,
      role: c.role,
      side: c.side,
      color: c.color,
      start: state.supportHistory[c.id]?.[0] ?? c.startSupport,
      end: state.support[c.id],
      secretsRevealed: c.secrets.filter((s) => state.revealed[c.id]?.includes(s.id)).map((s) => s.text),
      secretsHidden: c.secrets.filter((s) => !state.revealed[c.id]?.includes(s.id)).map((s) => s.text),
      comment: String(byId[c.id]?.comment || ''),
      discovered: (byId[c.id]?.discovered || []).map(String),
      missed: (byId[c.id]?.missed || []).map(String),
    })),
    keyMoments: (out.key_moments || []).map((m) => ({ quote: String(m.quote || ''), comment: String(m.comment || '') })),
    tips: (out.tips || []).map(String),
    createdAt: new Date().toISOString(),
  };
}

function debriefMarkdown(d, state) {
  const sign = (n) => (n > 0 ? `+${n}` : `${n}`);
  const lines = [
    `# Session debrief: ${state.scenarioTitle}`,
    '',
    `Consultant: ${state.consultantName} · Coach score: **${d.score}/100** · Ended: ${d.endedAt}`,
    '',
  ];
  if (d.outcome) lines.push(`**${d.outcome.text}** Cash at the end: ${d.outcome.cash.toLocaleString('en-US')} PLN, project result: ${d.outcome.profit.toLocaleString('en-US')} PLN.`, '');
  lines.push(d.summary, '', '## Characters', '');
  for (const c of d.characters) {
    lines.push(`### ${c.name} (${c.role}), support ${sign(c.start)} → ${sign(c.end)}`, '', c.comment, '');
    if (c.discovered.length) lines.push('Discovered:', ...c.discovered.map((x) => `- ${x}`), '');
    if (c.missed.length) lines.push('Missed:', ...c.missed.map((x) => `- ${x}`), '');
  }
  lines.push('## Key moments', '');
  for (const m of d.keyMoments) lines.push(`> ${m.quote}`, '', m.comment, '');
  lines.push('## Next time', '', ...d.tips.map((t) => `- ${t}`), '');
  return lines.join('\n');
}
