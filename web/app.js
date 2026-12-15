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
const money = (n) => `${Math.round(n).toLocaleString('pl-PL')} zł`;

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
  if (!res.ok) throw new Error(data.error || `Błąd serwera (${res.status})`);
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
const fmtTime = (ts) => new Date(ts).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' });
const fmtDate = (ts) => new Date(ts).toLocaleString('pl-PL', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

// For humans: game time is minutes since day 1, 00:00 (working days only); same labels as lib/clock.js.
const WEEKDAYS = ['pon', 'wt', 'śr', 'czw', 'pt'];
const hhmm = (m) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
const dateOf = (day, first) => (first ? first + (day - 1) + 2 * Math.floor((day - 1) / 5) : null);
const dayName = (day, first) => `${WEEKDAYS[(day - 1) % 5]} ${dateOf(day, first) ?? `(d${day})`}`;
const gtLabel = (t, first) => `${dayName(Math.floor(t / 1440) + 1, first)} · ${hhmm(t % 1440)}`;
const dayPct = (m) => Math.max(0, Math.min(100, ((m - 540) / 480) * 100));
const daysText = (hours) => {
  const d = hours / 8;
  if (d === 0.5) return 'pół dnia';
  if (d === 1) return '1 dzień';
  return Number.isInteger(d) ? `${d} dni` : `${String(d).replace('.', ',')} dnia`;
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
    { class: 'meter', role: 'img', 'aria-label': `Zaufanie ${sign(value)} w skali od -5 do +5` },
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
  if (view === 'sesja' && id) cleanup = mountSession(decodeURIComponent(id), sub);
  else if (view === 'edytor' && id) cleanup = mountEditor(decodeURIComponent(id));
  else mountHome();
}
window.addEventListener('hashchange', route);
route();

// ---------------------------------------------------------------- home

async function mountHome() {
  fill($nav, );
  fill($app, h('div', { class: 'home' }, h('p', { class: 'muted' }, 'Wczytuję…')));
  let scenarios;
  let sessions;
  try {
    [scenarios, sessions] = await Promise.all([api('GET', '/api/scenarios'), api('GET', '/api/sessions')]);
  } catch (e) {
    fill($app, h('div', { class: 'home' }, h('p', { class: 'error-note' }, `Nie mogę połączyć się z serwerem: ${e.message}`)));
    return;
  }

  const nameInput = h('input', {
    class: 'input',
    id: 'consultant-name',
    value: store.get('consultantName', ''),
    placeholder: 'np. Tomek',
    maxlength: '40',
    oninput: (e) => store.set('consultantName', e.target.value),
  });
  const startError = h('p', { class: 'error-note', hidden: true });

  async function start(scenarioId, btn) {
    const name = nameInput.value.trim();
    if (!name) {
      startError.textContent = 'Wpisz swoje imię. Tak będą się do ciebie zwracać postacie.';
      startError.hidden = false;
      nameInput.focus();
      return;
    }
    btn.disabled = true;
    try {
      const { id } = await api('POST', '/api/sessions', { scenarioId, consultantName: name });
      location.hash = `#/sesja/${id}`;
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
        const btn = h('button', { class: 'btn primary', onclick: () => start(s.id, btn) }, 'Rozpocznij sesję');
        return h(
          'article',
          { class: 'scenario-card' },
          h('h3', {}, s.title),
          h('p', { class: 'brief' }, (s.brief || '').split(/\n\s*\n/)[0]),
          castGroup('Klient', s.characters.filter((c) => c.side === 'klient')),
          castGroup('Twój zespół', s.characters.filter((c) => c.side === 'zespol')),
          s.warnings.length ? h('ul', { class: 'warnings' }, s.warnings.map((w) => h('li', {}, w))) : null,
          h('div', { class: 'actions' }, btn, h('a', { class: 'btn', href: `#/edytor/${s.id}` }, 'Edytuj karty postaci')),
        );
      })
    : [h('div', { class: 'empty' }, 'Nie ma jeszcze scenariuszy. Utwórz pierwszy przyciskiem „Nowy scenariusz”.')];

  // For humans: "new scenario" form, hidden until asked for.
  const newId = h('input', { class: 'input', id: 'new-scenario-id', placeholder: 'np. migracja-crm', pattern: '[a-z0-9][a-z0-9-]*' });
  const newTitle = h('input', { class: 'input', id: 'new-scenario-title', placeholder: 'np. Migracja CRM bez przestoju' });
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
          location.hash = `#/edytor/${id}`;
        } catch (err) {
          newError.textContent = err.message;
          newError.hidden = false;
        }
      },
    },
    h('div', { class: 'row' }, h('div', { class: 'field' }, h('label', { for: 'new-scenario-id' }, 'Identyfikator (nazwa folderu)'), newId), h('div', { class: 'field' }, h('label', { for: 'new-scenario-title' }, 'Tytuł'), newTitle)),
    newError,
    h('div', { class: 'actions' }, h('button', { class: 'btn primary', type: 'submit' }, 'Utwórz i edytuj'), h('button', { class: 'btn ghost', type: 'button', onclick: () => (newForm.hidden = true) }, 'Anuluj')),
  );

  const statusPill = { active: ['w toku', 'active'], debriefing: ['ocena…', 'active'], done: ['zakończona', 'done'] };
  const sessionList = sessions.length
    ? h(
        'div',
        { class: 'session-list' },
        sessions.map((s) => {
          const [label, cls] = statusPill[s.status] || [s.status, ''];
          return h('a', { class: 'session-row', href: `#/sesja/${s.id}` }, h('span', { class: 't' }, s.scenarioTitle), h('span', { class: `pill ${cls}` }, label), h('span', { class: 'd' }, `${fmtDate(s.createdAt)} · ${s.consultantName}`));
        }),
      )
    : h('div', { class: 'empty' }, 'Tu pojawią się twoje sesje treningowe.');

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
          h('div', {}, h('h1', {}, 'Przećwicz trudną rozmowę, zanim zrobisz to z klientem'), h('p', {}, 'Każda postać ma jawną rolę, ukryte cele i własną politykę. Przekonaj ich na spotkaniach i w rozmowach 1:1, a na koniec coach oceni, co odkryłeś i co ci umknęło.')),
          h('div', { class: 'field' }, h('label', { for: 'consultant-name' }, 'Twoje imię w symulacji'), nameInput),
        ),
        startError,
        h(
          'div',
          { class: 'home-grid' },
          h('section', {}, h('div', { class: 'section-title' }, h('h2', {}, 'Scenariusze'), h('button', { class: 'btn small', onclick: () => { newForm.hidden = false; newId.focus(); } }, 'Nowy scenariusz')), newForm, scenarioCards),
          h('section', {}, h('div', { class: 'section-title' }, h('h2', {}, 'Twoje sesje')), sessionList),
        ),
      ),
    ),
  );
}

