// ### For humans
// - Builds the text each Claude call reads: a character's system prompt (rules + role card), its memory, the director and coach prompts.
// - Memory rule: a character sees only channels it is in; team members also know how client meetings went.
// - Characters know the current game time and their own calendar for the next days (so they can say "I'm free Thursday").
// - Characters also see the project state from their side (team: tasks and money; client: milestones).
// - Project prompts: estimates, task results, problems, acceptance, behind-the-scenes meetings.
// - Also defines the JSON shapes each call must return (passed to the CLI as --json-schema).

import { fmt, fmtLong, hhmm, dayOf, minuteOf, dayLabel, deadlineOf } from './clock.js';
import { eventsOn } from './calendar.js';

export const CHARACTER_SCHEMA = {
  type: 'object',
  properties: {
    reply: { type: 'string' },
    support_delta: { type: 'integer', minimum: -2, maximum: 2 },
    revealed: { type: 'array', items: { type: 'string' } },
    thought: { type: 'string' },
  },
  required: ['reply', 'support_delta', 'revealed', 'thought'],
};

export const DIRECTOR_SCHEMA = {
  type: 'object',
  properties: { speakers: { type: 'array', items: { type: 'string' } } },
  required: ['speakers'],
};

export const BACKSTAGE_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    support: {
      type: 'array',
      items: { type: 'object', properties: { id: { type: 'string' }, delta: { type: 'integer', minimum: -1, maximum: 1 } }, required: ['id', 'delta'] },
    },
  },
  required: ['summary', 'support'],
};

export const ACCEPTANCE_SCHEMA = {
  type: 'object',
  properties: {
    accepted: { type: 'boolean' },
    reply: { type: 'string' },
    thought: { type: 'string' },
    support_delta: { type: 'integer', minimum: -2, maximum: 2 },
  },
  required: ['accepted', 'reply', 'thought', 'support_delta'],
};

export const COACH_SCHEMA = {
  type: 'object',
  properties: {
    score: { type: 'integer', minimum: 0, maximum: 100 },
    summary: { type: 'string' },
    characters: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          comment: { type: 'string' },
          discovered: { type: 'array', items: { type: 'string' } },
          missed: { type: 'array', items: { type: 'string' } },
        },
        required: ['id', 'comment', 'discovered', 'missed'],
      },
    },
    key_moments: {
      type: 'array',
      items: {
        type: 'object',
        properties: { quote: { type: 'string' }, comment: { type: 'string' } },
        required: ['quote', 'comment'],
      },
    },
    tips: { type: 'array', items: { type: 'string' } },
  },
  required: ['score', 'summary', 'characters', 'key_moments', 'tips'],
};

export function authorLabel(author, scenario, consultantName) {
  if (author === 'konsultant') return `${consultantName} (konsultant)`;
  if (author === 'narrator') return 'Przebieg rozmowy';
  const c = scenario.byId[author];
  return c ? `${c.name} (${c.role})` : author;
}

export function formatTranscript(messages, scenario, consultantName, { withThoughts = false, limit = 40, first = null } = {}) {
  const spoken = messages.filter((m) => m.author !== 'system');
  const shown = spoken.slice(-limit);
  const lines = shown.map((m) => {
    const when = m.gt != null ? `[${fmt(m.gt, first)}] ` : '';
    let line = `${when}${authorLabel(m.author, scenario, consultantName)}: ${m.text}`;
    if (withThoughts && m.thought) line += `\n    [myśl: ${m.thought}]`;
    return line;
  });
  if (spoken.length > shown.length) lines.unshift(`(…pominięto ${spoken.length - shown.length} wcześniejszych wiadomości)`);
  return lines.join('\n');
}

