// ### For humans
// - A scenario is a folder: scenarios/<id>/scenario.md plus one folder per agent, agents/<id>/card.md (the role card).
// - parseCard / parseScenario turn those markdown files into objects the engine uses, with warnings for missing parts.
// - Cards may have a "## Calendar" section (see calendar.js), a pool of "## Random meetings" and a day rate (rate).
// - The scenario sets the time frame, the budget and activity points, and the project: tasks, milestones, random problems,
//   the truth about the client's data, and which characters meet behind the scenes.
// - Also reads, writes and creates scenario files for the in-app editor.

import fs from 'node:fs';
import path from 'node:path';
import { config, HttpError } from './config.js';
import { parseFrontmatter, parseSections, section, listItems, normalize, clamp } from './text.js';
import { parseCalendar } from './calendar.js';
import { parseMoment, at, DAY_START } from './clock.js';

export const ID_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;

export function assertId(id, what = 'id') {
  if (!ID_RE.test(String(id || ''))) {
    throw new HttpError(400, `Invalid ${what}: "${id}". Use lowercase letters, digits and hyphens.`);
  }
}

export function scenarioDir(id) {
  assertId(id, 'scenario id');
  return path.join(config.scenariosDir, id);
}

// For humans: role card markdown -> character object. The "Public" section is what the consultant sees.
export function parseCard(id, text) {
  const { meta, body } = parseFrontmatter(text);
  const sections = parseSections(body);
  const warnings = [];
  const secrets = listItems(section(sections, 'secret'))
    .map((line) => line.match(/^\[([\w-]+)\]\s*(.*)$/))
    .filter(Boolean)
    .map((m) => ({ id: m[1], text: m[2] }));
  const publicInfo = section(sections, 'public');
  if (!meta.name) warnings.push(`${id}: no "name:" in the frontmatter`);
  if (!publicInfo) warnings.push(`${id}: no "## Public" section`);
  const calendar = parseCalendar(section(sections, 'calendar'));
  warnings.push(...calendar.warnings.map((w) => `${id}: ${w}`));
  const start = parseInt(meta.start_support ?? '0', 10);
  return {
    id,
    name: meta.name || id,
    role: meta.role || '',
    side: normalize(meta.side || 'client') === 'team' ? 'team' : 'client',
    color: /^#[0-9a-fA-F]{3,8}$/.test(meta.color || '') ? meta.color : '#64748b',
    startSupport: clamp(Number.isNaN(start) ? 0 : start, -5, 5),
    publicInfo,
    secrets,
    calendar: calendar.events,
    randomPool: listItems(section(sections, 'random')),
    rate: Math.max(0, parseInt(meta.rate ?? '0', 10) || 0),
    body: body.trim(),
    warnings,
  };
}

