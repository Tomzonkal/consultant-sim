// ### For humans
// - The whole browser UI: home (pick a scenario, past sessions), role-card editor, session (chats + dossier), debrief.
// - Talks only to the local server (/api), never to Claude directly.
// - The session view polls the server every 1.5 s; the server reads the chat files the agents' replies are appended to.
// - Hidden information (support, secrets, thoughts) shows only in trainer mode or after the debrief.

const $app = document.getElementById('app');
const $nav = document.getElementById('topnav');
const POLL_MS = 1500;
const DEBRIEF = '__debrief';
const PROJECT = '__project';
const isView = (id) => id === DEBRIEF || id === PROJECT;
const money = (n) => `${Math.round(n).toLocaleString('en-US')} PLN`;

// For humans: build DOM safely. Strings always become text nodes, never HTML.
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'value') el.value = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (typeof v === 'boolean') el[k] = v;
    else el.setAttribute(k, v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : String(kid));
  }
  return el;
}

// For humans: replaceChildren that skips null/false, so optional parts can be written inline.
function fill(el, ...kids) {
  el.replaceChildren(...kids.flat(Infinity).filter((k) => k != null && k !== false));
}

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Server error (${res.status})`);
  return data;
}

const store = {
  get(k, fallback) {
    try {
      const v = localStorage.getItem(`sim.${k}`);
      return v == null ? fallback : JSON.parse(v);
    } catch {
      return fallback;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem(`sim.${k}`, JSON.stringify(v));
    } catch {
      /* storage blocked: the setting just isn't remembered */
    }
  },
};

const initials = (name) =>
  String(name || '?')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('');
const firstName = (c) => String(c?.name || '').split(' ')[0];
const sign = (n) => (n > 0 ? `+${n}` : `${n}`);
const fmtTime = (ts) => new Date(ts).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const fmtDate = (ts) => new Date(ts).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

// For humans: game time is minutes since day 1, 00:00 (working days only); same labels as lib/clock.js.
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
const hhmm = (m) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
const dateOf = (day, first) => (first ? first + (day - 1) + 2 * Math.floor((day - 1) / 5) : null);
const dayName = (day, first) => `${WEEKDAYS[(day - 1) % 5]} ${dateOf(day, first) ?? `(d${day})`}`;
const gtLabel = (t, first) => `${dayName(Math.floor(t / 1440) + 1, first)} · ${hhmm(t % 1440)}`;
const dayPct = (m) => Math.max(0, Math.min(100, ((m - 540) / 480) * 100));
const daysText = (hours) => {
  const d = hours / 8;
  if (d === 0.5) return 'half a day';
  if (d === 1) return '1 day';
  return `${d} days`;
};

function avatarEl(c, size = '') {
  return h('span', { class: `avatar ${size}`, style: `background:${c?.color || '#64748b'}`, title: c?.name || '' }, initials(c?.name));
}

// For humans: diverging bar for support, -5 on the left, 0 in the middle, +5 on the right; a tick marks the start value.
function meter(value, start) {
  const pos = (v) => (v + 5) * 10;
  const left = Math.min(50, pos(value));
  const width = Math.abs(pos(value) - 50);
  return h(
    'div',
    { class: 'meter', role: 'img', 'aria-label': `Support ${sign(value)} on a scale from -5 to +5` },
    h('span', { class: 'zero' }),
    h('span', { class: `fill ${value < 0 ? 'neg' : ''}`, style: `left:${left}%;width:${width}%` }),
    start != null ? h('span', { class: 'start', style: `left:calc(${pos(start)}% - 1px)`, title: `Start: ${sign(start)}` }) : null,
  );
}

// ---------------------------------------------------------------- router

let cleanup = () => {};
function route() {
  cleanup();
  cleanup = () => {};
  const [view, id, sub] = location.hash.replace(/^#\/?/, '').split('/');
  if (view === 'session' && id) cleanup = mountSession(decodeURIComponent(id), sub);
  else if (view === 'editor' && id) cleanup = mountEditor(decodeURIComponent(id));
  else mountHome();
}
window.addEventListener('hashchange', route);
route();

// ---------------------------------------------------------------- home

async function mountHome() {
  fill($nav, );
  fill($app, h('div', { class: 'home' }, h('p', { class: 'muted' }, 'Loading…')));
  let scenarios;
  let sessions;
  try {
    [scenarios, sessions] = await Promise.all([api('GET', '/api/scenarios'), api('GET', '/api/sessions')]);
  } catch (e) {
    fill($app, h('div', { class: 'home' }, h('p', { class: 'error-note' }, `Can't connect to the server: ${e.message}`)));
    return;
  }

  const nameInput = h('input', {
    class: 'input',
    id: 'consultant-name',
    value: store.get('consultantName', ''),
    placeholder: 'e.g. Tom',
    maxlength: '40',
    oninput: (e) => store.set('consultantName', e.target.value),
  });
  const startError = h('p', { class: 'error-note', hidden: true });

  async function start(scenarioId, btn) {
    const name = nameInput.value.trim();
    if (!name) {
      startError.textContent = 'Enter your name. The characters will call you by it.';
      startError.hidden = false;
      nameInput.focus();
      return;
    }
    btn.disabled = true;
    try {
      const { id } = await api('POST', '/api/sessions', { scenarioId, consultantName: name });
      location.hash = `#/session/${id}`;
    } catch (e) {
      startError.textContent = e.message;
      startError.hidden = false;
      btn.disabled = false;
    }
  }

  const castGroup = (label, people) =>
    people.length
      ? h(
          'div',
          { class: 'cast-group' },
          h('span', { class: 'label' }, label),
          h('div', { class: 'cast' }, people.map((c) => h('div', { class: 'person-chip' }, avatarEl(c), h('div', { class: 'who' }, h('b', {}, c.name), h('span', {}, c.role))))),
        )
      : null;

  const scenarioCards = scenarios.length
    ? scenarios.map((s) => {
        const btn = h('button', { class: 'btn primary', onclick: () => start(s.id, btn) }, 'Start session');
        return h(
          'article',
          { class: 'scenario-card' },
          h('h3', {}, s.title),
          h('p', { class: 'brief' }, (s.brief || '').split(/\n\s*\n/)[0]),
          castGroup('Client', s.characters.filter((c) => c.side === 'client')),
          castGroup('Your team', s.characters.filter((c) => c.side === 'team')),
          s.warnings.length ? h('ul', { class: 'warnings' }, s.warnings.map((w) => h('li', {}, w))) : null,
          h('div', { class: 'actions' }, btn, h('a', { class: 'btn', href: `#/editor/${s.id}` }, 'Edit character cards')),
        );
      })
    : [h('div', { class: 'empty' }, 'No scenarios yet. Create the first one with “New scenario”.')];

  // For humans: "new scenario" form, hidden until asked for.
  const newId = h('input', { class: 'input', id: 'new-scenario-id', placeholder: 'e.g. crm-migration', pattern: '[a-z0-9][a-z0-9-]*' });
  const newTitle = h('input', { class: 'input', id: 'new-scenario-title', placeholder: 'e.g. CRM migration without downtime' });
  const newError = h('p', { class: 'error-note', hidden: true });
  const newForm = h(
    'form',
    {
      class: 'inline-form',
      hidden: true,
      onsubmit: async (e) => {
        e.preventDefault();
        try {
          const { id } = await api('POST', '/api/scenarios', { id: newId.value.trim(), title: newTitle.value.trim() });
          location.hash = `#/editor/${id}`;
        } catch (err) {
          newError.textContent = err.message;
          newError.hidden = false;
        }
      },
    },
    h('div', { class: 'row' }, h('div', { class: 'field' }, h('label', { for: 'new-scenario-id' }, 'ID (folder name)'), newId), h('div', { class: 'field' }, h('label', { for: 'new-scenario-title' }, 'Title'), newTitle)),
    newError,
    h('div', { class: 'actions' }, h('button', { class: 'btn primary', type: 'submit' }, 'Create and edit'), h('button', { class: 'btn ghost', type: 'button', onclick: () => (newForm.hidden = true) }, 'Cancel')),
  );

  const statusPill = { active: ['in progress', 'active'], debriefing: ['scoring…', 'active'], done: ['finished', 'done'] };
  const sessionList = sessions.length
    ? h(
        'div',
        { class: 'session-list' },
        sessions.map((s) => {
          const [label, cls] = statusPill[s.status] || [s.status, ''];
          return h('a', { class: 'session-row', href: `#/session/${s.id}` }, h('span', { class: 't' }, s.scenarioTitle), h('span', { class: `pill ${cls}` }, label), h('span', { class: 'd' }, `${fmtDate(s.createdAt)} · ${s.consultantName}`));
        }),
      )
    : h('div', { class: 'empty' }, 'Your training sessions will appear here.');

  fill($app, 
    h(
      'div',
      { class: 'home' },
      h(
        'div',
        { class: 'home-inner' },
        h(
          'div',
          { class: 'home-intro' },
          h('div', {}, h('h1', {}, 'Practise the hard conversation before you have it with a client'), h('p', {}, 'Every character has a public role, hidden goals and their own politics. Win them over in meetings and 1:1 talks; at the end a coach scores what you uncovered and what you missed.')),
          h('div', { class: 'field' }, h('label', { for: 'consultant-name' }, 'Your name in the simulation'), nameInput),
        ),
        startError,
        h(
          'div',
          { class: 'home-grid' },
          h('section', {}, h('div', { class: 'section-title' }, h('h2', {}, 'Scenarios'), h('button', { class: 'btn small', onclick: () => { newForm.hidden = false; newId.focus(); } }, 'New scenario')), newForm, scenarioCards),
          h('section', {}, h('div', { class: 'section-title' }, h('h2', {}, 'Your sessions')), sessionList),
        ),
      ),
    ),
  );
}