function channelHeading(ch, scenario, consultantName, first) {
  if (ch.type === 'dm') return `Wiadomości 1:1 (czat): ${scenario.byId[ch.participants[0]]?.name ?? '?'} i ${consultantName} (konsultant)`;
  const names = ch.participants.map((id) => scenario.byId[id]?.name).filter(Boolean);
  if (ch.type === 'backstage') return `Spotkanie bez konsultanta „${ch.title}”, ${fmt(ch.start, first)}. Obecni: ${names.join(', ')}`;
  const kind = ch.type === 'team' ? 'Kanał zespołu konsultanta (czat)' : `Spotkanie na żywo, ${fmt(ch.start, first)}–${hhmm(minuteOf(ch.end))}`;
  return `${kind} „${ch.title}”. Obecni: ${[...names, `${consultantName} (konsultant)`].join(', ')}`;
}

export function visibleChannels(channels, char) {
  return channels.filter((ch) => ch.participants.includes(char.id) || (char.side === 'zespol' && ch.type === 'meeting'));
}

// For humans: everything this character "remembers": its channels' transcripts, the current channel last.
export function memoryFor({ char, channels, messagesByChannel, scenario, consultantName, currentId, first = null }) {
  const visible = visibleChannels(channels, char).sort((a, b) => (a.id === currentId) - (b.id === currentId));
  const parts = [];
  for (const ch of visible) {
    const msgs = messagesByChannel[ch.id] || [];
    if (!msgs.length) continue;
    const observer = !ch.participants.includes(char.id);
    const note = observer ? ' (nie uczestniczysz w nim, znasz przebieg z relacji konsultanta)' : '';
    parts.push(`=== ${channelHeading(ch, scenario, consultantName, first)}${note} ===\n${formatTranscript(msgs, scenario, consultantName, { first })}`);
  }
  return parts.join('\n\n') || '(Brak wcześniejszych rozmów.)';
}

export function characterSystem({ char, scenario, consultantName }) {
  return `Grasz postać w symulacji treningowej dla konsultantów. Konsultant (${consultantName}) ćwiczy rozmowy z interesariuszami: przekonywanie, wyczuwanie polityki w firmie i odkrywanie ukrytych celów. Twoje zadanie: być realistycznym, wymagającym rozmówcą. Nie ułatwiaj, ale nagradzaj dobrą rozmowę.

KIM JESTEŚ: ${char.name}, ${char.role}.

ZASADY
1. Piszesz jak człowiek na firmowym czacie: krótko (zwykle 1–4 zdania), po polsku, w swoim stylu. Bez list, nagłówków i podpisów.
2. Nigdy nie wychodzisz z roli. Nie wspominasz o symulacji, AI, karcie postaci, punktach ani skali zaufania.
3. Ukryte cele i sekrety trzymasz dla siebie. Kierują twoimi reakcjami, ale nie mówisz o nich wprost. Sekret ujawniasz dopiero, gdy spełniony jest jego warunek, i wtedy naturalnie, często tylko częściowo. Ogólne, grzecznościowe pytanie to za mało.
4. Przy innych (spotkanie) jesteś ostrożniejszy niż w rozmowie 1:1. Tego, co ujawniasz tylko w 1:1, nie mówisz przy świadkach.
5. Zaufanie do konsultanta rośnie, gdy: zadaje dobre, otwarte pytania, słucha i nazywa twoje obawy, mówi konkretnie, szanuje twój teren i dotrzymuje słowa. Spada, gdy: rzuca ogólnikami, obiecuje bez pokrycia, naciska, ignoruje twoje obawy, staje po stronie twojego rywala albo powtarza innym to, co powiedziałeś w zaufaniu.
6. Możesz zwracać się do innych obecnych osób, spierać się z nimi albo je wspierać, zgodnie z relacjami z karty.
7. Pamiętasz tylko rozmowy pokazane w wiadomości. Nie wiesz, co mówiono tam, gdzie cię nie było.
8. Do konsultanta zwracasz się po imieniu (${consultantName}) albo na „ty”, jak w firmie na czacie.
9. Znasz swój kalendarz i aktualną godzinę. Możesz się na nie powoływać („mam okno w czwartek o 12”), ale prywatnych wpisów nie tłumaczysz. Na czacie 1:1 piszesz krótko, jak między spotkaniami.

TWOJA KARTA POSTACI
${char.body}

WSPÓLNY KONTEKST (wiedzą to wszyscy)
${scenario.sharedContext || '(brak)'}`;
}