// For humans: scenario.md -> brief, goal, shared context, time frame, starting meetings and opening messages.
export function parseScenario(id, text) {
  const { meta, body } = parseFrontmatter(text);
  const sections = parseSections(body);
  const days = parseInt(meta.working_days ?? '10', 10);
  const first = parseInt(meta.start_date ?? '', 10);
  const meetings = listItems(section(sections, 'starting meetings'))
    .map((line) => line.split('|').map((s) => s.trim()))
    .filter((p) => p.length >= 3 && ID_RE.test(p[0]))
    .map(([mid, title, people, when]) => ({
      id: mid,
      title,
      participants: people.split(',').map((s) => s.trim()).filter(Boolean),
      start: parseMoment(when),
    }));
  const opening = listItems(section(sections, 'opening'))
    .map((line) => line.match(/^([\w-]+)\s*\|\s*([\w-]+)\s*\|\s*(.+)$/))
    .filter(Boolean)
    .map((m) => ({ channel: m[1], author: m[2], text: m[3] }));
  const start = parseMoment(meta.start) ?? meetings.find((m) => m.start != null)?.start ?? at(1, DAY_START);
  for (const m of meetings) if (m.start == null) m.start = start;
  const num = (v, fallback) => (Number.isNaN(parseInt(v ?? '', 10)) ? fallback : parseInt(v, 10));
  const problems = parseProblems(section(sections, 'problems'));
  return {
    id,
    title: meta.title || id,
    days: clamp(Number.isNaN(days) ? 10 : days, 1, 30),
    first: Number.isNaN(first) ? null : clamp(first, 1, 31),
    start,
    brief: section(sections, 'brief'),
    goal: section(sections, 'goal'),
    sharedContext: section(sections, 'shared'),
    meetings,
    opening,
    budget: Math.max(0, num(meta.starting_budget, 0)),
    pointsDaily: Math.max(1, num(meta.daily_points, 8)),
    costMeeting: Math.max(0, num(meta.meeting_cost, 3)),
    costTalk: Math.max(0, num(meta.talk_cost, 2)),
    seed: meta.seed ? num(meta.seed, null) : null,
    clientData: section(sections, 'client data'),
    tasks: listItems(section(sections, 'tasks'))
      .map((line) => line.split('|').map((x) => x.trim()))
      .filter((p) => p.length >= 3 && ID_RE.test(p[0]))
      .map(([tid, title, effort, who, deps, desc]) => ({
        id: tid,
        title,
        effortH: Math.max(1, parseFloat(effort) || 8),
        who: ID_RE.test(who || '') ? who : null,
        deps: (deps || '').split(',').map((x) => x.trim()).filter((x) => ID_RE.test(x)),
        desc: desc || '',
      })),
    milestones: listItems(section(sections, 'milestones'))
      .map((line) => line.split('|').map((x) => x.trim()))
      .filter((p) => p.length >= 5 && ID_RE.test(p[0]))
      .map(([mid, title, amount, acceptor, requires]) => ({
        id: mid,
        title,
        amount: Math.max(0, parseInt(amount, 10) || 0),
        acceptor,
        requires: requires.split(',').map((x) => x.trim()).filter(Boolean),
      })),
    problems: problems.items,
    problemWarnings: problems.warnings,
    backstage: listItems(section(sections, 'backstage'))
      .map((line) => line.split('|').map((x) => x.trim()))
      .filter((p) => p.length >= 2)
      .map(([people, title, chance]) => ({
        participants: people.split(',').map((x) => x.trim()).filter(Boolean),
        title,
        chance: clamp(parseFloat(chance ?? '0.3') || 0, 0, 1),
      })),
  };
}

// For humans: "## Problems": a top-level line per problem ("- id | task | chance | what happened"),
// then indented options ("  - label | effects"). Effects: time +8h, quality -1, cost 2000, trust marek +1, talk marek.
function parseProblems(content) {
  const items = [];
  const warnings = [];
  for (const raw of String(content).split(/\r?\n/)) {
    const top = raw.match(/^[-*]\s+(.*\S)\s*$/);
    const sub = raw.match(/^\s+[-*]\s+(.*\S)\s*$/);
    if (top) {
      const [pid, task, chance, ...text] = top[1].split('|').map((x) => x.trim());
      if (ID_RE.test(pid || '')) items.push({ id: pid, task, chance: clamp(parseFloat(chance) || 0, 0, 1), text: text.join(' | '), options: [] });
      else warnings.push(`problem: can't read the line "${top[1]}"`);
    } else if (sub && items.length) {
      const [label, effects = ''] = sub[1].split('|').map((x) => x.trim());
      const parsed = parseEffects(effects);
      warnings.push(...parsed.warnings.map((w) => `problem "${items.at(-1).id}": ${w}`));
      items.at(-1).options.push({ label, effects: parsed.effects });
    }
  }
  return { items, warnings };
}

