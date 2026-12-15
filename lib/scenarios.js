// ### For humans
// - A scenario is a folder: scenarios/<id>/scenariusz.md plus one folder per agent, agents/<id>/karta.md (the role card).
// - parseCard / parseScenario turn those markdown files into objects the engine uses, with warnings for missing parts.
// - Cards may have a "## Kalendarz" section (see calendar.js), a pool of "## Losowe spotkania" and a day rate (stawka).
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

export function assertId(id, what = 'identyfikator') {
  if (!ID_RE.test(String(id || ''))) {
    throw new HttpError(400, `Niepoprawny ${what}: „${id}”. Użyj małych liter, cyfr i myślników.`);
  }
}

export function scenarioDir(id) {
  assertId(id, 'identyfikator scenariusza');
  return path.join(config.scenariosDir, id);
}

// For humans: role card markdown -> character object. The "Publicznie" section is what the consultant sees.
export function parseCard(id, text) {
  const { meta, body } = parseFrontmatter(text);
  const sections = parseSections(body);
  const warnings = [];
  const secrets = listItems(section(sections, 'sekret'))
    .map((line) => line.match(/^\[([\w-]+)\]\s*(.*)$/))
    .filter(Boolean)
    .map((m) => ({ id: m[1], text: m[2] }));
  const publicInfo = section(sections, 'publiczn', 'jawn');
  if (!meta.imie) warnings.push(`${id}: brak „imie:” we frontmatterze`);
  if (!publicInfo) warnings.push(`${id}: brak sekcji „## Publicznie”`);
  const calendar = parseCalendar(section(sections, 'kalendarz'));
  warnings.push(...calendar.warnings.map((w) => `${id}: ${w}`));
  const start = parseInt(meta.poparcie_startowe ?? '0', 10);
  return {
    id,
    name: meta.imie || id,
    role: meta.rola || '',
    side: normalize(meta.strona || 'klient').startsWith('zesp') ? 'zespol' : 'klient',
    color: /^#[0-9a-fA-F]{3,8}$/.test(meta.kolor || '') ? meta.kolor : '#64748b',
    startSupport: clamp(Number.isNaN(start) ? 0 : start, -5, 5),
    publicInfo,
    secrets,
    calendar: calendar.events,
    randomPool: listItems(section(sections, 'losowe')),
    rate: Math.max(0, parseInt(meta.stawka ?? '0', 10) || 0),
    body: body.trim(),
    warnings,
  };
}

// For humans: scenariusz.md -> brief, goal, shared context, time frame, starting meetings and opening messages.
export function parseScenario(id, text) {
  const { meta, body } = parseFrontmatter(text);
  const sections = parseSections(body);
  const days = parseInt(meta.dni_robocze ?? '10', 10);
  const first = parseInt(meta.data_startu ?? '', 10);
  const meetings = listItems(section(sections, 'spotkania start'))
    .map((line) => line.split('|').map((s) => s.trim()))
    .filter((p) => p.length >= 3 && ID_RE.test(p[0]))
    .map(([mid, title, people, when]) => ({
      id: mid,
      title,
      participants: people.split(',').map((s) => s.trim()).filter(Boolean),
      start: parseMoment(when),
    }));
  const opening = listItems(section(sections, 'wiadomosci otwier'))
    .map((line) => line.match(/^([\w-]+)\s*\|\s*([\w-]+)\s*\|\s*(.+)$/))
    .filter(Boolean)
    .map((m) => ({ channel: m[1], author: m[2], text: m[3] }));
  const start = parseMoment(meta.start) ?? meetings.find((m) => m.start != null)?.start ?? at(1, DAY_START);
  for (const m of meetings) if (m.start == null) m.start = start;
  const num = (v, fallback) => (Number.isNaN(parseInt(v ?? '', 10)) ? fallback : parseInt(v, 10));
  const problems = parseProblems(section(sections, 'problemy'));
  return {
    id,
    title: meta.tytul || id,
    days: clamp(Number.isNaN(days) ? 10 : days, 1, 30),
    first: Number.isNaN(first) ? null : clamp(first, 1, 31),
    start,
    brief: section(sections, 'brief'),
    goal: section(sections, 'cel'),
    sharedContext: section(sections, 'wspolny', 'kontekst'),
    meetings,
    opening,
    budget: Math.max(0, num(meta.budzet_startowy, 0)),
    pointsDaily: Math.max(1, num(meta.punkty_dzienne, 8)),
    costMeeting: Math.max(0, num(meta.koszt_spotkania, 3)),
    costTalk: Math.max(0, num(meta.koszt_rozmowy, 2)),
    seed: meta.ziarno ? num(meta.ziarno, null) : null,
    clientData: section(sections, 'dane klienta'),
    tasks: listItems(section(sections, 'zadania'))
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
    milestones: listItems(section(sections, 'kamienie'))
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
    backstage: listItems(section(sections, 'spotkania zakul'))
      .map((line) => line.split('|').map((x) => x.trim()))
      .filter((p) => p.length >= 2)
      .map(([people, title, chance]) => ({
        participants: people.split(',').map((x) => x.trim()).filter(Boolean),
        title,
        chance: clamp(parseFloat(chance ?? '0.3') || 0, 0, 1),
      })),
  };
}