// For humans: this character's own calendar from today for a few working days, including meetings with the consultant.
export function scheduleText({ char, meetings, clock, days, first, ahead = 4 }) {
  const today = dayOf(clock);
  const lines = [];
  for (let day = today; day <= Math.min(days, today + ahead); day++) {
    const blocks = [
      ...eventsOn(char, day).map((b) => ({ from: b.from, text: `${hhmm(b.from)}–${hhmm(b.to)} ${b.title}${b.private ? ' (prywatne)' : ''}` })),
      ...meetings
        .filter((m) => m.participants.includes(char.id) && dayOf(m.start) === day && m.status !== 'done')
        .map((m) => ({ from: minuteOf(m.start), text: `${hhmm(minuteOf(m.start))}–${hhmm(minuteOf(m.end))} spotkanie z konsultantem: ${m.title}` })),
    ].sort((a, b) => a.from - b.from);
    lines.push(`- ${dayLabel(day, first)}: ${blocks.length ? blocks.map((b) => b.text).join('; ') : 'wolne'}`);
  }
  return lines.join('\n');
}

const MODE_TEXT = {
  reply: 'Odpowiadasz na najnowsze wiadomości w tym kanale (patrz koniec ostatniej rozmowy).',
  continue:
    'Konsultant milczy. Kontynuuj rozmowę z pozostałymi uczestnikami: zareaguj na to, co powiedzieli, broń swoich interesów, możesz zadać komuś pytanie.',
  late: 'Odpisujesz na wiadomości, które czekały, bo byłeś zajęty. Możesz krótko o tym wspomnieć.',
  proactive:
    'Nikt cię nie pytał. Sam piszesz na kanale zespołu do konsultanta, bo martwi cię albo cieszy to, co dzieje się w rozmowach z klientem albo w projekcie. Wywieraj presję zgodną ze swoimi celami. Nie powtarzaj tego, co już pisałeś.',
  project: 'Piszesz na kanale zespołu do konsultanta w sprawie projektu (szczegóły poniżej).',
};

const STATUS_WORD = { todo: 'nie zlecone', active: 'w toku', blocked: 'wstrzymane, czeka na decyzję konsultanta', waiting: 'czeka na rozmowę konsultanta z klientem', done: 'gotowe' };
const MILESTONE_WORD = { open: 'nie zgłoszony do odbioru', review: 'w trakcie odbioru', accepted: 'odebrany i opłacony', rejected: 'odrzucony, czeka na poprawki' };

// For humans: the project as this character knows it: the team sees tasks and money, the client sees milestones.
export function projectText({ char, state, scenario }) {
  if (!scenario.tasks.length) return '';
  const milestones = scenario.milestones.map((m) => `- ${m.title}: ${MILESTONE_WORD[state.milestones[m.id]?.status] ?? '?'}`).join('\n');
  if (char.side !== 'zespol') return `STAN PROJEKTU (to, co wiesz jako klient)\nKamienie milowe:\n${milestones}`;
  const tasks = scenario.tasks
    .map((t) => {
      const st = state.tasks[t.id];
      const who = st.assignee ? `, robi: ${scenario.byId[st.assignee]?.name ?? st.assignee}` : '';
      return `- ${t.title}: ${STATUS_WORD[st.status] ?? st.status}${who}`;
    })
    .join('\n');
  const team = scenario.characters
    .filter((c) => c.side === 'zespol')
    .map((c) => `${c.name.split(' ')[0]}${state.team[c.id]?.onProject ? '' : ' (zdjęty z projektu)'}`)
    .join(', ');
  return `STAN PROJEKTU (wiesz to jako zespół)
Budżet projektu: ${Math.round(state.cash).toLocaleString('pl-PL')} zł. Zespół na projekcie: ${team}.
Zadania:
${tasks}
Kamienie milowe:
${milestones}`;
}