export function parseEffects(text) {
  const effects = { hours: 0, quality: 0, cost: 0, trust: [], talk: null };
  const warnings = [];
  for (const part of String(text).split(',').map((x) => normalize(x)).filter(Boolean)) {
    let m;
    if ((m = part.match(/^time \+?(\d+(?:\.\d+)?)h$/))) effects.hours += Number(m[1]);
    else if ((m = part.match(/^quality ([+-]?\d+)$/))) effects.quality += Number(m[1]);
    else if ((m = part.match(/^cost (\d+)$/))) effects.cost += Number(m[1]);
    else if ((m = part.match(/^trust ([a-z0-9-]+) ([+-]?\d+)$/))) effects.trust.push({ id: m[1], delta: Number(m[2]) });
    else if ((m = part.match(/^talk ([a-z0-9-]+)$/))) effects.talk = m[1];
    else warnings.push(`unknown effect "${part}"`);
  }
  return { effects, warnings };
}

// For humans: load a whole scenario folder (works for scenarios/<id> and for a session's frozen copy).
export function loadScenarioFrom(dir, id) {
  const file = path.join(dir, 'scenario.md');
  if (!fs.existsSync(file)) throw new HttpError(404, `No scenario "${id}".`);
  const scenario = parseScenario(id, fs.readFileSync(file, 'utf8'));
  const agentsDir = path.join(dir, 'agents');
  const ids = fs.existsSync(agentsDir)
    ? fs.readdirSync(agentsDir).filter((a) => ID_RE.test(a) && fs.existsSync(path.join(agentsDir, a, 'card.md'))).sort()
    : [];
  scenario.characters = ids.map((a) => parseCard(a, fs.readFileSync(path.join(agentsDir, a, 'card.md'), 'utf8')));
  scenario.byId = Object.fromEntries(scenario.characters.map((c) => [c.id, c]));
  scenario.warnings = scenario.characters.flatMap((c) => c.warnings);
  for (const m of scenario.meetings) {
    const unknown = m.participants.filter((p) => !scenario.byId[p]);
    if (unknown.length) scenario.warnings.push(`Meeting "${m.id}": unknown characters ${unknown.join(', ')}`);
    m.participants = m.participants.filter((p) => scenario.byId[p]);
  }
  for (const o of scenario.opening) {
    if (!scenario.byId[o.author]) scenario.warnings.push(`Opening message: unknown character "${o.author}"`);
  }
  // For humans: project sanity checks, so a typo in an id shows up in the editor instead of breaking a session.
  const taskIds = new Set(scenario.tasks.map((t) => t.id));
  for (const t of scenario.tasks) {
    if (t.who && scenario.byId[t.who]?.side !== 'team') scenario.warnings.push(`Task "${t.id}": "${t.who}" is not on the team`);
    for (const d of t.deps) if (!taskIds.has(d)) scenario.warnings.push(`Task "${t.id}": unknown dependency "${d}"`);
  }
  for (const m of scenario.milestones) {
    if (!scenario.byId[m.acceptor]) scenario.warnings.push(`Milestone "${m.id}": unknown acceptor "${m.acceptor}"`);
    for (const r of m.requires) if (!taskIds.has(r)) scenario.warnings.push(`Milestone "${m.id}": unknown task "${r}"`);
  }
  for (const p of scenario.problems) {
    if (!taskIds.has(p.task)) scenario.warnings.push(`Problem "${p.id}": unknown task "${p.task}"`);
    if (!p.options.length) scenario.warnings.push(`Problem "${p.id}": no decision options`);
  }
  scenario.warnings.push(...scenario.problemWarnings);
  for (const b of scenario.backstage) {
    const unknown = b.participants.filter((x) => !scenario.byId[x]);
    if (unknown.length) scenario.warnings.push(`Backstage meeting "${b.title}": unknown characters ${unknown.join(', ')}`);
    b.participants = b.participants.filter((x) => scenario.byId[x]);
  }
  return scenario;
}

export function loadScenario(id) {
  return loadScenarioFrom(scenarioDir(id), id);
}

export function publicCharacter(c) {
  return { id: c.id, name: c.name, role: c.role, side: c.side, color: c.color, publicInfo: c.publicInfo };
}