// ---------------------------------------------------------------- editor

function mountEditor(scenarioId) {
  const E = { files: null, saved: null, current: '__scenario', confirmDelete: false, alive: true };
  const files = h('nav', { class: 'editor-files', 'aria-label': 'Scenario files' });
  const pathEl = h('span', { class: 'path' });
  const toolbar = h('div', { class: 'editor-toolbar' });
  const text = h('textarea', { class: 'editor-text', id: 'editor-text', spellcheck: 'false', oninput: onEdit });
  const status = h('div', { class: 'editor-status', 'aria-live': 'polite' });
  const help = h(
    'aside',
    { class: 'editor-help' },
    h('h3', {}, 'How to write cards'),
    h('p', {}, 'A card is plain markdown: settings at the top, sections below. The character sees the whole card; the consultant sees only the “Public” section.'),
    h('h4', {}, 'Card settings'),
    h('pre', {}, 'name: Anna Wrona\nrole: Sales Director\nside: client   (or: team)\ncolor: #b45309\nstart_support: 1   (-5…5)\nrate: 1500   (team only: PLN per working day)'),
    h('p', {}, 'Sections: ## Public, ## Personality and style, ## Hidden goals, ## Secrets, ## Relationships, ## What convinces you, ## Red lines, ## Calendar, ## Random meetings (a pool of titles), ## Acceptance expectations (used when this person accepts a milestone).'),
    h('h4', {}, 'Secrets'),
    h('p', {}, 'One secret per line, with an id in brackets and a condition for revealing it. Support is a hidden score from -5 to 5.'),
    h('pre', {}, '- [promise] She promised the board…\n  Reveals when: 1:1 and support at least 2.'),
    h('h4', {}, 'Scenario'),
    h('pre', {}, '## Brief\n## Goal\n## Shared context\n\n## Starting meetings\n- kickoff | Kick-off | anna, marek\n\n## Opening messages\n- kickoff | anna | Good morning…\n- team | ola | Hi!'),
    h('p', {}, 'The “team” channel is created automatically from the characters with “side: team”. After every client meeting someone from the team comments on it.'),
    h('h4', {}, 'Calendar'),
    h('pre', {}, '## Calendar\n- mon-fri 9-12 | Warehouse migration\n- tue,thu 14-16 | IT committee\n- d3 9-17 | Training\n- d6 16-17 | Dinner with DataPro | private'),
    h('p', {}, 'Days: mon…fri, a range (mon-fri), a list (tue,thu), daily, or specific working days (d3, d9-d10). The consultant sees a “private” entry as “Busy”. The titles of other entries are visible, so they are a good place for hints.'),
    h('h4', {}, 'Time in the scenario'),
    h('pre', {}, 'working_days: 10\nstart_date: 1\nstart: d1 12:00\n\n## Starting meetings\n- kickoff | Kick-off | anna, marek | d1 12:00'),
    h('p', {}, 'start_date is the day of the month of day 1, which is a Monday.'),
    h('h4', {}, 'Project'),
    h('pre', {}, 'starting_budget: 25000\ndaily_points: 8\nmeeting_cost: 3\ntalk_cost: 2\nseed: 42\n\n## Tasks\n- kpi | KPI definitions | 16h | bartek | inventory | Description\n\n## Milestones\n- kpi-ok | KPI list accepted | 12000 | marek | kpi\n\n## Problems\n- versions | kpi | 0.6 | What happened\n  - Ask Marek | talk marek\n  - Pick one yourself | time +6h, quality -1\n\n## Client data\nThe truth about the files.\n\n## Backstage meetings\n- anna, marek | Budget sync | 0.3'),
    h('p', {}, 'Effects: time +6h, quality -1, cost 2500, trust marek +1, talk marek (the task waits until you talk to that person). The team sees only what the files show, not the whole “Client data” section.'),
    h('p', {}, 'Changes apply to new sessions. Running sessions keep their own copy of the cards.'),
  );
  fill($app, h('div', { class: 'editor' }, files, h('section', { class: 'editor-main' }, toolbar, text, status), help));
  fill($nav, h('span', { class: 'crumb' }, 'Card editor'), h('a', { class: 'btn ghost small', href: '#/' }, 'Back'));

  const dirty = () => {
    const out = [];
    if (E.files.scenario !== E.saved.scenario) out.push('__scenario');
    for (const id of Object.keys(E.files.agents)) if (E.files.agents[id] !== E.saved.agents[id]) out.push(id);
    return out;
  };
  const warnLeave = (e) => {
    if (E.files && dirty().length) e.preventDefault();
  };
  window.addEventListener('beforeunload', warnLeave);

  function currentText() {
    return E.current === '__scenario' ? E.files.scenario : E.files.agents[E.current];
  }
  function onEdit() {
    if (E.current === '__scenario') E.files.scenario = text.value;
    else E.files.agents[E.current] = text.value;
    renderFiles();
  }
  function select(key) {
    E.current = key;
    E.confirmDelete = false;
    text.value = currentText();
    renderFiles();
    renderToolbar();
  }

  function renderFiles() {
    const d = new Set(dirty());
    const nameOf = (src, fallback) => (src.match(/^name:\s*(.+)$/m)?.[1] || fallback).trim();
    const colorOf = (src) => src.match(/^color:\s*(#[0-9a-fA-F]{3,8})/m)?.[1];
    const item = (key, label, sub, avatar) =>
      h('button', { class: `file-btn ${E.current === key ? 'on' : ''}`, onclick: () => select(key) }, avatar, h('span', { class: 'who' }, h('b', {}, label), h('span', {}, sub)), d.has(key) ? h('span', { class: 'dirty', title: 'Unsaved changes' }) : null);
    fill(files, 
      h('span', { class: 'label' }, 'Scenario'),
      item('__scenario', 'Scenario description', 'scenario.md', h('span', { class: 'avatar sm system' }, '§')),
      h('span', { class: 'label', style: 'margin-top:12px' }, 'Characters (agent folders)'),
      Object.keys(E.files.agents)
        .sort()
        .map((id) => {
          const src = E.files.agents[id];
          return item(id, nameOf(src, id), `agents/${id}/card.md`, avatarEl({ name: nameOf(src, id), color: colorOf(src) }, 'sm'));
        }),
      addAgentForm(),
    );
  }

  let agentForm = null;
  function addAgentForm() {
    if (!agentForm) {
      const id = h('input', { class: 'input', id: 'agent-id', placeholder: 'id, e.g. ewa' });
      const name = h('input', { class: 'input', id: 'agent-name', placeholder: 'Full name' });
      const side = h('select', { class: 'input', id: 'agent-side' }, h('option', { value: 'client' }, 'client side'), h('option', { value: 'team' }, 'your team'));
      const err = h('p', { class: 'error-note', hidden: true });
      const form = h(
        'form',
        {
          class: 'inline-form',
          hidden: true,
          onsubmit: async (e) => {
            e.preventDefault();
            try {
              const res = await api('POST', `/api/scenarios/${scenarioId}/agents`, { id: id.value.trim(), name: name.value.trim(), side: side.value });
              const fresh = await api('GET', `/api/scenarios/${scenarioId}/files`);
              E.files.agents[res.id] = fresh.agents[res.id];
              E.saved.agents[res.id] = fresh.agents[res.id];
              form.reset();
              form.hidden = true;
              select(res.id);
            } catch (x) {
              err.textContent = x.message;
              err.hidden = false;
            }
          },
        },
        id,
        name,
        side,
        err,
        h('div', { class: 'actions' }, h('button', { class: 'btn primary small', type: 'submit' }, 'Add'), h('button', { class: 'btn ghost small', type: 'button', onclick: () => (form.hidden = true) }, 'Cancel')),
      );
      const open = h('button', { class: 'btn small', style: 'margin-top:8px', onclick: () => { form.hidden = false; id.focus(); } }, 'Add character');
      agentForm = h('div', {}, open, form);
    }
    return agentForm;
  }

  function renderToolbar() {
    const isAgent = E.current !== '__scenario';
    pathEl.textContent = isAgent ? `scenarios/${scenarioId}/agents/${E.current}/card.md` : `scenarios/${scenarioId}/scenario.md`;
    const del = !isAgent
      ? null
      : E.confirmDelete
        ? h('span', { class: 'confirm' }, 'Delete this character and its folder?', h('button', { class: 'btn danger small', onclick: removeAgent }, 'Delete'), h('button', { class: 'btn ghost small', onclick: () => { E.confirmDelete = false; renderToolbar(); } }, 'Cancel'))
        : h('button', { class: 'btn danger small', onclick: () => { E.confirmDelete = true; renderToolbar(); } }, 'Delete character');
    fill(toolbar, pathEl, del, h('button', { class: 'btn primary small', onclick: save }, 'Save changes'));
  }

  async function save() {
    const changed = dirty();
    if (!changed.length) {
      status.textContent = 'Nothing to save.';
      return;
    }
    const body = { agents: {} };
    for (const key of changed) {
      if (key === '__scenario') body.scenario = E.files.scenario;
      else body.agents[key] = E.files.agents[key];
    }
    try {
      const { warnings } = await api('PUT', `/api/scenarios/${scenarioId}/files`, body);
      E.saved = structuredClone(E.files);
      renderFiles();
      fill(status, warnings.length ? h('span', { class: 'error-note' }, `Saved, but check: ${warnings.join(' · ')}`) : h('span', {}, `Saved at ${new Date().toLocaleTimeString('en-GB')}.`));
    } catch (e) {
      fill(status, h('span', { class: 'error-note' }, e.message));
    }
  }

  async function removeAgent() {
    const id = E.current;
    try {
      await api('DELETE', `/api/scenarios/${scenarioId}/agents/${id}`);
      delete E.files.agents[id];
      delete E.saved.agents[id];
      select('__scenario');
      status.textContent = `Deleted character “${id}”.`;
    } catch (e) {
      fill(status, h('span', { class: 'error-note' }, e.message));
    }
  }

  api('GET', `/api/scenarios/${scenarioId}/files`)
    .then((data) => {
      if (!E.alive) return;
      E.files = data;
      E.saved = structuredClone(data);
      select('__scenario');
    })
    .catch((e) => fill(status, h('span', { class: 'error-note' }, e.message)));

  return () => {
    E.alive = false;
    window.removeEventListener('beforeunload', warnLeave);
  };
}

// ---------------------------------------------------------------- session

function mountSession(sid, sub) {
  const S = {
    data: null,
    channelId: sub === 'project' ? PROJECT : null,
    pendingChannel: null,
    charId: null,
    trainer: store.get('trainer', false),
    seen: {},
    drafts: {},
    keys: {},
    alive: true,
    timer: null,
    inflight: false,
    again: false,
    confirmEnd: false,
    autoDebrief: false,
    briefShown: false,
    meetingForm: null,
    advanceOpen: false,
    projectUi: { assign: null, show: {} },
    briefs: {},
    flash: null,
    error: null,
  };
  const url = (p = '') => `/api/sessions/${encodeURIComponent(sid)}${p}`;

  // For humans: the fixed skeleton: channel rail | conversation | dossier. Parts are re-rendered only when their data changes.
  const rail = h('nav', { class: 'rail', 'aria-label': 'Channels' });
  const head = h('div', { class: 'chat-head' });
  const banner = h('div', { class: 'banner', hidden: true, role: 'status' });
  const msgs = h('div', { class: 'messages', 'aria-live': 'polite' });
  const debriefPane = h('div', { class: 'debrief', hidden: true });
  const projectPane = h('div', { class: 'proj', hidden: true });
  const typing = h('div', { class: 'typing' });
  const input = h('textarea', { id: 'msg-input', rows: '1', placeholder: 'Write a message…', onkeydown: onKey, oninput: autosize });
  const sendBtn = h('button', { class: 'btn primary', type: 'submit' }, 'Send');
  const contBtn = h('button', { class: 'btn', type: 'button', title: 'The characters keep talking without you', onclick: continueTalk }, 'Let them talk');
  const hint = h('div', { class: 'hint' });
  const composer = h('form', { class: 'composer', onsubmit: send, 'data-tour': 'composer' }, input, h('div', { class: 'composer-actions' }, contBtn, sendBtn), hint);
  const chat = h('section', { class: 'chat' }, head, banner, msgs, debriefPane, projectPane, typing, composer);
  const dossier = h('aside', { class: 'dossier', 'aria-label': 'Person card', 'data-tour': 'dossier' });
  const root = h('div', { class: 'session' }, rail, chat, dossier);
  const briefDialog = h('dialog', { 'aria-label': 'Brief' });
  fill($app, root, briefDialog);
  fill($nav, h('span', { class: 'crumb' }, 'Loading session…'));

  const charById = (id) => S.data.characters.find((c) => c.id === id);
  const channel = (id) => S.data.channels.find((c) => c.id === id);
  const heard = (ch) => ch.messages.filter((m) => m.author !== 'consultant').length;
  const changed = (part, key) => (S.keys[part] === key ? false : ((S.keys[part] = key), true));

  // For humans: the interface tour's steps, using this scenario's numbers. Steps whose element is not on screen are skipped.
  const tour = createTour(() => {
    const d = S.data;
    if (!d) return [];
    const pr = d.project;
    const cash = pr.enabled ? ` Next to them is the project’s cash: your team costs ${money(pr.burnPerDay)} per working day, and below zero you lose.` : '';
    return [
      { title: 'A quick tour', text: 'This shows where everything is on the session screen. Use the buttons or the arrow keys; Esc closes the tour. “Brief” and “Tour” in the top bar bring these back any time.' },
      { target: 'clock', title: 'Game clock', text: `Time moves only when you act: a chat message takes 10 minutes, a turn in a meeting about 7. The board meets ${d.time.deadlineLabel}; that is your deadline.` },
      { target: 'stats', title: 'Points and money', text: `Activity points for today: a meeting costs ${pr.costMeeting} pts, a face-to-face talk or an acceptance request ${pr.costTalk} pts. At zero your day ends; unused points carry over to tomorrow.${cash}` },
      { target: 'advance', title: 'Advance time', text: 'Jump an hour, to the end of the day or to your next meeting. While time passes, people answer, meetings start and end, and the team works on its tasks.' },
      { target: 'project', title: 'Project', text: 'Ask the team for estimates, assign tasks with a brief, decide when the team hits a problem, and ask the client to accept milestones. The client pays only for accepted milestones. A badge here means a decision is waiting.' },
      { target: 'meetings', title: 'Meetings', text: '“Book a meeting” finds hours when everyone is free. In a meeting you get 8 turns. Don’t skip one: people who wait for you lose trust.' },
      { target: 'team', title: 'Your team', text: 'Your developers talk here. They push back on promises, comment after client meetings, and report problems and finished work.' },
      { target: 'dms', title: '1:1 chat', text: 'Private messages. A busy person answers later; “replies after 13:00” tells you when. People say in private what they won’t say in a meeting.' },
      { target: 'composer', title: 'Writing', text: 'Type here and press Enter (Shift+Enter for a new line). In a meeting, “Let them talk” lets the characters carry on without you.' },
      { target: 'dossier', title: 'Person card', text: 'What you officially know about the selected person, their calendar (entry titles can be hints) and your private notes. Click a face at the top to switch people.' },
      { target: 'trainer', title: 'Trainer mode', text: 'Shows the hidden support, secrets and thoughts. It is for testing a scenario; leave it off when you practise.' },
      { target: 'end', title: 'End session', text: 'When you are done, end the session and the coach scores it: who backs you, which hidden goals you found and what you missed. At the board meeting the session ends by itself.' },
    ];
  }, () => store.set('tourSeen', true));

  async function poll() {
    if (!S.alive) return;
    if (S.inflight) {
      S.again = true;
      return;
    }
    S.inflight = true;
    clearTimeout(S.timer);
    try {
      S.data = await api('GET', url(`?trainer=${S.trainer ? 1 : 0}`));
      S.error = null;
      if (S.alive) render();
    } catch (e) {
      S.error = e.message;
      if (S.alive && S.data) renderBanner();
      else if (S.alive) fill(msgs, h('p', { class: 'error-note' }, e.message));
    } finally {
      S.inflight = false;
    }
    if (!S.alive) return;
    if (S.again) {
      S.again = false;
      poll();
    } else {
      S.timer = setTimeout(poll, POLL_MS);
    }
  }

  function render() {
    const d = S.data;
    if (d.status === 'done' && !S.autoDebrief) {
      S.autoDebrief = true;
      S.channelId = DEBRIEF;
    }
    if (S.channelId === S.pendingChannel && channel(S.channelId)) S.pendingChannel = null;
    if (!S.channelId || (!isView(S.channelId) && !channel(S.channelId) && S.channelId !== S.pendingChannel)) {
      S.channelId = (d.channels.find((c) => c.type === 'meeting') || d.channels[0]).id;
    }
    const ch = channel(S.channelId);
    if (ch) S.seen[ch.id] = heard(ch);
    renderNav();
    renderRail();
    renderBanner();
    renderChat();
    renderDossier();
    if (!S.briefShown) {
      S.briefShown = true;
      const started = d.channels.some((c) => c.messages.some((m) => m.author === 'consultant'));
      if (!started && d.status === 'active') {
        openBrief();
        // For humans: the very first time, the interface tour follows the brief.
        if (!store.get('tourSeen', false)) briefDialog.addEventListener('close', () => tour.start(), { once: true });
      }
    }
  }

  function renderNav() {
    const d = S.data;
    const t = d.time;
    const nextMeeting = d.channels.filter((c) => c.type === 'meeting' && c.status === 'scheduled').sort((a, b) => a.start - b.start)[0];
    const pr = d.project;
    if (!changed('nav', [d.status, S.trainer, S.confirmEnd, t.clock, S.advanceOpen, nextMeeting?.id, pr.points, pr.cash].join('|'))) return;
    const clock = h(
      'span',
      { class: 'clock', title: t.long, 'data-tour': 'clock' },
      h('b', {}, t.label),
      h('span', {}, `day ${Math.min(t.day, t.days)} of ${t.days} · board ${t.deadlineLabel}`),
    );
    const stats = h(
      'span',
      { class: 'stat-pills', 'data-tour': 'stats' },
      h('span', { class: `pill-stat ${pr.points <= 0 ? 'low' : ''}`, title: `Activity points for today (daily pool ${pr.pointsDaily}). A meeting costs ${pr.costMeeting} pts, a face-to-face talk ${pr.costTalk} pts. When they run out, your day ends.` }, h('b', {}, `${pr.points}`), ' pts'),
      pr.enabled ? h('span', { class: `pill-stat ${pr.runwayDays != null && pr.runwayDays < 2 ? 'low' : ''}`, title: `Burn: ${money(pr.burnPerDay)} per day` }, h('b', {}, money(pr.cash))) : null,
    );
    const parts = [h('span', { class: 'crumb' }, `${d.scenarioTitle} · ${d.consultantName}`), clock, stats];
    if (d.status === 'active') parts.push(advanceControl(nextMeeting));
    parts.push(h('button', { class: 'btn ghost small', onclick: openBrief }, 'Brief'));
    parts.push(h('button', { class: 'btn ghost small', title: 'A step-by-step tour of this screen', onclick: () => tour.start() }, 'Tour'));
    if (d.status !== 'done') {
      parts.push(
        h(
          'label',
          { class: 'toggle', title: 'Shows the characters’ hidden support, secrets and thoughts. For testing a scenario.', 'data-tour': 'trainer' },
          h('input', {
            type: 'checkbox',
            id: 'trainer-toggle',
            checked: S.trainer,
            onchange: (e) => {
              S.trainer = e.target.checked;
              store.set('trainer', S.trainer);
              S.keys = {};
              poll();
            },
          }),
          'Trainer mode',
        ),
      );
    }
    if (d.status === 'active') {
      parts.push(
        S.confirmEnd
          ? h(
              'span',
              { class: 'confirm' },
              'End now? The coach will score your conversations and the characters will stop replying.',
              h('button', { class: 'btn primary small', onclick: endSession }, 'End and score'),
              h('button', { class: 'btn ghost small', onclick: () => { S.confirmEnd = false; renderNav(); } }, 'Cancel'),
            )
          : h('button', { class: 'btn small', 'data-tour': 'end', onclick: () => { S.confirmEnd = true; renderNav(); } }, 'End session'),
      );
    } else if (d.status === 'debriefing') {
      parts.push(h('span', { class: 'pill active' }, 'Coach is scoring…'));
    } else {
      parts.push(h('span', { class: 'pill done' }, 'Finished'));
    }
    parts.push(h('a', { class: 'btn ghost small', href: '#/' }, 'All sessions'));
    fill($nav, ...parts);
  }

  // For humans: "move time" menu; warns when a jump would make you miss a meeting or reach the board meeting.
  function advanceControl(nextMeeting) {
    const t = S.data.time;
    const toggle = h(
      'button',
      { class: 'btn small', 'aria-expanded': S.advanceOpen ? 'true' : 'false', 'data-tour': 'advance', onclick: () => { S.advanceOpen = !S.advanceOpen; renderNav(); } },
      'Advance time ▸',
    );
    if (!S.advanceOpen) return toggle;
    const missed = (target) => S.data.channels.filter((c) => c.type === 'meeting' && c.status !== 'done' && c.end <= target).map((c) => c.title);
    const option = (label, mode, target, note) => {
      const skip = target != null ? missed(target) : [];
      return h(
        'button',
        { class: 'menu-item', role: 'menuitem', onclick: () => advance(mode) },
        h('b', {}, label),
        note ? h('span', {}, note) : null,
        skip.length ? h('span', { class: 'warn' }, `You’ll miss: ${skip.join(', ')}`) : null,
      );
    };
    const lastDay = t.day >= t.days;
    return h(
      'div',
      { class: 'advance' },
      toggle,
      h(
        'div',
        { class: 'menu', role: 'menu' },
        option('One hour', 'hour', t.clock + 60),
        option(
          lastDay ? 'To the board meeting' : 'End the day',
          'tomorrow',
          t.day * 1440 + 540,
          lastDay ? 'This ends the session.' : `Tomorrow 9:00. You carry over ${Math.min(S.data.project.points, S.data.project.pointsDaily)} pts.`,
        ),
        nextMeeting ? option(`To the meeting “${nextMeeting.title}”`, 'next-meeting', null, nextMeeting.startLabel) : null,
      ),
    );
  }

  async function advance(mode) {
    S.advanceOpen = false;
    S.keys.nav = '';
    try {
      await api('POST', url('/advance'), { mode });
    } catch (err) {
      flash(err.message);
    }
    poll();
  }

  function flash(text) {
    S.flash = { text, until: Date.now() + 8000 };
    renderBanner();
  }

  function renderRail() {
    const d = S.data;
    const openProblems = d.project.problems.filter((p) => p.status === 'open').length;
    const key = [S.channelId, d.status, d.time.clock, JSON.stringify(d.busy), d.channels.map((c) => `${c.id}:${c.status}:${c.messages.length}:${S.seen[c.id] ?? 0}`).join(), !!S.meetingForm, openProblems, d.project.log.length].join('|');
    if (!changed('rail', key)) return;
    const item = (id, label, sub, icon) => {
      const ch = channel(id);
      const unread = ch ? heard(ch) - (S.seen[id] ?? 0) : 0;
      const isTyping = d.busy && d.busy.channel === id && d.busy.who !== 'coach';
      return h(
        'button',
        { class: `chan ${S.channelId === id ? 'on' : ''}`, onclick: () => selectChannel(id), 'aria-current': S.channelId === id ? 'true' : null },
        icon,
        h('span', { class: 'name' }, label, sub ? h('span', { class: 'sub' }, sub) : null),
        isTyping ? h('span', { class: 'typing-dot' }, 'typing…') : unread > 0 && S.channelId !== id ? h('span', { class: 'unread' }, unread) : null,
      );
    };
    const hash = (t) => h('span', { class: 'hash' }, t);
    const meetings = d.channels.filter((c) => c.type === 'meeting').sort((a, b) => a.start - b.start);
    const meetingState = (c) =>
      ({ live: ['●', 'now'], scheduled: ['◷', 'scheduled'], done: c.ghosted ? ['✕', 'missed'] : ['✓', 'held'] })[c.status];
    const replyNote = (p) => {
      if (!p.busy) return p.role;
      const when = p.busy.untilDay === d.time.day ? p.busy.untilLabel : dayName(p.busy.untilDay, d.time.first);
      return `replies after ${when}`;
    };
    const team = d.channels.filter((c) => c.type === 'team');
    const dms = d.channels.filter((c) => c.type === 'dm').sort((a, b) => (charById(a.participants[0]).side === 'client' ? 0 : 1) - (charById(b.participants[0]).side === 'client' ? 0 : 1));
    fill(rail, 
      d.status === 'done' ? h('div', { class: 'rail-group' }, item(DEBRIEF, 'Session summary', 'coach’s score', hash('✓'))) : null,
      d.project.enabled
        ? h(
            'div',
            { class: 'rail-group' },
            h(
              'button',
              { class: `chan ${S.channelId === PROJECT ? 'on' : ''}`, 'data-tour': 'project', onclick: () => selectChannel(PROJECT) },
              hash('▤'),
              h('span', { class: 'name' }, 'Project', h('span', { class: 'sub' }, `${money(d.project.cash)} · ${d.project.tasks.filter((t) => t.status === 'done').length}/${d.project.tasks.length} tasks`)),
              openProblems ? h('span', { class: 'unread warn-badge', title: 'Decisions waiting' }, openProblems) : null,
            ),
          )
        : null,
      h(
        'div',
        { class: 'rail-group', 'data-tour': 'meetings' },
        h('span', { class: 'label' }, 'Meetings'),
        meetings.map((c) => {
          const [icon, word] = meetingState(c);
          return item(c.id, c.title, `${c.startLabel} · ${word}`, hash(icon));
        }),
        d.status === 'active' ? (S.meetingForm || h('button', { class: 'chan', onclick: () => openMeetingForm() }, hash('+'), h('span', { class: 'name muted' }, 'Book a meeting'))) : null,
      ),
      team.length ? h('div', { class: 'rail-group', 'data-tour': 'team' }, h('span', { class: 'label' }, 'Your team'), team.map((c) => item(c.id, c.title, c.participants.map((p) => firstName(charById(p))).join(', '), hash('#')))) : null,
      d.revealed && d.channels.some((c) => c.type === 'backstage')
        ? h(
            'div',
            { class: 'rail-group' },
            h('span', { class: 'label', title: 'Meetings between characters without you. Visible in trainer mode and after the session.' }, 'Backstage'),
            d.channels
              .filter((c) => c.type === 'backstage')
              .sort((a, b) => a.start - b.start)
              .map((c) => item(c.id, c.title, `${c.startLabel} · ${c.participants.map((p) => firstName(charById(p))).join(', ')}`, hash('◌'))),
          )
        : null,
      h(
        'div',
        { class: 'rail-group', 'data-tour': 'dms' },
        h('span', { class: 'label' }, '1:1 chat'),
        dms.map((c) => {
          const p = charById(c.participants[0]);
          return item(c.id, p.name, replyNote(p), avatarEl(p, 'sm'));
        }),
      ),
    );
  }

  // For humans: book a one-hour meeting: tick people, pick one of the common free hours the server finds.
  function openMeetingForm(preselect = []) {
    const title = h('input', { class: 'input', id: 'meeting-title', placeholder: 'Topic, e.g. MVP scope' });
    const boxes = S.data.characters.map((c) => h('input', { type: 'checkbox', value: c.id, checked: preselect.includes(c.id) }));
    const slotsBox = h('div', { class: 'slots', 'aria-live': 'polite' });
    const err = h('p', { class: 'error-note', hidden: true });
    const picked = () => boxes.filter((b) => b.checked).map((b) => b.value);
    const costLabel = h('span', { class: 'label' });
    const updateCost = () => {
      const pr = S.data.project;
      costLabel.textContent = `Book a meeting: 1 hour, ${picked().length === 1 ? pr.costTalk : pr.costMeeting} pts`;
    };
    updateCost();

    async function loadSlots() {
      const ids = picked();
      if (!ids.length) return fill(slotsBox, h('span', { class: 'muted' }, 'Tick who you’re inviting.'));
      fill(slotsBox, h('span', { class: 'muted' }, 'Looking for common free slots…'));
      try {
        const slots = await api('GET', url(`/slots?participants=${ids.map(encodeURIComponent).join(',')}`));
        fill(
          slotsBox,
          slots.length
            ? slots.map((s) => h('button', { type: 'button', class: 'slot', onclick: () => book(s.start) }, s.label))
            : h('span', { class: 'error-note' }, 'There’s no hour before the board meeting when everyone is free. Invite fewer people.'),
        );
      } catch (x) {
        fill(slotsBox, h('span', { class: 'error-note' }, x.message));
      }
    }

    async function book(start) {
      try {
        const ch = await api('POST', url('/channels'), { title: title.value, participants: picked(), start });
        S.meetingForm = null;
        S.pendingChannel = ch.id;
        selectChannel(ch.id);
        poll();
      } catch (x) {
        err.textContent = x.message;
        err.hidden = false;
        loadSlots();
      }
    }

    for (const b of boxes) b.addEventListener('change', () => (updateCost(), loadSlots()));
    S.meetingForm = h(
      'div',
      { class: 'inline-form' },
      costLabel,
      title,
      S.data.characters.map((c, i) => h('label', { class: 'toggle' }, boxes[i], c.name)),
      h('span', { class: 'label' }, 'Free slots'),
      slotsBox,
      err,
      h('div', { class: 'actions' }, h('button', { class: 'btn ghost small', type: 'button', onclick: () => { S.meetingForm = null; S.keys.rail = ''; renderRail(); } }, 'Cancel')),
    );
    S.keys.rail = '';
    renderRail();
    loadSlots();
    title.focus();
  }

  async function meetingAction(channelId, action) {
    try {
      await api('POST', url(`/meetings/${encodeURIComponent(channelId)}/${action}`));
    } catch (err) {
      flash(err.message);
    }
    poll();
  }

  function renderBanner() {
    const d = S.data;
    let text = null;
    let error = false;
    if (S.error) [text, error] = [`No connection to the server: ${S.error}. Still trying.`, true];
    else if (S.flash && S.flash.until > Date.now()) [text, error] = [S.flash.text, true];
    else if (d.debriefError) [text, error] = [`The coach couldn’t prepare the score (${d.debriefError}). Try ending the session again.`, true];
    else if (d.status === 'debriefing') text = 'The coach is reading all the conversations together with the hidden cards and preparing the score. This usually takes 1–2 minutes.';
    banner.hidden = !text;
    banner.className = `banner ${error ? 'error' : ''}`;
    banner.textContent = text || '';
  }

  function renderChat() {
    const d = S.data;
    if (S.channelId === DEBRIEF) {
      if (!changed('chat', `debrief|${d.debrief?.createdAt}`)) return;
      fill(head, h('h2', {}, 'Session summary'), h('span', { class: 'desc' }, 'The coach’s score and the revealed character cards'));
      fill(debriefPane, ...renderDebrief(d.debrief));
      [msgs.hidden, typing.hidden, composer.hidden, debriefPane.hidden, projectPane.hidden] = [true, true, true, false, true];
      return;
    }
    if (S.channelId === PROJECT) {
      [msgs.hidden, typing.hidden, composer.hidden, debriefPane.hidden, projectPane.hidden] = [true, true, true, true, false];
      if (projectPane.contains(document.activeElement) && document.activeElement.tagName === 'TEXTAREA') return;
      if (!changed('chat', `project|${JSON.stringify(d.project)}|${JSON.stringify(S.projectUi)}|${d.status}|${d.revealed}`)) return;
      fill(head, h('div', {}, h('h2', {}, 'Project'), h('div', { class: 'desc' }, 'Budget, team tasks, decisions and client acceptance')));
      fill(projectPane, ...renderProject());
      return;
    }
    projectPane.hidden = true;
    const ch = channel(S.channelId);
    if (!ch) return;
    const people = ch.participants.map(charById);
    const key = [ch.id, ch.status, ch.messages.length, ch.messages.at(-1)?.id, d.revealed, JSON.stringify(d.busy), d.queued, d.status, d.time.clock, people.map((p) => p.busy?.until).join()].join('|');
    const switched = S.keys.chatChannel !== ch.id;
    if (!changed('chat', key)) return;
    S.keys.chatChannel = ch.id;
    [msgs.hidden, typing.hidden, debriefPane.hidden] = [false, false, true];
    const isMeeting = ch.type === 'meeting';
    const myLines = ch.messages.filter((m) => m.author === 'consultant').length;
    composer.hidden = d.status !== 'active' || (isMeeting && ch.status !== 'live') || ch.type === 'backstage';
    contBtn.hidden = !(isMeeting && ch.status === 'live' && ch.participants.length > 1);
    input.placeholder = ch.type === 'dm' ? `Write to ${firstName(people[0])}…` : isMeeting ? 'Say something in the meeting…' : `Write in “${ch.title}”…`;
    hint.textContent = isMeeting
      ? `The meeting runs until ${ch.endLabel}. You have ${Math.max(0, 8 - myLines)} of 8 turns left; each takes about 7 minutes.`
      : 'Each chat message takes you 10 minutes. Busy people reply when they find a moment. Enter sends, Shift+Enter adds a new line.';

    const meetingWord = { live: 'now', scheduled: 'scheduled', done: ch.ghosted ? 'missed' : 'held' }[ch.status];
    const desc = isMeeting
      ? `${ch.participants.length === 1 ? 'Face-to-face talk' : 'Meeting'} · ${ch.startLabel}–${ch.endLabel} · ${meetingWord}`
      : {
          dm: '1:1 chat. Nobody else sees it.',
          team: 'Your team’s chat. The client doesn’t see it.',
          backstage: `Meeting without you · ${ch.startLabel}–${ch.endLabel}. The consultant doesn’t see it; this is the trainer’s view.`,
        }[ch.type];
    const title = ch.type === 'dm' ? people[0].name : ch.title;
    const action =
      d.status !== 'active' || !isMeeting
        ? null
        : ch.status === 'scheduled'
          ? h('button', { class: 'btn primary small', onclick: () => meetingAction(ch.id, 'join') }, `Go to the meeting (${ch.startLabel})`)
          : ch.status === 'live'
            ? h('button', { class: 'btn small', onclick: () => meetingAction(ch.id, 'end') }, 'End meeting')
            : null;
    fill(
      head,
      h('div', {}, h('h2', {}, title), h('div', { class: 'desc' }, desc)),
      action,
      h('div', { class: 'faces' }, people.map((p) => h('button', { title: `Card: ${p.name}`, onclick: () => showCard(p.id) }, avatarEl(p)))),
      h('button', { class: 'btn small narrow-only', onclick: () => root.classList.toggle('show-dossier') }, 'Card'),
    );

    const nearBottom = msgs.scrollHeight - msgs.scrollTop - msgs.clientHeight < 120;
    fill(msgs, ...(ch.messages.length ? ch.messages.map(renderMsg) : [h('p', { class: 'muted' }, ch.type === 'dm' ? `This is a private chat with ${charById(ch.participants[0]).name}. Start whenever you like.` : 'Nobody has written anything yet. Start the conversation.')]));
    if (switched || nearBottom) msgs.scrollTop = msgs.scrollHeight;

    // For humans: the line under the chat: who is typing, or why nobody answers yet.
    const b = d.busy;
    const waitingHere = ch.messages.at(-1)?.author === 'consultant';
    const allBusy = !isMeeting && ch.type !== 'backstage' && people.every((p) => p.busy);
    if (b && b.channel === ch.id) {
      fill(typing, b.who === 'director' ? 'Someone is about to answer' : `${charById(b.who)?.name ?? b.who} is typing`, h('span', { class: 'dots' }));
    } else if (waitingHere && d.queued > 0) {
      fill(typing, 'The clock is running; replies are on their way', h('span', { class: 'dots' }));
    } else if (isMeeting && ch.status === 'scheduled' && d.status === 'active') {
      fill(typing, `The meeting starts ${ch.startLabel}. “Go to the meeting” moves the clock to its start.`);
    } else if (isMeeting && ch.status === 'done') {
      fill(typing, ch.ghosted ? 'You missed this meeting.' : 'The meeting is over. This is its transcript.');
    } else if (allBusy && d.status === 'active') {
      const p = people[0];
      const when = p.busy.untilDay === d.time.day ? p.busy.untilLabel : dayName(p.busy.untilDay, d.time.first);
      fill(typing, ch.type === 'dm' ? `${p.name}: ${p.busy.title}. Replies after ${when}.` : `Everyone is busy. Someone will reply after ${when}.`);
    } else {
      fill(typing);
    }
  }

  function renderMsg(m) {
    const d = S.data;
    if (m.author === 'narrator') {
      return h('div', { class: 'msg system narrator' }, h('span', { class: 'avatar system' }, '◌'), h('div', { class: 'body' }, h('div', { class: 'meta' }, h('b', {}, 'How the talk went'), m.gt != null ? h('time', {}, gtLabel(m.gt, d.time.first)) : null), h('div', { class: 'text' }, m.text), (m.deltas || []).some((x) => x.delta) ? h('div', { class: 'hidden-meta' }, m.deltas.filter((x) => x.delta).map((x) => h('span', { class: `chip ${x.delta > 0 ? 'up' : 'down'}` }, `${firstName(charById(x.id))}: support ${sign(x.delta)}`))) : null));
    }
    if (m.author === 'system') {
      return h('div', { class: 'msg system' }, h('span', { class: 'avatar system' }, '!'), h('div', { class: 'body' }, h('div', { class: 'text' }, m.text)));
    }
    const me = m.author === 'consultant';
    const c = me ? null : charById(m.author);
    const hidden =
      d.revealed && !me && (m.thought || m.supportDelta || m.revealed?.length)
        ? h(
            'div',
            { class: 'hidden-meta' },
            m.supportDelta ? h('span', { class: `chip ${m.supportDelta > 0 ? 'up' : 'down'}` }, `support ${sign(m.supportDelta)}`) : null,
            (m.revealed || []).map((id) => h('span', { class: 'chip secret' }, `reveals: ${id}`)),
            m.thought ? h('span', { class: 'thought' }, `thinks: ${m.thought}`) : null,
          )
        : null;
    return h(
      'div',
      { class: `msg ${me ? 'me' : ''}` },
      me ? h('span', { class: 'avatar me' }, initials(d.consultantName)) : avatarEl(c),
      h(
        'div',
        { class: 'body' },
        h('div', { class: 'meta' }, h('b', {}, me ? `${d.consultantName} (you)` : c?.name ?? m.author), c ? h('span', { class: 'role' }, c.role) : null, h('time', { title: `Real time: ${fmtTime(m.ts)}` }, m.gt != null ? gtLabel(m.gt, d.time.first) : fmtTime(m.ts))),
        h('div', { class: 'text' }, m.text),
        hidden,
      ),
    );
  }

  function showCard(id) {
    S.charId = id;
    S.keys.side = '';
    renderDossier();
    root.classList.add('show-dossier');
  }

  // For humans: the dossier: what the consultant knows about the selected person, their own notes, and (trainer/after) the hidden card.
  function renderDossier() {
    const d = S.data;
    const ch = isView(S.channelId) ? null : channel(S.channelId);
    const people = ch ? ch.participants : d.characters.map((c) => c.id);
    if (!S.charId || !people.includes(S.charId)) S.charId = people[0];
    const c = charById(S.charId);
    if (!c) return;
    const key = [S.charId, people.join(), d.revealed, c.support, (c.secrets || []).filter((s) => s.revealed).length, d.status, d.time.clock, c.calendar.length, S.calDay].join('|');
    if (document.activeElement?.id === 'notes-input' && S.keys.sideChar === S.charId) return;
    if (!changed('side', key)) return;
    S.keys.sideChar = S.charId;

    const notes = h('textarea', { class: 'input', id: 'notes-input', value: d.notes[c.id] || '', placeholder: 'What you know, what you suspect, whose side they’re on…', oninput: onNotes });
    const saved = h('div', { class: 'saved', 'aria-live': 'polite' });
    let timer = null;
    function onNotes() {
      d.notes[c.id] = notes.value;
      clearTimeout(timer);
      saved.textContent = '';
      timer = setTimeout(async () => {
        try {
          await api('PUT', url('/notes'), { charId: c.id, text: notes.value });
          saved.textContent = 'Saved';
        } catch (e) {
          saved.textContent = `Not saved: ${e.message}`;
        }
      }, 700);
    }

    fill(dossier, 
      h('span', { class: 'label' }, ch ? (ch.type === 'dm' ? 'Talking to' : 'Present') : 'Characters'),
      h('div', { class: 'dossier-people' }, people.map((id) => h('button', { class: id === S.charId ? 'on' : '', onclick: () => showCard(id) }, avatarEl(charById(id), 'sm'), firstName(charById(id))))),
      h('div', { class: 'dossier-head' }, avatarEl(c, 'lg'), h('div', {}, h('h3', {}, c.name), h('p', {}, `${c.role} · ${c.side === 'team' ? 'your team' : 'client'}`))),
      h('div', { class: 'field' }, h('span', { class: 'label' }, 'What you know about this person'), h('div', { class: 'public' }, c.publicInfo || '—')),
      d.status === 'active'
        ? h(
            'div',
            { class: 'actions' },
            ch?.type === 'dm' && ch.participants[0] === c.id ? null : h('button', { class: 'btn small', onclick: () => selectChannel(`dm-${c.id}`) }, '1:1 chat'),
            h('button', { class: 'btn small', onclick: () => openMeetingForm([c.id]) }, 'Book a meeting'),
          )
        : null,
      calendarView(c),
      h('div', { class: 'field' }, h('label', { class: 'label', for: 'notes-input' }, 'Your notes'), notes, saved),
      d.revealed ? hiddenBox(c, d.status === 'done') : null,
    );
  }

  // For humans: this person's calendar for today and the next working days, 9:00–17:00 bars, plus what they do right now.
  function calendarView(c) {
    const t = S.data.time;
    const lastDay = Math.min(t.days, t.day + 4);
    const listDay = S.calDay >= t.day && S.calDay <= lastDay ? S.calDay : Math.min(t.day, t.days);
    const rows = [];
    for (let day = Math.min(t.day, t.days); day <= lastDay; day++) {
      const blocks = c.calendar.filter((b) => b.day === day);
      rows.push(
        h(
          'button',
          {
            type: 'button',
            class: `cal-row ${day === t.day ? 'today' : ''} ${day === listDay ? 'picked' : ''}`,
            title: 'Show this day’s entries',
            onclick: () => {
              S.calDay = day;
              S.keys.side = '';
              renderDossier();
            },
          },
          h('span', { class: 'cal-day' }, dayName(day, t.first)),
          h(
            'div',
            { class: 'cal-bar' },
            blocks.map((b) =>
              h(
                'span',
                { class: `cal-block ${b.withYou ? 'you' : ''} ${b.private || b.title === 'Busy' ? 'private' : ''}`, style: `left:${dayPct(b.from)}%;width:${dayPct(b.to) - dayPct(b.from)}%`, title: `${hhmm(b.from)}–${hhmm(b.to)} ${b.title}` },
                b.title,
              ),
            ),
            day === t.day ? h('span', { class: 'cal-now', style: `left:${dayPct(t.clock % 1440)}%` }) : null,
          ),
        ),
      );
    }
    const listed = c.calendar.filter((b) => b.day === listDay).sort((a, b) => a.from - b.from);
    const now = c.busy ? `Now: ${c.busy.title}, until ${c.busy.untilDay === t.day ? c.busy.untilLabel : dayName(c.busy.untilDay, t.first)}` : 'Now: has a free moment';
    return h(
      'div',
      { class: 'field' },
      h('span', { class: 'label' }, 'Calendar'),
      h('div', { class: `cal-now-text ${c.busy ? 'busy' : 'free'}` }, now),
      h('div', { class: 'cal' }, h('div', { class: 'cal-scale' }, h('span', {}, '9:00'), h('span', {}, '13:00'), h('span', {}, '17:00')), rows),
      h(
        'ul',
        { class: 'cal-list', 'aria-label': `Entries: ${dayName(listDay, t.first)}` },
        h('li', { class: 'cal-list-day' }, dayName(listDay, t.first)),
        listed.length ? listed.map((b) => h('li', {}, h('b', {}, `${hhmm(b.from)}–${hhmm(b.to)} `), b.title)) : h('li', {}, 'Free all day.'),
      ),
    );
  }

  function hiddenBox(c, afterSession) {
    return h(
      'div',
      { class: 'hidden-box' },
      h('span', { class: 'label' }, afterSession ? 'Revealed after the session' : 'Hidden (trainer mode)'),
      h('div', { class: 'field' }, h('span', { class: 'label' }, 'Support for you'), h('div', { class: 'meter-row' }, meter(c.support, c.supportHistory?.[0]), h('span', { class: 'num' }, sign(c.support))), h('span', { class: 'muted', style: 'font-size:12px' }, `History: ${(c.supportHistory || []).map(sign).join(' → ')}`)),
      c.secrets?.length
        ? h('div', { class: 'field' }, h('span', { class: 'label' }, 'Secrets'), h('ul', { class: 'secret-list' }, c.secrets.map((s) => h('li', { class: s.revealed ? 'done' : '' }, h('span', { class: 'mark' }, s.revealed ? '✓' : '·'), h('span', {}, h('b', {}, `[${s.id}] `), s.text)))))
        : null,
      h('details', { class: 'card-body' }, h('summary', {}, 'Full character card'), h('pre', {}, c.body)),
    );
  }

  // For humans: the "Project" view: money and points, open decisions, milestones, tasks, the team, the log and the ledger.
  function renderProject() {
    const d = S.data;
    const pr = d.project;
    const ui = S.projectUi;
    const active = d.status === 'active';
    const redraw = () => {
      S.keys.chat = '';
      renderChat();
    };
    // Effects shown before a decision: time, money and who you must talk to; quality only as a risk, trust not at all.
    const effectChips = (e) => [
      e.hours ? h('span', { class: 'chip' }, `+${e.hours} h of work`) : null,
      e.cost ? h('span', { class: 'chip down' }, `cost ${money(e.cost)}`) : null,
      e.quality < 0 ? h('span', { class: 'chip secret' }, 'risk to quality') : null,
      e.talk ? h('span', { class: 'chip' }, `needs a talk with ${firstName(charById(e.talk))}`) : null,
    ];
    const tile = (label, value, note, cls = '') => h('div', { class: `tile ${cls}` }, h('span', { class: 'label' }, label), h('b', {}, value), note ? h('span', { class: 'muted' }, note) : null);
    const accepted = pr.milestones.filter((m) => m.status === 'accepted');

    const summary = h(
      'div',
      { class: 'tiles' },
      tile('Budget', money(pr.cash), `at start ${money(pr.startCash)}`, pr.runwayDays != null && pr.runwayDays < 2 ? 'low' : ''),
      tile('Team cost', `${money(pr.burnPerDay)} / day`, pr.runwayDays != null ? `lasts about ${pr.runwayDays} days` : null),
      tile('Accepted', `${accepted.length} of ${pr.milestones.length}`, `client paid ${money(accepted.reduce((sum, m) => sum + m.amount, 0))}`),
      tile('Points today', String(pr.points), `${pr.pointsDaily} per day`, pr.points <= 0 ? 'low' : ''),
    );
    const outcome = pr.outcome
      ? h('div', { class: `banner ${pr.outcome.result === 'success' ? '' : 'error'}` }, `${pr.outcome.text} Cash at the end: ${money(pr.outcome.cash)}, project result: ${money(pr.outcome.profit)}.`)
      : null;

    const open = pr.problems.filter((p) => p.status === 'open');
    const decisions = open.length
      ? h(
          'section',
          { class: 'proj-section' },
          h('h3', {}, 'Decisions to make'),
          open.map((p) =>
            h(
              'div',
              { class: 'decision' },
              h('div', {}, h('span', { class: 'label' }, p.taskTitle), h('p', {}, p.text)),
              h(
                'div',
                { class: 'options' },
                p.options.map((o, i) =>
                  h('button', { class: 'option', disabled: !active, onclick: () => projectAction('decide', { problem: p.index, option: i }) }, h('b', {}, o.label), h('span', { class: 'chips' }, effectChips(o.effects))),
                ),
              ),
            ),
          ),
        )
      : null;

    const msWord = { open: 'not submitted', review: 'in review…', accepted: 'accepted', rejected: 'rejected' };
    const milestones = h(
      'section',
      { class: 'proj-section' },
      h('h3', {}, 'Milestones'),
      pr.milestones.map((m) =>
        h(
          'div',
          { class: 'row' },
          h(
            'div',
            { class: 'row-main' },
            h('b', {}, m.title),
            h('span', { class: 'muted' }, `Accepted by: ${m.acceptorName}. Requires: ${m.requiresTitles.join(', ')}.`),
            m.status === 'rejected' && m.feedback ? h('p', { class: 'feedback' }, `“${m.feedback}”`) : null,
          ),
          h('span', { class: 'amount' }, money(m.amount)),
          h('span', { class: `chip st-${m.status}` }, msWord[m.status]),
          h(
            'div',
            { class: 'row-actions' },
            active && m.ready && (m.status === 'open' || m.status === 'rejected')
              ? h(
                  'button',
                  { class: 'btn small primary', disabled: pr.points < pr.costTalk, title: pr.points < pr.costTalk ? 'Not enough points left today' : null, onclick: () => projectAction('accept', { milestone: m.id }) },
                  `Ask for acceptance (${pr.costTalk} pts)`,
                )
              : null,
          ),
        ),
      ),
    );

    const onTeam = pr.team.filter((m) => m.onProject);
    const taskWord = { todo: 'not assigned', active: 'in progress', blocked: 'waiting for a decision', waiting: 'waiting for a talk', done: 'done' };
    const tasks = h(
      'section',
      { class: 'proj-section' },
      h('h3', {}, 'Tasks'),
      pr.tasks.map((t) => {
        const rejected = pr.milestones.some((m) => m.status === 'rejected' && m.requires.includes(t.id));
        const actions = [];
        if (active && t.status === 'todo') {
          actions.push(h('button', { class: 'btn small', onclick: () => projectAction('estimate', { task: t.id }) }, t.estimateH ? 'Estimate again' : 'Ask for an estimate'));
          actions.push(
            h('button', { class: 'btn small primary', disabled: !t.canStart, title: t.canStart ? null : `First: ${t.deps.join(', ')}`, onclick: () => ((ui.assign = t.id), redraw()) }, 'Assign…'),
          );
        }
        if (t.status === 'done' && t.deliverable) actions.push(h('button', { class: 'btn small ghost', onclick: () => ((ui.show[t.id] = !ui.show[t.id]), redraw()) }, ui.show[t.id] ? 'Hide result' : 'Show result'));
        if (active && t.status === 'done' && rejected) actions.push(h('button', { class: 'btn small', onclick: () => projectAction('rework', { task: t.id }) }, 'Request rework'));
        const word = t.status === 'waiting' && t.waitFor ? `waiting for your talk with ${t.waitFor.name}` : taskWord[t.status];
        return h(
          'div',
          { class: `row task st-${t.status}` },
          h(
            'div',
            { class: 'row-main' },
            h('b', {}, t.title),
            h('span', { class: 'muted' }, t.desc),
            t.status === 'todo' && !t.canStart ? h('span', { class: 'muted' }, `Requires: ${t.deps.join(', ')}.`) : null,
            ui.assign === t.id && active ? assignForm(t, onTeam) : null,
            ui.show[t.id] ? h('pre', { class: 'deliverable' }, t.deliverable) : null,
          ),
          h(
            'div',
            { class: 'task-meta' },
            h('span', {}, t.assignee ? firstName(charById(t.assignee)) : '—'),
            t.estimateH ? h('span', { class: 'muted' }, `estimate: ${daysText(t.estimateH)}`) : null,
            t.status !== 'todo' ? h('span', { class: 'progress', title: `${Math.round(t.progress * 100)}%` }, h('span', { style: `width:${Math.round(t.progress * 100)}%` })) : null,
            t.status === 'active' ? h('span', { class: 'muted' }, `about ${t.remainingH} h left`) : null,
          ),
          h('span', { class: `chip st-${t.status}` }, word),
          h('div', { class: 'row-actions' }, actions),
        );
      }),
    );

    const team = h(
      'section',
      { class: 'proj-section' },
      h('h3', {}, 'Team'),
      pr.team.map((m) =>
        h(
          'div',
          { class: 'row member' },
          h('div', { class: 'person-chip' }, avatarEl(m), h('div', { class: 'who' }, h('b', {}, m.name), h('span', {}, `${m.role} · ${money(m.rate)} / day`))),
          h('span', { class: `chip ${m.onProject && !m.task ? 'secret' : ''}` }, !m.onProject ? 'off the project' : m.task ? `working on: ${m.task}` : 'no task, still costs'),
          h(
            'label',
            { class: 'toggle' },
            h('input', { type: 'checkbox', id: `team-${m.id}`, checked: m.onProject, disabled: !active, onchange: (e) => projectAction('team', { who: m.id, onProject: e.target.checked }) }),
            'On the project',
          ),
        ),
      ),
    );

    const logList = h(
      'section',
      { class: 'proj-section' },
      h('h3', {}, 'Log'),
      h('ul', { class: 'log' }, [...pr.log].reverse().map((e) => h('li', { class: `log-${e.kind}` }, h('time', {}, e.when), h('span', {}, e.text)))),
    );
    const ledger = h(
      'section',
      { class: 'proj-section' },
      h('h3', {}, 'Finances'),
      h('ul', { class: 'log' }, [...pr.ledger].reverse().map((e) => h('li', {}, h('time', {}, e.when), h('span', { class: e.amount < 0 ? 'neg' : 'pos' }, `${e.amount > 0 ? '+' : ''}${money(e.amount)}`), h('span', {}, e.label)))),
    );
    return [summary, outcome, decisions, milestones, tasks, team, h('div', { class: 'two-col' }, logList, ledger)];
  }

  function assignForm(t, team) {
    const select = h(
      'select',
      { class: 'input', id: `assign-${t.id}` },
      team.map((m) => h('option', { value: m.id, selected: m.id === t.who }, `${m.name}${m.task ? ` (busy with: ${m.task})` : ' (no task)'}`)),
    );
    const brief = h('textarea', {
      class: 'input',
      id: `brief-${t.id}`,
      rows: '4',
      value: S.briefs[t.id] || '',
      placeholder: 'What the team needs to know: what you agreed with the client (e.g. the KPIs and their definitions, the right files), scope, priorities…',
      oninput: (e) => (S.briefs[t.id] = e.target.value),
    });
    return h(
      'form',
      {
        class: 'inline-form',
        onsubmit: (e) => {
          e.preventDefault();
          S.projectUi.assign = null;
          projectAction('assign', { task: t.id, who: select.value, brief: brief.value });
        },
      },
      h('label', { class: 'label', for: select.id }, 'Who does it'),
      select,
      h('label', { class: 'label', for: brief.id }, 'Brief for the team'),
      brief,
      h('div', { class: 'actions' }, h('button', { class: 'btn small primary', type: 'submit' }, 'Assign'), h('button', { class: 'btn small ghost', type: 'button', onclick: () => ((S.projectUi.assign = null), (S.keys.chat = ''), renderChat()) }, 'Cancel')),
    );
  }

  async function projectAction(action, body) {
    try {
      await api('POST', url(`/project/${action}`), body);
    } catch (err) {
      flash(err.message);
    }
    S.keys.chat = '';
    poll();
  }

  function renderDebrief(db) {
    if (!db) return [h('p', { class: 'muted' }, 'No summary.')];
    const listBlock = (label, items) => h('div', {}, h('span', { class: 'label' }, label), items.length ? h('ul', {}, items.map((x) => h('li', {}, x))) : h('p', { class: 'muted', style: 'margin:4px 0 0' }, '—'));
    return [
      h(
        'div',
        { class: 'score-row' },
        h('div', { class: 'score' }, String(db.score), h('small', {}, '/100')),
        h(
          'div',
          { class: 'score-text' },
          db.outcome ? h('p', { class: `outcome ${db.outcome.result === 'success' ? 'win' : 'loss'}` }, `${db.outcome.text} Cash at the end: ${money(db.outcome.cash)}, project result: ${money(db.outcome.profit)}.`) : null,
          h('p', {}, db.summary), db.endedAt ? h('p', { class: 'muted' }, `Session ended: ${db.endedAt}${db.endedBy === 'deadline' ? '. Time ran out and the board met.' : '.'}`) : null),
      ),
      h(
        'section',
        {},
        h('h3', {}, 'Characters'),
        h(
          'div',
          { class: 'debrief-people' },
          db.characters.map((c) =>
            h(
              'div',
              { class: 'debrief-person' },
              h('div', { class: 'top' }, h('div', { class: 'person-chip' }, avatarEl(c), h('div', { class: 'who' }, h('b', {}, c.name), h('span', {}, c.role))), h('div', { class: 'meter-row' }, meter(c.end, c.start), h('span', { class: 'num' }, `${sign(c.start)} → ${sign(c.end)}`))),
              c.comment ? h('p', { class: 'comment' }, c.comment) : null,
              h('div', { class: 'cols' }, listBlock('Uncovered', c.discovered), listBlock('Missed', c.missed)),
              h('span', { class: 'muted', style: 'font-size:13px' }, `Secrets revealed: ${c.secretsRevealed.length} of ${c.secretsRevealed.length + c.secretsHidden.length}. The full cards are in the panel on the right.`),
            ),
          ),
        ),
      ),
      db.keyMoments.length ? h('section', {}, h('h3', {}, 'Key moments'), db.keyMoments.map((m) => h('div', { class: 'moment' }, h('blockquote', {}, m.quote), h('p', {}, m.comment)))) : null,
      db.tips.length ? h('section', {}, h('h3', {}, 'Next time'), h('ul', { class: 'tips' }, db.tips.map((t) => h('li', {}, t)))) : null,
    ];
  }

  function selectChannel(id) {
    if (S.channelId && !isView(S.channelId)) S.drafts[S.channelId] = input.value;
    S.channelId = id;
    input.value = S.drafts[id] || '';
    autosize();
    const ch = S.data && channel(id);
    if (ch?.type === 'dm') S.charId = ch.participants[0];
    S.keys.chat = '';
    S.keys.side = '';
    root.classList.remove('show-dossier');
    if (S.data) render();
    if (!isView(id)) input.focus();
  }

  function openBrief() {
    const d = S.data;
    fill(briefDialog, 
      h('div', { class: 'dialog-body' }, h('h2', {}, d.scenarioTitle), h('span', { class: 'label' }, 'Brief'), h('div', { class: 'text' }, d.brief), h('span', { class: 'label' }, 'Your goal'), h('div', { class: 'text' }, d.goal)),
      h('div', { class: 'dialog-foot' }, h('button', { class: 'btn primary', onclick: () => briefDialog.close() }, d.status === 'active' ? 'Let’s start' : 'Close')),
    );
    if (!briefDialog.open) briefDialog.showModal();
  }

  async function send(e) {
    e?.preventDefault();
    const text = input.value.trim();
    if (!text || isView(S.channelId)) return;
    sendBtn.disabled = true;
    try {
      await api('POST', url('/messages'), { channel: S.channelId, text });
      input.value = '';
      S.drafts[S.channelId] = '';
      autosize();
      poll();
    } catch (err) {
      S.error = err.message;
      renderBanner();
    } finally {
      sendBtn.disabled = false;
      input.focus();
    }
  }

  async function continueTalk() {
    try {
      await api('POST', url('/continue'), { channel: S.channelId });
      poll();
    } catch (err) {
      S.error = err.message;
      renderBanner();
    }
  }

  async function endSession() {
    S.confirmEnd = false;
    try {
      await api('POST', url('/end'));
      poll();
    } catch (err) {
      S.error = err.message;
      renderBanner();
    }
  }

  function onKey(e) {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      send();
    }
  }

  function autosize() {
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight + 2, 180)}px`;
  }

  poll();
  return () => {
    S.alive = false;
    clearTimeout(S.timer);
    tour.stop();
  };
}

// ---------------------------------------------------------------- tour

// For humans: a step-by-step tour. Each step dims the page, outlines one element (found by its data-tour attribute)
// and explains it in a small card next to it. It follows the element as the page re-renders.
function createTour(getSteps, onDone) {
  let steps = [];
  let index = 0;
  let layer = null;
  let frame = 0;

  const targetOf = (step) => (step.target ? document.querySelector(`[data-tour="${step.target}"]`) : null);
  const onScreen = (el) => {
    const r = el?.getBoundingClientRect();
    return !!r && r.width > 0 && r.height > 0;
  };

  function start() {
    stop();
    steps = getSteps().filter((step) => !step.target || onScreen(targetOf(step)));
    if (!steps.length) return;
    layer = h('div', { class: 'tour', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Interface tour' });
    document.body.append(layer);
    document.addEventListener('keydown', onKey, true);
    go(0);
    frame = requestAnimationFrame(place);
  }

  function stop() {
    cancelAnimationFrame(frame);
    document.removeEventListener('keydown', onKey, true);
    layer?.remove();
    layer = null;
  }

  function close() {
    stop();
    onDone?.();
  }

  function go(i) {
    index = i;
    const step = steps[index];
    const last = index === steps.length - 1;
    const next = h('button', { class: 'btn primary small', onclick: () => (last ? close() : go(index + 1)) }, last ? 'Done' : 'Next');
    fill(
      layer,
      h('div', { class: 'tour-spot' }),
      h(
        'div',
        { class: 'tour-card' },
        h('span', { class: 'label' }, `${index + 1} / ${steps.length}`),
        h('h3', {}, step.title),
        h('p', {}, step.text),
        h(
          'div',
          { class: 'tour-foot' },
          h('button', { class: 'btn ghost small skip', onclick: close }, last ? 'Close' : 'Skip tour'),
          index > 0 ? h('button', { class: 'btn small', onclick: () => go(index - 1) }, 'Back') : null,
          next,
        ),
      ),
    );
    targetOf(step)?.scrollIntoView({ block: 'nearest' });
    next.focus();
  }

  // For humans: every frame, outline the current element and put the card below, above, right or left of it, whichever fits.
  function place() {
    if (!layer) return;
    frame = requestAnimationFrame(place);
    const spot = layer.querySelector('.tour-spot');
    const card = layer.querySelector('.tour-card');
    const el = targetOf(steps[index]);
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const [cw, ch, gap, pad, edge] = [card.offsetWidth, card.offsetHeight, 12, 6, 16];
    const keep = (v, max) => Math.max(edge, Math.min(v, max));
    if (!onScreen(el)) {
      layer.classList.add('centered');
      spot.hidden = true;
      card.style.left = `${keep((vw - cw) / 2, vw - cw - edge)}px`;
      card.style.top = `${keep((vh - ch) / 2, vh - ch - edge)}px`;
      return;
    }
    layer.classList.remove('centered');
    spot.hidden = false;
    const r = el.getBoundingClientRect();
    Object.assign(spot.style, { left: `${r.left - pad}px`, top: `${r.top - pad}px`, width: `${r.width + 2 * pad}px`, height: `${r.height + 2 * pad}px` });
    let x = r.left;
    let y = r.bottom + gap;
    if (y + ch > vh - edge) {
      if (r.top - gap - ch >= edge) y = r.top - gap - ch;
      else if (r.right + gap + cw <= vw - edge) [x, y] = [r.right + gap, r.top];
      else if (r.left - gap - cw >= edge) [x, y] = [r.left - gap - cw, r.top];
      else [x, y] = [(vw - cw) / 2, vh - ch - edge];
    }
    card.style.left = `${keep(x, vw - cw - edge)}px`;
    card.style.top = `${keep(y, vh - ch - edge)}px`;
  }

  function onKey(e) {
    if (!layer) return;
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowRight') index < steps.length - 1 ? go(index + 1) : close();
    else if (e.key === 'ArrowLeft' && index > 0) go(index - 1);
    else return;
    e.preventDefault();
    e.stopPropagation();
  }

  return { start, stop };
}