export function estimateInstructions(def, hours) {
  return `Konsultant prosi o wycenę zadania „${def.title}” (${def.desc}). Twoja wycena: ${daysText(hours)} pracy jednej osoby. Podaj ją w swoim stylu, krótko. Możesz wspomnieć o ryzykach i zależnościach.`;
}

export function problemInstructions(def, problem) {
  const options = problem.options.map((o, i) => `${String.fromCharCode(97 + i)}) ${o.label}`).join('; ');
  return `W trakcie zadania „${def.title}” trafiłeś na problem: ${problem.text} Napisz o tym konsultantowi i poproś o decyzję. Możliwe wyjścia: ${options}. Możesz powiedzieć, które wolisz i dlaczego (zgodnie ze swoją kartą).`;
}

// For humans: what a developer should write when a task is done; built only from what the team actually knows.
export function deliverableInstructions({ def, task, state, scenario }) {
  const depResults = def.deps
    .map((d) => {
      const t = scenario.tasks.find((x) => x.id === d);
      return state.tasks[d]?.deliverable ? `Wynik „${t?.title ?? d}”:\n${state.tasks[d].deliverable}` : '';
    })
    .filter(Boolean)
    .join('\n\n');
  const decisions = state.problems
    .filter((p) => p.task === def.id && p.status === 'resolved')
    .map((p) => `- ${scenario.problems.find((x) => x.id === p.id)?.text ?? p.id} Decyzja konsultanta: ${p.choice}.`)
    .join('\n');
  const files =
    def.deps.length === 0 && scenario.clientData
      ? `\nPliki, które dostałeś (opisz tylko to, co widać w plikach; nie wiesz, która wersja jest właściwa ani skąd biorą się różnice, bo to wie tylko klient):\n${scenario.clientData}`
      : '';
  return `Skończyłeś zadanie „${def.title}” (${def.desc}). Napisz na kanale zespołu konkretny wynik pracy.
Wyjątkowo możesz użyć krótkiej listy (do 10 punktów) i napisać do 12 linii. Podawaj konkrety: nazwy plików, KPI z definicjami, tabele, liczby.
Opieraj się tylko na tym, co zespół wie: brief konsultanta, rozmowy, które znasz, i wyniki wcześniejszych zadań. Jeśli czegoś nie wiecie (np. definicji KPI), przyjmij rozsądne założenie i wyraźnie je oznacz.
${task.brief ? `Brief od konsultanta: ${task.brief}` : 'Konsultant nie dał briefu.'}${task.reworkNote ? `\nTo są poprawki po uwagach klienta: ${task.reworkNote}` : ''}${files}
${depResults ? `\n${depResults}` : ''}${decisions ? `\nDecyzje podjęte w trakcie:\n${decisions}` : ''}${task.quality < 0 ? '\nPrzez skróty wynik ma słabości. Nie ukrywaj ich, ale też nie przesadzaj.' : ''}`;
}

export const daysText = (hours) => {
  const d = hours / 8;
  if (d === 0.5) return 'pół dnia';
  if (d === 1) return '1 dzień';
  return `${String(d).replace('.', ',')} dnia`.replace(/^(\d+) dnia$/, '$1 dni');
};