export function listScenarios() {
  if (!fs.existsSync(config.scenariosDir)) return [];
  return fs
    .readdirSync(config.scenariosDir)
    .filter((id) => ID_RE.test(id) && fs.existsSync(path.join(config.scenariosDir, id, 'scenario.md')))
    .sort()
    .map((id) => {
      const s = loadScenario(id);
      return { id, title: s.title, brief: s.brief, characters: s.characters.map(publicCharacter), warnings: s.warnings };
    });
}

export function readScenarioFiles(id) {
  const dir = scenarioDir(id);
  const s = loadScenario(id);
  const agents = {};
  for (const c of s.characters) agents[c.id] = fs.readFileSync(path.join(dir, 'agents', c.id, 'card.md'), 'utf8');
  return { id, scenario: fs.readFileSync(path.join(dir, 'scenario.md'), 'utf8'), agents };
}

export function writeScenarioFiles(id, { scenario, agents = {} }) {
  const dir = scenarioDir(id);
  if (!fs.existsSync(dir)) throw new HttpError(404, `No scenario "${id}".`);
  if (typeof scenario === 'string') fs.writeFileSync(path.join(dir, 'scenario.md'), scenario);
  for (const [agentId, text] of Object.entries(agents)) {
    assertId(agentId, 'character id');
    if (typeof text !== 'string') continue;
    fs.mkdirSync(path.join(dir, 'agents', agentId), { recursive: true });
    fs.writeFileSync(path.join(dir, 'agents', agentId, 'card.md'), text);
  }
  return { warnings: loadScenario(id).warnings };
}

export function createScenario(id, title) {
  const dir = scenarioDir(id);
  if (fs.existsSync(dir)) throw new HttpError(409, `Scenario "${id}" already exists.`);
  fs.mkdirSync(path.join(dir, 'agents'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'scenario.md'), scenarioTemplate(title || id));
  return { id };
}

export function addAgent(scenarioId, agentId, name, side) {
  const dir = scenarioDir(scenarioId);
  assertId(agentId, 'character id');
  const agentDir = path.join(dir, 'agents', agentId);
  if (fs.existsSync(agentDir)) throw new HttpError(409, `Character "${agentId}" already exists.`);
  fs.mkdirSync(agentDir, { recursive: true });
  fs.writeFileSync(path.join(agentDir, 'card.md'), cardTemplate(name || agentId, side === 'team' ? 'team' : 'client'));
  return { id: agentId };
}

export function deleteAgent(scenarioId, agentId) {
  const dir = scenarioDir(scenarioId);
  assertId(agentId, 'character id');
  fs.rmSync(path.join(dir, 'agents', agentId), { recursive: true, force: true });
  return { ok: true };
}

function scenarioTemplate(title) {
  return `---
title: ${title}
working_days: 10
start_date: 1
start: d1 9:00
---

## Brief

Describe the situation: who the client is, what they want, the deadline, who the consultant will talk to.

## Goal

What the consultant has to achieve for the session to count as a success.

## Shared context

- Facts every character knows.

## Starting meetings

- kickoff | Kick-off with the client | character-id-1, character-id-2 | d1 9:00

## Opening messages

- kickoff | character-id-1 | The first message in the meeting.
`;
}

function cardTemplate(name, side) {
  return `---
name: ${name}
role: Job title
side: ${side}
color: #64748b
start_support: 0
---

## Public

What the consultant knows about this person at the start.

## Personality and style

How they talk, how they react to pressure, how they differ in a meeting and in a 1:1.

## Hidden goals

- What they really want (the consultant can't see this).

## Secrets

- [secret-id] The secret. Reveals when: a condition, e.g. a 1:1 talk and support of at least 2.

## Relationships

- Another character: how they feel about them.

## What convinces you

What has to happen for this person to back the consultant.

## Red lines

What they won't accept.

## Calendar

- mon-fri 9-10 | Weekly team meeting
- d3 13-15 | Something important (the consultant sees the title)
- d4 10-11 | Private matter | private
`;
}