// For humans: "## Problemy": a top-level line per problem ("- id | task | chance | what happened"),
// then indented options ("  - label | effects"). Effects: czas +8h, jakosc -1, koszt 2000, zaufanie marek +1, rozmowa marek.
function parseProblems(content) {
  const items = [];
  const warnings = [];
  for (const raw of String(content).split(/\r?\n/)) {
    const top = raw.match(/^[-*]\s+(.*\S)\s*$/);
    const sub = raw.match(/^\s+[-*]\s+(.*\S)\s*$/);
    if (top) {
      const [pid, task, chance, ...text] = top[1].split('|').map((x) => x.trim());
      if (ID_RE.test(pid || '')) items.push({ id: pid, task, chance: clamp(parseFloat(chance) || 0, 0, 1), text: text.join(' | '), options: [] });
      else warnings.push(`problem: nie rozumiem linii „${top[1]}”`);
    } else if (sub && items.length) {
      const [label, effects = ''] = sub[1].split('|').map((x) => x.trim());
      const parsed = parseEffects(effects);
      warnings.push(...parsed.warnings.map((w) => `problem „${items.at(-1).id}”: ${w}`));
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
    if ((m = part.match(/^czas \+?(\d+(?:\.\d+)?)h$/))) effects.hours += Number(m[1]);
    else if ((m = part.match(/^jakosc ([+-]?\d+)$/))) effects.quality += Number(m[1]);
    else if ((m = part.match(/^koszt (\d+)$/))) effects.cost += Number(m[1]);
    else if ((m = part.match(/^zaufanie ([a-z0-9-]+) ([+-]?\d+)$/))) effects.trust.push({ id: m[1], delta: Number(m[2]) });
    else if ((m = part.match(/^rozmowa ([a-z0-9-]+)$/))) effects.talk = m[1];
    else warnings.push(`nieznany efekt „${part}”`);
  }
  return { effects, warnings };
}

// For humans: load a whole scenario folder (works for scenarios/<id> and for a session's frozen copy).
export function loadScenarioFrom(dir, id) {
  const file = path.join(dir, 'scenariusz.md');
  if (!fs.existsSync(file)) throw new HttpError(404, `Nie ma scenariusza „${id}”.`);
  const scenario = parseScenario(id, fs.readFileSync(file, 'utf8'));
  const agentsDir = path.join(dir, 'agents');
  const ids = fs.existsSync(agentsDir)
    ? fs.readdirSync(agentsDir).filter((a) => ID_RE.test(a) && fs.existsSync(path.join(agentsDir, a, 'karta.md'))).sort()
    : [];
  scenario.characters = ids.map((a) => parseCard(a, fs.readFileSync(path.join(agentsDir, a, 'karta.md'), 'utf8')));
  scenario.byId = Object.fromEntries(scenario.characters.map((c) => [c.id, c]));
  scenario.warnings = scenario.characters.flatMap((c) => c.warnings);
  for (const m of scenario.meetings) {
    const unknown = m.participants.filter((p) => !scenario.byId[p]);
    if (unknown.length) scenario.warnings.push(`Spotkanie „${m.id}”: nieznane postacie ${unknown.join(', ')}`);
    m.participants = m.participants.filter((p) => scenario.byId[p]);
  }
  for (const o of scenario.opening) {
    if (!scenario.byId[o.author]) scenario.warnings.push(`Wiadomość otwierająca: nieznana postać „${o.author}”`);
  }
  // For humans: project sanity checks, so a typo in an id shows up in the editor instead of breaking a session.
  const taskIds = new Set(scenario.tasks.map((t) => t.id));
  for (const t of scenario.tasks) {
    if (t.who && scenario.byId[t.who]?.side !== 'zespol') scenario.warnings.push(`Zadanie „${t.id}”: „${t.who}” nie jest w zespole`);
    for (const d of t.deps) if (!taskIds.has(d)) scenario.warnings.push(`Zadanie „${t.id}”: nieznana zależność „${d}”`);
  }
  for (const m of scenario.milestones) {
    if (!scenario.byId[m.acceptor]) scenario.warnings.push(`Kamień milowy „${m.id}”: nieznany odbierający „${m.acceptor}”`);
    for (const r of m.requires) if (!taskIds.has(r)) scenario.warnings.push(`Kamień milowy „${m.id}”: nieznane zadanie „${r}”`);
  }
  for (const p of scenario.problems) {
    if (!taskIds.has(p.task)) scenario.warnings.push(`Problem „${p.id}”: nieznane zadanie „${p.task}”`);
    if (!p.options.length) scenario.warnings.push(`Problem „${p.id}”: brak opcji decyzji`);
  }
  scenario.warnings.push(...scenario.problemWarnings);
  for (const b of scenario.backstage) {
    const unknown = b.participants.filter((x) => !scenario.byId[x]);
    if (unknown.length) scenario.warnings.push(`Spotkanie zakulisowe „${b.title}”: nieznane postacie ${unknown.join(', ')}`);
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
    .filter((id) => ID_RE.test(id) && fs.existsSync(path.join(config.scenariosDir, id, 'scenariusz.md')))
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
  for (const c of s.characters) agents[c.id] = fs.readFileSync(path.join(dir, 'agents', c.id, 'karta.md'), 'utf8');
  return { id, scenario: fs.readFileSync(path.join(dir, 'scenariusz.md'), 'utf8'), agents };
}

export function writeScenarioFiles(id, { scenario, agents = {} }) {
  const dir = scenarioDir(id);
  if (!fs.existsSync(dir)) throw new HttpError(404, `Nie ma scenariusza „${id}”.`);
  if (typeof scenario === 'string') fs.writeFileSync(path.join(dir, 'scenariusz.md'), scenario);
  for (const [agentId, text] of Object.entries(agents)) {
    assertId(agentId, 'identyfikator postaci');
    if (typeof text !== 'string') continue;
    fs.mkdirSync(path.join(dir, 'agents', agentId), { recursive: true });
    fs.writeFileSync(path.join(dir, 'agents', agentId, 'karta.md'), text);
  }
  return { warnings: loadScenario(id).warnings };
}

export function createScenario(id, title) {
  const dir = scenarioDir(id);
  if (fs.existsSync(dir)) throw new HttpError(409, `Scenariusz „${id}” już istnieje.`);
  fs.mkdirSync(path.join(dir, 'agents'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'scenariusz.md'), scenarioTemplate(title || id));
  return { id };
}

export function addAgent(scenarioId, agentId, name, side) {
  const dir = scenarioDir(scenarioId);
  assertId(agentId, 'identyfikator postaci');
  const agentDir = path.join(dir, 'agents', agentId);
  if (fs.existsSync(agentDir)) throw new HttpError(409, `Postać „${agentId}” już istnieje.`);
  fs.mkdirSync(agentDir, { recursive: true });
  fs.writeFileSync(path.join(agentDir, 'karta.md'), cardTemplate(name || agentId, side === 'zespol' ? 'zespol' : 'klient'));
  return { id: agentId };
}

export function deleteAgent(scenarioId, agentId) {
  const dir = scenarioDir(scenarioId);
  assertId(agentId, 'identyfikator postaci');
  fs.rmSync(path.join(dir, 'agents', agentId), { recursive: true, force: true });
  return { ok: true };
}

function scenarioTemplate(title) {
  return `---
tytul: ${title}
dni_robocze: 10
data_startu: 1
start: d1 9:00
---

## Brief dla konsultanta

Opisz sytuację: kim jest klient, czego chce, jaki jest termin, z kim konsultant będzie rozmawiał.

## Cel konsultanta

Co konsultant ma osiągnąć, żeby uznać sesję za udaną.

## Wspólny kontekst

- Fakty, które znają wszystkie postacie.

## Spotkania startowe

- kickoff | Kick-off z klientem | id-postaci-1, id-postaci-2 | d1 9:00

## Wiadomości otwierające

- kickoff | id-postaci-1 | Pierwsza wiadomość na spotkaniu.
`;
}

function cardTemplate(name, side) {
  return `---
imie: ${name}
rola: Stanowisko
strona: ${side}
kolor: #64748b
poparcie_startowe: 0
---

## Publicznie

To, co konsultant wie o tej osobie na starcie.

## Osobowość i styl

Jak mówi, jak reaguje na presję, czym różni się na spotkaniu i w rozmowie 1:1.

## Ukryte cele

- Czego naprawdę chce (konsultant tego nie widzi).

## Sekrety

- [id-sekretu] Treść sekretu. Ujawni, gdy: warunek, np. rozmowa 1:1 i zaufanie co najmniej 2.

## Relacje

- Inna postać: stosunek do niej.

## Co cię przekona

Co musi się stać, żeby ta osoba poparła konsultanta.

## Czerwone linie

Czego nie zaakceptuje.

## Kalendarz

- pon-pt 9-10 | Stałe spotkanie zespołu
- d3 13-15 | Coś ważnego (konsultant widzi tytuł)
- d4 10-11 | Sprawa prywatna | prywatne
`;
}