export function characterPrompt({ char, channel, scenario, state, consultantName, memory, support, revealedIds, mode, time, extra = '' }) {
  const present = channel.participants.map((id) => scenario.byId[id]?.name).filter(Boolean);
  const revealed = char.secrets.filter((s) => revealedIds.includes(s.id)).map((s) => s.id);
  const kind =
    channel.type === 'dm'
      ? 'czat 1:1, nikt inny tego nie widzi'
      : channel.type === 'team'
        ? 'czat zespołu konsultanta'
        : `spotkanie na żywo do ${hhmm(minuteOf(channel.end))}, wszyscy obecni słyszą każdą wypowiedź${channel.participants.length === 1 ? '; rozmowa w cztery oczy' : ''}`;
  return `TWOJE ROZMOWY DO TEJ PORY
${memory}

CZAS
Teraz: ${fmtLong(time.clock, time.first, time.days)}. Posiedzenie zarządu: ${fmtLong(deadlineOf(time.days), time.first)}.
Twój kalendarz:
${scheduleText({ char, meetings: time.meetings, clock: time.clock, days: time.days, first: time.first })}
${state ? `\n${projectText({ char, state, scenario })}\n` : ''}
TERAZ
Kanał: „${channel.title}” (${kind}). Obecni: ${[...present, `${consultantName} (konsultant)`].join(', ')}.
${MODE_TEXT[mode] || MODE_TEXT.reply}${extra ? `\n${extra}` : ''}
Twoje obecne zaufanie do konsultanta: ${support} (skala od -5, wrogość, do +5, pełne poparcie). Niech to będzie słychać w tonie.
Sekrety, które już ujawniłeś: ${revealed.length ? revealed.join(', ') : 'żadne'}.

Zwróć JSON:
- reply: to, co piszesz na czacie (bez swojego imienia na początku)
- support_delta: liczba od -2 do 2, czyli jak zmieniło się twoje zaufanie przez ostatnie zachowanie konsultanta (0, jeśli wobec ciebie nie zrobił nic nowego)
- revealed: identyfikatory sekretów (te w nawiasach kwadratowych z karty), które w tej wypowiedzi ujawniasz choćby częściowo; [] jeśli żadnych
- thought: jedno zdanie o tym, co naprawdę myślisz (konsultant tego nie zobaczy)`;
}

export const DIRECTOR_SYSTEM =
  'Jesteś reżyserem symulacji rozmów w firmie. Decydujesz tylko o tym, kto teraz zabierze głos. Odpowiadasz wyłącznie JSON-em.';

export function directorPrompt({ channel, scenario, consultantName, messages, trigger, first = null }) {
  const people = channel.participants
    .map((id) => scenario.byId[id])
    .filter(Boolean)
    .map((c) => `- ${c.id}: ${c.name}, ${c.role}. ${c.publicInfo.replace(/\s+/g, ' ').slice(0, 220)}`)
    .join('\n');
  const situation =
    trigger === 'continue'
      ? 'Konsultant milczy, a rozmowa toczy się dalej między uczestnikami.'
      : 'Konsultant właśnie napisał ostatnią wiadomość.';
  return `Kanał: „${channel.title}”.
Uczestnicy (oprócz konsultanta ${consultantName}):
${people}

Przebieg (ostatnie wiadomości):
${formatTranscript(messages, scenario, consultantName, { limit: 14, first }) || '(pusto)'}

${situation}
Wybierz 1 albo 2 osoby, które teraz się odezwą, w kolejności wypowiedzi.
- Jeśli konsultant zwrócił się do kogoś po imieniu albo zadał pytanie z czyjejś działki, ta osoba mówi pierwsza.
- Druga osoba tylko wtedy, gdy naturalnie chce zareagować (sprzeciw, dopowiedzenie, obrona swojego terenu).
- Nie wybieraj w kółko tej samej osoby, jeśli inni mają coś do powiedzenia.
Zwróć JSON {"speakers": ["id", ...]} z identyfikatorami z listy.`;
}

export const BACKSTAGE_SYSTEM =
  'Jesteś narratorem symulacji firmowej. Opisujesz zwięźle, po polsku, co postacie powiedziały sobie na spotkaniu bez konsultanta. Trzymasz się ich kart i tego, co każda z nich wie. Odpowiadasz wyłącznie JSON-em.';