// ---------------------------------------------------------------- editor

function mountEditor(scenarioId) {
  const E = { files: null, saved: null, current: '__scenario', confirmDelete: false, alive: true };
  const files = h('nav', { class: 'editor-files', 'aria-label': 'Pliki scenariusza' });
  const pathEl = h('span', { class: 'path' });
  const toolbar = h('div', { class: 'editor-toolbar' });
  const text = h('textarea', { class: 'editor-text', id: 'editor-text', spellcheck: 'false', oninput: onEdit });
  const status = h('div', { class: 'editor-status', 'aria-live': 'polite' });
  const help = h(
    'aside',
    { class: 'editor-help' },
    h('h3', {}, 'Jak pisać karty'),
    h('p', {}, 'Karta to zwykły markdown. Na górze ustawienia, niżej sekcje. Postać widzi całą kartę; konsultant tylko sekcję „Publicznie”.'),
    h('h4', {}, 'Ustawienia karty'),
    h('pre', {}, 'imie: Anna Wrona\nrola: Dyrektor Sprzedaży\nstrona: klient   (albo: zespol)\nkolor: #b45309\npoparcie_startowe: 1   (-5…5)'),
    h('h4', {}, 'Sekrety'),
    h('p', {}, 'Każdy sekret w osobnej linii, z identyfikatorem w nawiasie i warunkiem ujawnienia. Zaufanie to ukryty wskaźnik -5…5.'),
    h('pre', {}, '- [obietnica] Obiecała zarządowi…\n  Ujawni, gdy: 1:1 i zaufanie co najmniej 2.'),
    h('h4', {}, 'Scenariusz'),
    h('pre', {}, '## Spotkania startowe\n- kickoff | Kick-off | anna, marek\n\n## Wiadomości otwierające\n- kickoff | anna | Dzień dobry…\n- zespol | ola | Hej!'),
    h('p', {}, 'Kanał „zespol” powstaje sam z postaci, które mają „strona: zespol”. Po każdym spotkaniu z klientem ktoś z zespołu je komentuje.'),
    h('h4', {}, 'Kalendarz'),
    h('pre', {}, '## Kalendarz\n- pon-pt 9-12 | Migracja hurtowni\n- wt,czw 14-16 | Komitet IT\n- d3 9-17 | Szkolenie\n- d6 16-17 | Kolacja z DataPro | prywatne'),
    h('p', {}, 'Dni: pon…pt, zakres (pon-pt), lista (wt,czw), codziennie albo konkretny dzień roboczy (d3, d9-d10). Wpis „prywatne” konsultant widzi jako „Zajęte”. Tytuły pozostałych wpisów może czytać, więc to dobre miejsce na wskazówki.'),
    h('h4', {}, 'Czas w scenariuszu'),
    h('pre', {}, 'dni_robocze: 10\ndata_startu: 1\nstart: d1 12:00\n\n## Spotkania startowe\n- kickoff | Kick-off | anna, marek | d1 12:00'),
    h('p', {}, 'Zmiany działają w nowych sesjach. Trwające sesje mają własną kopię kart.'),
  );
  fill($app, h('div', { class: 'editor' }, files, h('section', { class: 'editor-main' }, toolbar, text, status), help));
  fill($nav, h('span', { class: 'crumb' }, 'Edytor kart'), h('a', { class: 'btn ghost small', href: '#/' }, 'Wróć'));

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
    const nameOf = (src, fallback) => (src.match(/^imie:\s*(.+)$/m)?.[1] || fallback).trim();
    const colorOf = (src) => src.match(/^kolor:\s*(#[0-9a-fA-F]{3,8})/m)?.[1];
    const item = (key, label, sub, avatar) =>
      h('button', { class: `file-btn ${E.current === key ? 'on' : ''}`, onclick: () => select(key) }, avatar, h('span', { class: 'who' }, h('b', {}, label), h('span', {}, sub)), d.has(key) ? h('span', { class: 'dirty', title: 'Niezapisane zmiany' }) : null);
    fill(files, 
      h('span', { class: 'label' }, 'Scenariusz'),
      item('__scenario', 'Opis scenariusza', 'scenariusz.md', h('span', { class: 'avatar sm system' }, '§')),
      h('span', { class: 'label', style: 'margin-top:12px' }, 'Postacie (foldery agentów)'),
      Object.keys(E.files.agents)
        .sort()
        .map((id) => {
          const src = E.files.agents[id];
          return item(id, nameOf(src, id), `agents/${id}/karta.md`, avatarEl({ name: nameOf(src, id), color: colorOf(src) }, 'sm'));
        }),
      addAgentForm(),
    );
  }

  let agentForm = null;
  function addAgentForm() {
    if (!agentForm) {
      const id = h('input', { class: 'input', id: 'agent-id', placeholder: 'id, np. ewa' });
      const name = h('input', { class: 'input', id: 'agent-name', placeholder: 'Imię i nazwisko' });
      const side = h('select', { class: 'input', id: 'agent-side' }, h('option', { value: 'klient' }, 'strona klienta'), h('option', { value: 'zespol' }, 'twój zespół'));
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
        h('div', { class: 'actions' }, h('button', { class: 'btn primary small', type: 'submit' }, 'Dodaj'), h('button', { class: 'btn ghost small', type: 'button', onclick: () => (form.hidden = true) }, 'Anuluj')),
      );
      const open = h('button', { class: 'btn small', style: 'margin-top:8px', onclick: () => { form.hidden = false; id.focus(); } }, 'Dodaj postać');
      agentForm = h('div', {}, open, form);
    }
    return agentForm;
  }

  function renderToolbar() {
    const isAgent = E.current !== '__scenario';
    pathEl.textContent = isAgent ? `scenarios/${scenarioId}/agents/${E.current}/karta.md` : `scenarios/${scenarioId}/scenariusz.md`;
    const del = !isAgent
      ? null
      : E.confirmDelete
        ? h('span', { class: 'confirm' }, 'Usunąć tę postać razem z folderem?', h('button', { class: 'btn danger small', onclick: removeAgent }, 'Usuń'), h('button', { class: 'btn ghost small', onclick: () => { E.confirmDelete = false; renderToolbar(); } }, 'Anuluj'))
        : h('button', { class: 'btn danger small', onclick: () => { E.confirmDelete = true; renderToolbar(); } }, 'Usuń postać');
    fill(toolbar, pathEl, del, h('button', { class: 'btn primary small', onclick: save }, 'Zapisz zmiany'));
  }

  async function save() {
    const changed = dirty();
    if (!changed.length) {
      status.textContent = 'Nic do zapisania.';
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
      fill(status, warnings.length ? h('span', { class: 'error-note' }, `Zapisano, ale sprawdź: ${warnings.join(' · ')}`) : h('span', {}, `Zapisano ${new Date().toLocaleTimeString('pl-PL')}.`));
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
      status.textContent = `Usunięto postać „${id}”.`;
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
    channelId: sub === 'projekt' ? PROJECT : null,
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
  const rail = h('nav', { class: 'rail', 'aria-label': 'Kanały' });
  const head = h('div', { class: 'chat-head' });
  const banner = h('div', { class: 'banner', hidden: true, role: 'status' });
  const msgs = h('div', { class: 'messages', 'aria-live': 'polite' });
  const debriefPane = h('div', { class: 'debrief', hidden: true });
  const projectPane = h('div', { class: 'proj', hidden: true });
  const typing = h('div', { class: 'typing' });
  const input = h('textarea', { id: 'msg-input', rows: '1', placeholder: 'Napisz wiadomość…', onkeydown: onKey, oninput: autosize });
  const sendBtn = h('button', { class: 'btn primary', type: 'submit' }, 'Wyślij');
  const contBtn = h('button', { class: 'btn', type: 'button', title: 'Postacie rozmawiają dalej bez ciebie', onclick: continueTalk }, 'Niech mówią dalej');
  const hint = h('div', { class: 'hint' });
  const composer = h('form', { class: 'composer', onsubmit: send }, input, h('div', { class: 'composer-actions' }, contBtn, sendBtn), hint);
  const chat = h('section', { class: 'chat' }, head, banner, msgs, debriefPane, projectPane, typing, composer);
  const dossier = h('aside', { class: 'dossier', 'aria-label': 'Karta rozmówcy' });
  const root = h('div', { class: 'session' }, rail, chat, dossier);
  const briefDialog = h('dialog', { 'aria-label': 'Brief' });
  fill($app, root, briefDialog);
  fill($nav, h('span', { class: 'crumb' }, 'Wczytuję sesję…'));

  const charById = (id) => S.data.characters.find((c) => c.id === id);
  const channel = (id) => S.data.channels.find((c) => c.id === id);
  const heard = (ch) => ch.messages.filter((m) => m.author !== 'konsultant').length;
  const changed = (part, key) => (S.keys[part] === key ? false : ((S.keys[part] = key), true));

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
      const started = d.channels.some((c) => c.messages.some((m) => m.author === 'konsultant'));
      if (!started && d.status === 'active') openBrief();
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
      { class: 'clock', title: t.long },
      h('b', {}, t.label),
      h('span', {}, `dzień ${Math.min(t.day, t.days)} z ${t.days} · zarząd ${t.deadlineLabel}`),
    );
    const stats = h(
      'span',
      { class: 'stat-pills' },
      h('span', { class: `pill-stat ${pr.points <= 0 ? 'low' : ''}`, title: `Punkty aktywności na dziś (dzienna pula ${pr.pointsDaily}). Spotkanie ${pr.costMeeting} pkt, rozmowa w cztery oczy ${pr.costTalk} pkt. Gdy się skończą, kończy się twój dzień.` }, h('b', {}, `${pr.points}`), ' pkt'),
      pr.enabled ? h('span', { class: `pill-stat ${pr.runwayDays != null && pr.runwayDays < 2 ? 'low' : ''}`, title: `Spalanie: ${money(pr.burnPerDay)} dziennie` }, h('b', {}, money(pr.cash))) : null,
    );
    const parts = [h('span', { class: 'crumb' }, `${d.scenarioTitle} · ${d.consultantName}`), clock, stats];
    if (d.status === 'active') parts.push(advanceControl(nextMeeting));
    parts.push(h('button', { class: 'btn ghost small', onclick: openBrief }, 'Brief'));
    if (d.status !== 'done') {
      parts.push(
        h(
          'label',
          { class: 'toggle', title: 'Pokazuje ukryte zaufanie, sekrety i myśli postaci. Do testowania scenariusza.' },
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
          'Tryb trenera',
        ),
      );
    }
    if (d.status === 'active') {
      parts.push(
        S.confirmEnd
          ? h(
              'span',
              { class: 'confirm' },
              'Zakończyć? Coach oceni rozmowy, a postacie przestaną odpowiadać.',
              h('button', { class: 'btn primary small', onclick: endSession }, 'Zakończ i oceń'),
              h('button', { class: 'btn ghost small', onclick: () => { S.confirmEnd = false; renderNav(); } }, 'Anuluj'),
            )
          : h('button', { class: 'btn small', onclick: () => { S.confirmEnd = true; renderNav(); } }, 'Zakończ sesję'),
      );
    } else if (d.status === 'debriefing') {
      parts.push(h('span', { class: 'pill active' }, 'Coach ocenia…'));
    } else {
      parts.push(h('span', { class: 'pill done' }, 'Zakończona'));
    }
    parts.push(h('a', { class: 'btn ghost small', href: '#/' }, 'Wszystkie sesje'));
    fill($nav, ...parts);
  }

  // For humans: "move time" menu; warns when a jump would make you miss a meeting or reach the board meeting.
  function advanceControl(nextMeeting) {
    const t = S.data.time;
    const toggle = h(
      'button',
      { class: 'btn small', 'aria-expanded': S.advanceOpen ? 'true' : 'false', onclick: () => { S.advanceOpen = !S.advanceOpen; renderNav(); } },
      'Przesuń czas ▸',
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
        skip.length ? h('span', { class: 'warn' }, `Ominiesz: ${skip.join(', ')}`) : null,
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
        option('O godzinę', 'hour', t.clock + 60),
        option(
          lastDay ? 'Do posiedzenia zarządu' : 'Zakończ dzień',
          'tomorrow',
          t.day * 1440 + 540,
          lastDay ? 'To kończy sesję.' : `Jutro 9:00. Przenosisz ${Math.min(S.data.project.points, S.data.project.pointsDaily)} pkt.`,
        ),
        nextMeeting ? option(`Do spotkania „${nextMeeting.title}”`, 'next-meeting', null, nextMeeting.startLabel) : null,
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
        isTyping ? h('span', { class: 'typing-dot' }, 'pisze…') : unread > 0 && S.channelId !== id ? h('span', { class: 'unread' }, unread) : null,
      );
    };
    const hash = (t) => h('span', { class: 'hash' }, t);
    const meetings = d.channels.filter((c) => c.type === 'meeting').sort((a, b) => a.start - b.start);
    const meetingState = (c) =>
      ({ live: ['●', 'trwa teraz'], scheduled: ['◷', 'zaplanowane'], done: c.ghosted ? ['✕', 'opuszczone'] : ['✓', 'odbyte'] })[c.status];
    const replyNote = (p) => {
      if (!p.busy) return p.role;
      const when = p.busy.untilDay === d.time.day ? p.busy.untilLabel : dayName(p.busy.untilDay, d.time.first);
      return `odpisze po ${when}`;
    };
    const team = d.channels.filter((c) => c.type === 'team');
    const dms = d.channels.filter((c) => c.type === 'dm').sort((a, b) => (charById(a.participants[0]).side === 'klient' ? 0 : 1) - (charById(b.participants[0]).side === 'klient' ? 0 : 1));
    fill(rail, 
      d.status === 'done' ? h('div', { class: 'rail-group' }, item(DEBRIEF, 'Podsumowanie sesji', 'ocena coacha', hash('✓'))) : null,
      d.project.enabled
        ? h(
            'div',
            { class: 'rail-group' },
            h(
              'button',
              { class: `chan ${S.channelId === PROJECT ? 'on' : ''}`, onclick: () => selectChannel(PROJECT) },
              hash('▤'),
              h('span', { class: 'name' }, 'Projekt', h('span', { class: 'sub' }, `${money(d.project.cash)} · ${d.project.tasks.filter((t) => t.status === 'done').length}/${d.project.tasks.length} zadań`)),
              openProblems ? h('span', { class: 'unread warn-badge', title: 'Decyzje czekają' }, openProblems) : null,
            ),
          )
        : null,
      h(
        'div',
        { class: 'rail-group' },
        h('span', { class: 'label' }, 'Spotkania'),
        meetings.map((c) => {
          const [icon, word] = meetingState(c);
          return item(c.id, c.title, `${c.startLabel} · ${word}`, hash(icon));
        }),
        d.status === 'active' ? (S.meetingForm || h('button', { class: 'chan', onclick: () => openMeetingForm() }, hash('+'), h('span', { class: 'name muted' }, 'Umów spotkanie'))) : null,
      ),
      team.length ? h('div', { class: 'rail-group' }, h('span', { class: 'label' }, 'Twój zespół'), team.map((c) => item(c.id, c.title, c.participants.map((p) => firstName(charById(p))).join(', '), hash('#')))) : null,
      d.revealed && d.channels.some((c) => c.type === 'backstage')
        ? h(
            'div',
            { class: 'rail-group' },
            h('span', { class: 'label', title: 'Spotkania postaci bez ciebie. Widać je w trybie trenera i po sesji.' }, 'Zakulisie'),
            d.channels
              .filter((c) => c.type === 'backstage')
              .sort((a, b) => a.start - b.start)
              .map((c) => item(c.id, c.title, `${c.startLabel} · ${c.participants.map((p) => firstName(charById(p))).join(', ')}`, hash('◌'))),
          )
        : null,
      h(
        'div',
        { class: 'rail-group' },
        h('span', { class: 'label' }, 'Czat 1:1'),
        dms.map((c) => {
          const p = charById(c.participants[0]);
          return item(c.id, p.name, replyNote(p), avatarEl(p, 'sm'));
        }),
      ),
    );
  }

  // For humans: book a one-hour meeting: tick people, pick one of the common free hours the server finds.
  function openMeetingForm(preselect = []) {
    const title = h('input', { class: 'input', id: 'meeting-title', placeholder: 'Temat, np. Zakres MVP' });
    const boxes = S.data.characters.map((c) => h('input', { type: 'checkbox', value: c.id, checked: preselect.includes(c.id) }));
    const slotsBox = h('div', { class: 'slots', 'aria-live': 'polite' });
    const err = h('p', { class: 'error-note', hidden: true });
    const picked = () => boxes.filter((b) => b.checked).map((b) => b.value);
    const costLabel = h('span', { class: 'label' });
    const updateCost = () => {
      const pr = S.data.project;
      costLabel.textContent = `Umów spotkanie: 1 godzina, ${picked().length === 1 ? pr.costTalk : pr.costMeeting} pkt`;
    };
    updateCost();

    async function loadSlots() {
      const ids = picked();
      if (!ids.length) return fill(slotsBox, h('span', { class: 'muted' }, 'Zaznacz, kogo zapraszasz.'));
      fill(slotsBox, h('span', { class: 'muted' }, 'Szukam wspólnych wolnych terminów…'));
      try {
        const slots = await api('GET', url(`/slots?participants=${ids.map(encodeURIComponent).join(',')}`));
        fill(
          slotsBox,
          slots.length
            ? slots.map((s) => h('button', { type: 'button', class: 'slot', onclick: () => book(s.start) }, s.label))
            : h('span', { class: 'error-note' }, 'Do zarządu nie ma godziny, w której wszyscy są wolni. Zaproś mniej osób.'),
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
      h('span', { class: 'label' }, 'Wolne terminy'),
      slotsBox,
      err,
      h('div', { class: 'actions' }, h('button', { class: 'btn ghost small', type: 'button', onclick: () => { S.meetingForm = null; S.keys.rail = ''; renderRail(); } }, 'Anuluj')),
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
    if (S.error) [text, error] = [`Brak połączenia z serwerem: ${S.error}. Próbuję dalej.`, true];
    else if (S.flash && S.flash.until > Date.now()) [text, error] = [S.flash.text, true];
    else if (d.debriefError) [text, error] = [`Coach nie przygotował oceny (${d.debriefError}). Spróbuj zakończyć sesję jeszcze raz.`, true];
    else if (d.status === 'debriefing') text = 'Coach czyta wszystkie rozmowy razem z ukrytymi kartami i przygotowuje ocenę. To zwykle trwa 1–2 minuty.';
    banner.hidden = !text;
    banner.className = `banner ${error ? 'error' : ''}`;
    banner.textContent = text || '';
  }

  function renderChat() {
    const d = S.data;
    if (S.channelId === DEBRIEF) {
      if (!changed('chat', `debrief|${d.debrief?.createdAt}`)) return;
      fill(head, h('h2', {}, 'Podsumowanie sesji'), h('span', { class: 'desc' }, 'Ocena coacha i odsłonięte karty postaci'));
      fill(debriefPane, ...renderDebrief(d.debrief));
      [msgs.hidden, typing.hidden, composer.hidden, debriefPane.hidden, projectPane.hidden] = [true, true, true, false, true];
      return;
    }
    if (S.channelId === PROJECT) {
      [msgs.hidden, typing.hidden, composer.hidden, debriefPane.hidden, projectPane.hidden] = [true, true, true, true, false];
      if (projectPane.contains(document.activeElement) && document.activeElement.tagName === 'TEXTAREA') return;
      if (!changed('chat', `project|${JSON.stringify(d.project)}|${JSON.stringify(S.projectUi)}|${d.status}|${d.revealed}`)) return;
      fill(head, h('div', {}, h('h2', {}, 'Projekt'), h('div', { class: 'desc' }, 'Budżet, zadania zespołu, decyzje i odbiory u klienta')));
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
    const myLines = ch.messages.filter((m) => m.author === 'konsultant').length;
    composer.hidden = d.status !== 'active' || (isMeeting && ch.status !== 'live') || ch.type === 'backstage';
    contBtn.hidden = !(isMeeting && ch.status === 'live' && ch.participants.length > 1);
    input.placeholder = ch.type === 'dm' ? `Napisz do ${firstName(people[0])}…` : isMeeting ? 'Powiedz coś na spotkaniu…' : `Napisz na „${ch.title}”…`;
    hint.textContent = isMeeting
      ? `Spotkanie trwa do ${ch.endLabel}. Zostało ci ${Math.max(0, 8 - myLines)} z 8 wypowiedzi, każda to około 7 minut.`
      : 'Każda wiadomość na czacie zajmuje ci 10 minut. Zajęte osoby odpisują, gdy znajdą chwilę. Enter wysyła, Shift+Enter robi nową linię.';

    const meetingWord = { live: 'trwa teraz', scheduled: 'zaplanowane', done: ch.ghosted ? 'opuszczone' : 'odbyte' }[ch.status];
    const desc = isMeeting
      ? `${ch.participants.length === 1 ? 'Rozmowa w cztery oczy' : 'Spotkanie'} · ${ch.startLabel}–${ch.endLabel} · ${meetingWord}`
      : {
          dm: 'Czat 1:1. Nikt inny go nie widzi.',
          team: 'Czat twojego zespołu. Klient go nie widzi.',
          backstage: `Spotkanie bez ciebie · ${ch.startLabel}–${ch.endLabel}. Konsultant go nie widzi, to podgląd trenera.`,
        }[ch.type];
    const title = ch.type === 'dm' ? people[0].name : ch.title;
    const action =
      d.status !== 'active' || !isMeeting
        ? null
        : ch.status === 'scheduled'
          ? h('button', { class: 'btn primary small', onclick: () => meetingAction(ch.id, 'join') }, `Przejdź do spotkania (${ch.startLabel})`)
          : ch.status === 'live'
            ? h('button', { class: 'btn small', onclick: () => meetingAction(ch.id, 'end') }, 'Zakończ spotkanie')
            : null;
    fill(
      head,
      h('div', {}, h('h2', {}, title), h('div', { class: 'desc' }, desc)),
      action,
      h('div', { class: 'faces' }, people.map((p) => h('button', { title: `Karta: ${p.name}`, onclick: () => showCard(p.id) }, avatarEl(p)))),
      h('button', { class: 'btn small narrow-only', onclick: () => root.classList.toggle('show-dossier') }, 'Karta'),
    );

    const nearBottom = msgs.scrollHeight - msgs.scrollTop - msgs.clientHeight < 120;
    fill(msgs, ...(ch.messages.length ? ch.messages.map(renderMsg) : [h('p', { class: 'muted' }, ch.type === 'dm' ? `To prywatna rozmowa z ${charById(ch.participants[0]).name}. Zacznij, kiedy chcesz.` : 'Nikt jeszcze nic nie napisał. Zacznij rozmowę.')]));
    if (switched || nearBottom) msgs.scrollTop = msgs.scrollHeight;

    // For humans: the line under the chat: who is typing, or why nobody answers yet.
    const b = d.busy;
    const waitingHere = ch.messages.at(-1)?.author === 'konsultant';
    const allBusy = !isMeeting && ch.type !== 'backstage' && people.every((p) => p.busy);
    if (b && b.channel === ch.id) {
      fill(typing, b.who === 'director' ? 'Ktoś zbiera się do odpowiedzi' : `${charById(b.who)?.name ?? b.who} pisze`, h('span', { class: 'dots' }));
    } else if (waitingHere && d.queued > 0) {
      fill(typing, 'Zegar idzie, odpowiedzi są w drodze', h('span', { class: 'dots' }));
    } else if (isMeeting && ch.status === 'scheduled' && d.status === 'active') {
      fill(typing, `Spotkanie zaczyna się ${ch.startLabel}. „Przejdź do spotkania” przesuwa zegar na jego start.`);
    } else if (isMeeting && ch.status === 'done') {
      fill(typing, ch.ghosted ? 'Nie było cię na tym spotkaniu.' : 'Spotkanie się odbyło. To jest jego zapis.');
    } else if (allBusy && d.status === 'active') {
      const p = people[0];
      const when = p.busy.untilDay === d.time.day ? p.busy.untilLabel : dayName(p.busy.untilDay, d.time.first);
      fill(typing, ch.type === 'dm' ? `${p.name}: ${p.busy.title}. Odpisze po ${when}.` : `Wszyscy są zajęci. Ktoś odpisze po ${when}.`);
    } else {
      fill(typing);
    }
  }

  function renderMsg(m) {
    const d = S.data;
    if (m.author === 'narrator') {
      return h('div', { class: 'msg system narrator' }, h('span', { class: 'avatar system' }, '◌'), h('div', { class: 'body' }, h('div', { class: 'meta' }, h('b', {}, 'Przebieg rozmowy'), m.gt != null ? h('time', {}, gtLabel(m.gt, d.time.first)) : null), h('div', { class: 'text' }, m.text), (m.deltas || []).some((x) => x.delta) ? h('div', { class: 'hidden-meta' }, m.deltas.filter((x) => x.delta).map((x) => h('span', { class: `chip ${x.delta > 0 ? 'up' : 'down'}` }, `${firstName(charById(x.id))}: zaufanie ${sign(x.delta)}`))) : null));
    }
    if (m.author === 'system') {
      return h('div', { class: 'msg system' }, h('span', { class: 'avatar system' }, '!'), h('div', { class: 'body' }, h('div', { class: 'text' }, m.text)));
    }
    const me = m.author === 'konsultant';
    const c = me ? null : charById(m.author);
    const hidden =
      d.revealed && !me && (m.thought || m.supportDelta || m.revealed?.length)
        ? h(
            'div',
            { class: 'hidden-meta' },
            m.supportDelta ? h('span', { class: `chip ${m.supportDelta > 0 ? 'up' : 'down'}` }, `zaufanie ${sign(m.supportDelta)}`) : null,
            (m.revealed || []).map((id) => h('span', { class: 'chip secret' }, `ujawnia: ${id}`)),
            m.thought ? h('span', { class: 'thought' }, `myśli: ${m.thought}`) : null,
          )
        : null;
    return h(
      'div',
      { class: `msg ${me ? 'me' : ''}` },
      me ? h('span', { class: 'avatar me' }, initials(d.consultantName)) : avatarEl(c),
      h(
        'div',
        { class: 'body' },
        h('div', { class: 'meta' }, h('b', {}, me ? `${d.consultantName} (ty)` : c?.name ?? m.author), c ? h('span', { class: 'role' }, c.role) : null, h('time', { title: `Czas rzeczywisty: ${fmtTime(m.ts)}` }, m.gt != null ? gtLabel(m.gt, d.time.first) : fmtTime(m.ts))),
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

    const notes = h('textarea', { class: 'input', id: 'notes-input', value: d.notes[c.id] || '', placeholder: 'Co już wiesz, czego się domyślasz, z kim trzyma…', oninput: onNotes });
    const saved = h('div', { class: 'saved', 'aria-live': 'polite' });
    let timer = null;
    function onNotes() {
      d.notes[c.id] = notes.value;
      clearTimeout(timer);
      saved.textContent = '';
      timer = setTimeout(async () => {
        try {
          await api('PUT', url('/notes'), { charId: c.id, text: notes.value });
          saved.textContent = 'Zapisano';
        } catch (e) {
          saved.textContent = `Nie zapisano: ${e.message}`;
        }
      }, 700);
    }

    fill(dossier, 
      h('span', { class: 'label' }, ch ? (ch.type === 'dm' ? 'Rozmówca' : 'Obecni') : 'Postacie'),
      h('div', { class: 'dossier-people' }, people.map((id) => h('button', { class: id === S.charId ? 'on' : '', onclick: () => showCard(id) }, avatarEl(charById(id), 'sm'), firstName(charById(id))))),
      h('div', { class: 'dossier-head' }, avatarEl(c, 'lg'), h('div', {}, h('h3', {}, c.name), h('p', {}, `${c.role} · ${c.side === 'zespol' ? 'twój zespół' : 'klient'}`))),
      h('div', { class: 'field' }, h('span', { class: 'label' }, 'Co wiesz o tej osobie'), h('div', { class: 'public' }, c.publicInfo || '—')),
      d.status === 'active'
        ? h(
            'div',
            { class: 'actions' },
            ch?.type === 'dm' && ch.participants[0] === c.id ? null : h('button', { class: 'btn small', onclick: () => selectChannel(`dm-${c.id}`) }, 'Czat 1:1'),
            h('button', { class: 'btn small', onclick: () => openMeetingForm([c.id]) }, 'Umów spotkanie'),
          )
        : null,
      calendarView(c),
      h('div', { class: 'field' }, h('label', { class: 'label', for: 'notes-input' }, 'Twoje notatki'), notes, saved),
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
            title: 'Pokaż wpisy z tego dnia',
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
                { class: `cal-block ${b.withYou ? 'you' : ''} ${b.private || b.title === 'Zajęte' ? 'private' : ''}`, style: `left:${dayPct(b.from)}%;width:${dayPct(b.to) - dayPct(b.from)}%`, title: `${hhmm(b.from)}–${hhmm(b.to)} ${b.title}` },
                b.title,
              ),
            ),
            day === t.day ? h('span', { class: 'cal-now', style: `left:${dayPct(t.clock % 1440)}%` }) : null,
          ),
        ),
      );
    }
    const listed = c.calendar.filter((b) => b.day === listDay).sort((a, b) => a.from - b.from);
    const now = c.busy ? `Teraz: ${c.busy.title}, do ${c.busy.untilDay === t.day ? c.busy.untilLabel : dayName(c.busy.untilDay, t.first)}` : 'Teraz: ma wolną chwilę';
    return h(
      'div',
      { class: 'field' },
      h('span', { class: 'label' }, 'Kalendarz'),
      h('div', { class: `cal-now-text ${c.busy ? 'busy' : 'free'}` }, now),
      h('div', { class: 'cal' }, h('div', { class: 'cal-scale' }, h('span', {}, '9:00'), h('span', {}, '13:00'), h('span', {}, '17:00')), rows),
      h(
        'ul',
        { class: 'cal-list', 'aria-label': `Wpisy: ${dayName(listDay, t.first)}` },
        h('li', { class: 'cal-list-day' }, dayName(listDay, t.first)),
        listed.length ? listed.map((b) => h('li', {}, h('b', {}, `${hhmm(b.from)}–${hhmm(b.to)} `), b.title)) : h('li', {}, 'Cały dzień wolny.'),
      ),
    );
  }

  function hiddenBox(c, afterSession) {
    return h(
      'div',
      { class: 'hidden-box' },
      h('span', { class: 'label' }, afterSession ? 'Odsłonięte po sesji' : 'Ukryte (tryb trenera)'),
      h('div', { class: 'field' }, h('span', { class: 'label' }, 'Zaufanie do ciebie'), h('div', { class: 'meter-row' }, meter(c.support, c.supportHistory?.[0]), h('span', { class: 'num' }, sign(c.support))), h('span', { class: 'muted', style: 'font-size:12px' }, `Przebieg: ${(c.supportHistory || []).map(sign).join(' → ')}`)),
      c.secrets?.length
        ? h('div', { class: 'field' }, h('span', { class: 'label' }, 'Sekrety'), h('ul', { class: 'secret-list' }, c.secrets.map((s) => h('li', { class: s.revealed ? 'done' : '' }, h('span', { class: 'mark' }, s.revealed ? '✓' : '·'), h('span', {}, h('b', {}, `[${s.id}] `), s.text)))))
        : null,
      h('details', { class: 'card-body' }, h('summary', {}, 'Pełna karta postaci'), h('pre', {}, c.body)),
    );
  }

  // For humans: the "Projekt" view: money and points, open decisions, milestones, tasks, the team, the log and the ledger.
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
      e.hours ? h('span', { class: 'chip' }, `+${String(e.hours).replace('.', ',')} h pracy`) : null,
      e.cost ? h('span', { class: 'chip down' }, `koszt ${money(e.cost)}`) : null,
      e.quality < 0 ? h('span', { class: 'chip secret' }, 'ryzyko dla jakości') : null,
      e.talk ? h('span', { class: 'chip' }, `wymaga rozmowy: ${firstName(charById(e.talk))}`) : null,
    ];
    const tile = (label, value, note, cls = '') => h('div', { class: `tile ${cls}` }, h('span', { class: 'label' }, label), h('b', {}, value), note ? h('span', { class: 'muted' }, note) : null);
    const accepted = pr.milestones.filter((m) => m.status === 'accepted');

    const summary = h(
      'div',
      { class: 'tiles' },
      tile('Budżet', money(pr.cash), `na start ${money(pr.startCash)}`, pr.runwayDays != null && pr.runwayDays < 2 ? 'low' : ''),
      tile('Koszt zespołu', `${money(pr.burnPerDay)} / dzień`, pr.runwayDays != null ? `wystarczy na ok. ${String(pr.runwayDays).replace('.', ',')} dnia` : null),
      tile('Odebrane', `${accepted.length} z ${pr.milestones.length}`, `klient zapłacił ${money(accepted.reduce((sum, m) => sum + m.amount, 0))}`),
      tile('Punkty dziś', String(pr.points), `dziennie ${pr.pointsDaily}`, pr.points <= 0 ? 'low' : ''),
    );
    const outcome = pr.outcome
      ? h('div', { class: `banner ${pr.outcome.result === 'sukces' ? '' : 'error'}` }, `${pr.outcome.text} Kasa na koniec: ${money(pr.outcome.cash)}, wynik projektu: ${money(pr.outcome.profit)}.`)
      : null;

    const open = pr.problems.filter((p) => p.status === 'open');
    const decisions = open.length
      ? h(
          'section',
          { class: 'proj-section' },
          h('h3', {}, 'Decyzje do podjęcia'),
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

    const msWord = { open: 'do zgłoszenia', review: 'w odbiorze…', accepted: 'odebrane', rejected: 'odrzucone' };
    const milestones = h(
      'section',
      { class: 'proj-section' },
      h('h3', {}, 'Kamienie milowe'),
      pr.milestones.map((m) =>
        h(
          'div',
          { class: 'row' },
          h(
            'div',
            { class: 'row-main' },
            h('b', {}, m.title),
            h('span', { class: 'muted' }, `Odbiera: ${m.acceptorName}. Wymaga: ${m.requiresTitles.join(', ')}.`),
            m.status === 'rejected' && m.feedback ? h('p', { class: 'feedback' }, `„${m.feedback}”`) : null,
          ),
          h('span', { class: 'amount' }, money(m.amount)),
          h('span', { class: `chip st-${m.status}` }, msWord[m.status]),
          h(
            'div',
            { class: 'row-actions' },
            active && m.ready && (m.status === 'open' || m.status === 'rejected')
              ? h(
                  'button',
                  { class: 'btn small primary', disabled: pr.points < pr.costTalk, title: pr.points < pr.costTalk ? 'Za mało punktów na dziś' : null, onclick: () => projectAction('accept', { milestone: m.id }) },
                  `Poproś o odbiór (${pr.costTalk} pkt)`,
                )
              : null,
          ),
        ),
      ),
    );

    const onTeam = pr.team.filter((m) => m.onProject);
    const taskWord = { todo: 'do zlecenia', active: 'w toku', blocked: 'czeka na decyzję', waiting: 'czeka na rozmowę', done: 'gotowe' };
    const tasks = h(
      'section',
      { class: 'proj-section' },
      h('h3', {}, 'Zadania'),
      pr.tasks.map((t) => {
        const rejected = pr.milestones.some((m) => m.status === 'rejected' && m.requires.includes(t.id));
        const actions = [];
        if (active && t.status === 'todo') {
          actions.push(h('button', { class: 'btn small', onclick: () => projectAction('estimate', { task: t.id }) }, t.estimateH ? 'Wyceń ponownie' : 'Poproś o wycenę'));
          actions.push(
            h('button', { class: 'btn small primary', disabled: !t.canStart, title: t.canStart ? null : `Najpierw: ${t.deps.join(', ')}`, onclick: () => ((ui.assign = t.id), redraw()) }, 'Zleć…'),
          );
        }
        if (t.status === 'done' && t.deliverable) actions.push(h('button', { class: 'btn small ghost', onclick: () => ((ui.show[t.id] = !ui.show[t.id]), redraw()) }, ui.show[t.id] ? 'Ukryj wynik' : 'Pokaż wynik'));
        if (active && t.status === 'done' && rejected) actions.push(h('button', { class: 'btn small', onclick: () => projectAction('rework', { task: t.id }) }, 'Zleć poprawki'));
        const word = t.status === 'waiting' && t.waitFor ? `czeka na twoją rozmowę: ${t.waitFor.name}` : taskWord[t.status];
        return h(
          'div',
          { class: `row task st-${t.status}` },
          h(
            'div',
            { class: 'row-main' },
            h('b', {}, t.title),
            h('span', { class: 'muted' }, t.desc),
            t.status === 'todo' && !t.canStart ? h('span', { class: 'muted' }, `Wymaga: ${t.deps.join(', ')}.`) : null,
            ui.assign === t.id && active ? assignForm(t, onTeam) : null,
            ui.show[t.id] ? h('pre', { class: 'deliverable' }, t.deliverable) : null,
          ),
          h(
            'div',
            { class: 'task-meta' },
            h('span', {}, t.assignee ? firstName(charById(t.assignee)) : '—'),
            t.estimateH ? h('span', { class: 'muted' }, `wycena: ${daysText(t.estimateH)}`) : null,
            t.status !== 'todo' ? h('span', { class: 'progress', title: `${Math.round(t.progress * 100)}%` }, h('span', { style: `width:${Math.round(t.progress * 100)}%` })) : null,
            t.status === 'active' ? h('span', { class: 'muted' }, `zostało ok. ${String(t.remainingH).replace('.', ',')} h`) : null,
          ),
          h('span', { class: `chip st-${t.status}` }, word),
          h('div', { class: 'row-actions' }, actions),
        );
      }),
    );

    const team = h(
      'section',
      { class: 'proj-section' },
      h('h3', {}, 'Zespół'),
      pr.team.map((m) =>
        h(
          'div',
          { class: 'row member' },
          h('div', { class: 'person-chip' }, avatarEl(m), h('div', { class: 'who' }, h('b', {}, m.name), h('span', {}, `${m.role} · ${money(m.rate)} / dzień`))),
          h('span', { class: `chip ${m.onProject && !m.task ? 'secret' : ''}` }, !m.onProject ? 'poza projektem' : m.task ? `pracuje: ${m.task}` : 'bez zadania, a kosztuje'),
          h(
            'label',
            { class: 'toggle' },
            h('input', { type: 'checkbox', id: `team-${m.id}`, checked: m.onProject, disabled: !active, onchange: (e) => projectAction('team', { who: m.id, onProject: e.target.checked }) }),
            'Na projekcie',
          ),
        ),
      ),
    );

    const logList = h(
      'section',
      { class: 'proj-section' },
      h('h3', {}, 'Dziennik'),
      h('ul', { class: 'log' }, [...pr.log].reverse().map((e) => h('li', { class: `log-${e.kind}` }, h('time', {}, e.when), h('span', {}, e.text)))),
    );
    const ledger = h(
      'section',
      { class: 'proj-section' },
      h('h3', {}, 'Finanse'),
      h('ul', { class: 'log' }, [...pr.ledger].reverse().map((e) => h('li', {}, h('time', {}, e.when), h('span', { class: e.amount < 0 ? 'neg' : 'pos' }, `${e.amount > 0 ? '+' : ''}${money(e.amount)}`), h('span', {}, e.label)))),
    );
    return [summary, outcome, decisions, milestones, tasks, team, h('div', { class: 'two-col' }, logList, ledger)];
  }

  function assignForm(t, team) {
    const select = h(
      'select',
      { class: 'input', id: `assign-${t.id}` },
      team.map((m) => h('option', { value: m.id, selected: m.id === t.who }, `${m.name}${m.task ? ` (ma zadanie: ${m.task})` : ' (bez zadania)'}`)),
    );
    const brief = h('textarea', {
      class: 'input',
      id: `brief-${t.id}`,
      rows: '4',
      value: S.briefs[t.id] || '',
      placeholder: 'Co zespół musi wiedzieć: ustalenia z klientem (np. KPI i ich definicje, właściwe pliki), zakres, priorytety…',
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
      h('label', { class: 'label', for: select.id }, 'Kto robi'),
      select,
      h('label', { class: 'label', for: brief.id }, 'Brief dla zespołu'),
      brief,
      h('div', { class: 'actions' }, h('button', { class: 'btn small primary', type: 'submit' }, 'Zleć'), h('button', { class: 'btn small ghost', type: 'button', onclick: () => ((S.projectUi.assign = null), (S.keys.chat = ''), renderChat()) }, 'Anuluj')),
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
    if (!db) return [h('p', { class: 'muted' }, 'Brak podsumowania.')];
    const listBlock = (label, items) => h('div', {}, h('span', { class: 'label' }, label), items.length ? h('ul', {}, items.map((x) => h('li', {}, x))) : h('p', { class: 'muted', style: 'margin:4px 0 0' }, '—'));
    return [
      h(
        'div',
        { class: 'score-row' },
        h('div', { class: 'score' }, String(db.score), h('small', {}, '/100')),
        h(
          'div',
          { class: 'score-text' },
          db.outcome ? h('p', { class: `outcome ${db.outcome.result === 'sukces' ? 'win' : 'loss'}` }, `${db.outcome.text} Kasa na koniec: ${money(db.outcome.cash)}, wynik projektu: ${money(db.outcome.profit)}.`) : null,
          h('p', {}, db.summary), db.endedAt ? h('p', { class: 'muted' }, `Koniec sesji: ${db.endedAt}${db.endedBy === 'deadline' ? '. Skończył się czas, zebrał się zarząd.' : '.'}`) : null),
      ),
      h(
        'section',
        {},
        h('h3', {}, 'Postacie'),
        h(
          'div',
          { class: 'debrief-people' },
          db.characters.map((c) =>
            h(
              'div',
              { class: 'debrief-person' },
              h('div', { class: 'top' }, h('div', { class: 'person-chip' }, avatarEl(c), h('div', { class: 'who' }, h('b', {}, c.name), h('span', {}, c.role))), h('div', { class: 'meter-row' }, meter(c.end, c.start), h('span', { class: 'num' }, `${sign(c.start)} → ${sign(c.end)}`))),
              c.comment ? h('p', { class: 'comment' }, c.comment) : null,
              h('div', { class: 'cols' }, listBlock('Odkryte', c.discovered), listBlock('Przeoczone', c.missed)),
              h('span', { class: 'muted', style: 'font-size:13px' }, `Sekrety ujawnione: ${c.secretsRevealed.length} z ${c.secretsRevealed.length + c.secretsHidden.length}. Pełne karty są w panelu po prawej.`),
            ),
          ),
        ),
      ),
      db.keyMoments.length ? h('section', {}, h('h3', {}, 'Kluczowe momenty'), db.keyMoments.map((m) => h('div', { class: 'moment' }, h('blockquote', {}, m.quote), h('p', {}, m.comment)))) : null,
      db.tips.length ? h('section', {}, h('h3', {}, 'Na następny raz'), h('ul', { class: 'tips' }, db.tips.map((t) => h('li', {}, t)))) : null,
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
      h('div', { class: 'dialog-body' }, h('h2', {}, d.scenarioTitle), h('span', { class: 'label' }, 'Brief'), h('div', { class: 'text' }, d.brief), h('span', { class: 'label' }, 'Twój cel'), h('div', { class: 'text' }, d.goal)),
      h('div', { class: 'dialog-foot' }, h('button', { class: 'btn primary', onclick: () => briefDialog.close() }, d.status === 'active' ? 'Zaczynamy' : 'Zamknij')),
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
  };
}