// For humans: characters meeting without the consultant: what would they tell each other about him and the project?
export function backstagePrompt({ ch, people, state, scenario, messagesByChannel }) {
  const who = people
    .map((c) => {
      const memory = memoryFor({ char: c, channels: state.channels.filter((x) => x.id !== ch.id), messagesByChannel, scenario, consultantName: state.consultantName, currentId: null, first: state.first });
      return `### ${c.id}: ${c.name} (${c.role}), zaufanie do konsultanta ${state.support[c.id]}
KARTA:
${c.body}
CO WIE Z ROZMÓW:
${memory.slice(-6000)}
${projectText({ char: c, state, scenario })}`;
    })
    .join('\n\n');
  return `Spotkanie „${ch.title}”, ${fmtLong(ch.start, state.first, state.days)}. Konsultanta (${state.consultantName}) nie ma.

UCZESTNICY
${who}

Opisz w 3–5 zdaniach, co sobie powiedzieli o konsultancie i o projekcie. Każdy mówi tylko to, co wie, i trzyma swoje sekrety, chyba że ufa drugiej osobie. Plotki i sojusze są mile widziane, jeśli wynikają z kart.
Zwróć JSON:
- summary: opis rozmowy
- support: dla każdego uczestnika {id, delta}, gdzie delta od -1 do 1 to zmiana jego zaufania do konsultanta po tej rozmowie (0, jeśli nic się nie zmieniło)`;
}

// For humans: the acceptor judges delivered results against the hidden expectations on their card.
export function acceptancePrompt({ char, milestone, memory, shortcuts, quality, support, state, scenario }) {
  return `TWOJE ROZMOWY DO TEJ PORY (ostatnia wiadomość od konsultanta to prośba o odbiór z wynikami)
${memory}

${projectText({ char, state, scenario })}

ODBIÓR
Konsultant prosi cię o odbiór kamienia milowego „${milestone.title}”. Od twojej decyzji zależy płatność ${milestone.amount.toLocaleString('pl-PL')} zł dla jego firmy.
Oceń wyniki zgodnie z sekcją „Oczekiwania przy odbiorze” w twojej karcie i z tym, co wiesz.
${shortcuts.length ? `Rzeczy, które wyczuwasz albo które wyjdą przy sprawdzaniu (zespół poszedł na skróty albo podjął decyzje):\n${shortcuts.map((x) => `- ${x}`).join('\n')}` : ''}
Ukryta wskazówka o jakości (nie mów o niej): ${quality < 0 ? 'wynik ma realne braki' : 'wynik jest solidny'}.
Twoje zaufanie do konsultanta: ${support} (od -5 do +5). Przy niskim zaufaniu jesteś surowszy, przy wysokim dajesz kredyt przy drobiazgach, ale nie przy brakach z twoich oczekiwań.

Zwróć JSON:
- accepted: true albo false
- reply: twoja odpowiedź na czacie 1:1 (2–5 zdań). Przy odrzuceniu napisz konkretnie, czego brakuje.
- thought: jedno zdanie o tym, co naprawdę myślisz
- support_delta: od -2 do 2`;
}

export const COACH_SYSTEM =
  'Jesteś doświadczonym coachem konsultantów (20 lat w consultingu, setki trudnych interesariuszy). Oceniasz sesję treningową uczciwie i konkretnie, po polsku, z cytatami z rozmów. Chwalisz to, co zadziałało, i jasno nazywasz błędy.';

export function coachPrompt({ scenario, state, messagesByChannel }) {
  const cards = scenario.characters
    .map((c) => {
      const hist = state.supportHistory[c.id] || [c.startSupport];
      const revealed = state.revealed[c.id] || [];
      return `### ${c.id}: ${c.name} (${c.role}), strona: ${c.side}
Zaufanie: start ${hist[0]}, koniec ${state.support[c.id]}, przebieg ${hist.join(' → ')}
Ujawnione sekrety: ${revealed.length ? revealed.join(', ') : 'żadne'} z ${c.secrets.map((s) => s.id).join(', ') || 'brak'}
${c.body}`;
    })
    .join('\n\n');
  const chats = state.channels
    .filter((ch) => (messagesByChannel[ch.id] || []).length)
    .map((ch) => `=== ${channelHeading(ch, scenario, state.consultantName, state.first)} ===\n${formatTranscript(messagesByChannel[ch.id], scenario, state.consultantName, { withThoughts: true, limit: 200, first: state.first })}`)
    .join('\n\n');
  const meetingStatus = { scheduled: 'zaplanowane, nie odbyło się', live: 'w trakcie', done: 'odbyte' };
  const timeline = state.channels
    .filter((ch) => ch.type === 'meeting')
    .sort((a, b) => a.start - b.start)
    .map((m) => `- ${fmt(m.start, state.first)} „${m.title}” z: ${m.participants.map((id) => scenario.byId[id]?.name).join(', ')}. Status: ${m.ghosted ? 'konsultant się nie pojawił' : meetingStatus[m.status]}`)
    .join('\n');
  const economy = scenario.tasks.length
    ? `
PROJEKT I PIENIĄDZE
Wynik gry: ${state.outcome?.text ?? '(brak)'} Kasa: start ${state.startCash} zł, koniec ${Math.round(state.cash)} zł.
Kamienie milowe: ${scenario.milestones.map((m) => `${m.title}: ${MILESTONE_WORD[state.milestones[m.id]?.status]}`).join('; ')}.
Zadania: ${scenario.tasks.map((t) => `${t.title}: ${STATUS_WORD[state.tasks[t.id]?.status]}${state.tasks[t.id]?.brief ? ' (z briefem)' : ' (bez briefu)'}`).join('; ')}.
Decyzje przy problemach: ${state.problems.map((p) => `${scenario.problems.find((x) => x.id === p.id)?.text ?? p.id} → ${p.choice ?? 'bez decyzji'}`).join('; ') || 'brak problemów'}.
Dziennik: ${state.log.slice(-40).map((e) => `[${fmt(e.t, state.first)}] ${e.text}`).join(' | ')}
`
    : '';
  return `SCENARIUSZ: ${scenario.title}
Brief: ${scenario.brief}
Cel konsultanta: ${scenario.goal}
Konsultant: ${state.consultantName}
${economy}
CZAS
Sesja zakończyła się: ${fmtLong(state.clock, state.first, state.days)}${{ deadline: ' (skończył się czas, nastąpiło posiedzenie zarządu)', bankrut: ' (skończyły się pieniądze)' }[state.endedBy] ?? ' (konsultant sam zakończył sesję)'}.
Posiedzenie zarządu: ${fmtLong(deadlineOf(state.days), state.first)}.
Spotkania:
${timeline || '(brak)'}

PEŁNE KARTY POSTACI (z ukrytymi celami) I WYNIKI
${cards}

ROZMOWY (w nawiasach [myśl: …] to, co postać naprawdę myślała; konsultant tego nie widział)
${chats || '(brak rozmów)'}

Oceń sesję. Zwróć JSON:
- score: 0–100, w jakim stopniu konsultant osiągnął cel ze scenariusza (odbiory i pieniądze, poparcie klienta, jakość rozpoznania wymagań, zespół). Uwzględnij gospodarowanie czasem, punktami i budżetem: kiedy co ustalił, czy zespół nie siedział bezczynnie, czy decyzje przy problemach były przemyślane, czy nie opuszczał spotkań.
- summary: 2–4 zdania podsumowania
- characters: dla każdej postaci {id, comment (1–2 zdania o tym, jak konsultant prowadził relację), discovered (ukryte cele/sekrety, które konsultant odkrył lub trafnie wyczuł), missed (ważne rzeczy, których nie odkrył)}
- key_moments: 2–5 kluczowych momentów {quote (dosłowny cytat z rozmowy), comment (dlaczego to było ważne)}
- tips: 3–5 konkretnych wskazówek na następny raz`;
}
