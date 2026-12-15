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
  if (author === 'consultant') return `${consultantName} (consultant)`;
  if (author === 'narrator') return 'How the conversation went';
  const c = scenario.byId[author];
  return c ? `${c.name} (${c.role})` : author;
}

export function formatTranscript(messages, scenario, consultantName, { withThoughts = false, limit = 40, first = null } = {}) {
  const spoken = messages.filter((m) => m.author !== 'system');
  const shown = spoken.slice(-limit);
  const lines = shown.map((m) => {
    const when = m.gt != null ? `[${fmt(m.gt, first)}] ` : '';
    let line = `${when}${authorLabel(m.author, scenario, consultantName)}: ${m.text}`;
    if (withThoughts && m.thought) line += `\n    [thought: ${m.thought}]`;
    return line;
  });
  if (spoken.length > shown.length) lines.unshift(`(…${spoken.length - shown.length} earlier messages omitted)`);
  return lines.join('\n');
}

function channelHeading(ch, scenario, consultantName, first) {
  if (ch.type === 'dm') return `1:1 messages (chat): ${scenario.byId[ch.participants[0]]?.name ?? '?'} and ${consultantName} (consultant)`;
  const names = ch.participants.map((id) => scenario.byId[id]?.name).filter(Boolean);
  if (ch.type === 'backstage') return `Meeting without the consultant "${ch.title}", ${fmt(ch.start, first)}. Present: ${names.join(', ')}`;
  const kind = ch.type === 'team' ? "The consultant's team channel (chat)" : `Live meeting, ${fmt(ch.start, first)}–${hhmm(minuteOf(ch.end))}`;
  return `${kind} "${ch.title}". Present: ${[...names, `${consultantName} (consultant)`].join(', ')}`;
}

export function visibleChannels(channels, char) {
  return channels.filter((ch) => ch.participants.includes(char.id) || (char.side === 'team' && ch.type === 'meeting'));
}

// For humans: everything this character "remembers": its channels' transcripts, the current channel last.
export function memoryFor({ char, channels, messagesByChannel, scenario, consultantName, currentId, first = null }) {
  const visible = visibleChannels(channels, char).sort((a, b) => (a.id === currentId) - (b.id === currentId));
  const parts = [];
  for (const ch of visible) {
    const msgs = messagesByChannel[ch.id] || [];
    if (!msgs.length) continue;
    const observer = !ch.participants.includes(char.id);
    const note = observer ? " (you weren't there; you know how it went from the consultant's account)" : '';
    parts.push(`=== ${channelHeading(ch, scenario, consultantName, first)}${note} ===\n${formatTranscript(msgs, scenario, consultantName, { first })}`);
  }
  return parts.join('\n\n') || '(No earlier conversations.)';
}

export function characterSystem({ char, scenario, consultantName }) {
  return `You play a character in a training simulation for consultants. The consultant (${consultantName}) is practising conversations with stakeholders: persuading, reading company politics and uncovering hidden goals. Your job: be a realistic, demanding counterpart. Don't make it easy, but reward a good conversation.

WHO YOU ARE: ${char.name}, ${char.role}.

RULES
1. Write like a person on a company chat: short (usually 1–4 sentences), in English, in your own style. No lists, headings or signatures.
2. Never break character. Never mention the simulation, AI, the character card, points or the support scale.
3. Keep your hidden goals and secrets to yourself. They drive your reactions, but you don't state them outright. Reveal a secret only once its condition is met, and then naturally, often only in part. A general, polite question is not enough.
4. In front of others (a meeting) you are more careful than in a 1:1 conversation. What you reveal only in a 1:1, you don't say in front of witnesses.
5. Your support for the consultant grows when they: ask good, open questions, listen and name your concerns, are specific, respect your turf and keep their word. It drops when they: speak in generalities, make promises they can't back up, push, ignore your concerns, side with your rival, or repeat to others what you told them in confidence.
6. You may address the other people present, argue with them or back them up, in line with the relationships on your card.
7. You remember only the conversations shown in the message. You don't know what was said where you weren't present.
8. Address the consultant by first name (${consultantName}), informally, as colleagues do on a company chat.
9. You know your calendar and the current time. You can refer to them ("I have a slot on Thursday at 12"), but you don't explain private entries. In a 1:1 chat you write briefly, as between meetings.

YOUR CHARACTER CARD
${char.body}

SHARED CONTEXT (everyone knows this)
${scenario.sharedContext || '(none)'}`;
}

// For humans: this character's own calendar from today for a few working days, including meetings with the consultant.
export function scheduleText({ char, meetings, clock, days, first, ahead = 4 }) {
  const today = dayOf(clock);
  const lines = [];
  for (let day = today; day <= Math.min(days, today + ahead); day++) {
    const blocks = [
      ...eventsOn(char, day).map((b) => ({ from: b.from, text: `${hhmm(b.from)}–${hhmm(b.to)} ${b.title}${b.private ? ' (private)' : ''}` })),
      ...meetings
        .filter((m) => m.participants.includes(char.id) && dayOf(m.start) === day && m.status !== 'done')
        .map((m) => ({ from: minuteOf(m.start), text: `${hhmm(minuteOf(m.start))}–${hhmm(minuteOf(m.end))} meeting with the consultant: ${m.title}` })),
    ].sort((a, b) => a.from - b.from);
    lines.push(`- ${dayLabel(day, first)}: ${blocks.length ? blocks.map((b) => b.text).join('; ') : 'free'}`);
  }
  return lines.join('\n');
}

const MODE_TEXT = {
  reply: 'You are replying to the latest messages in this channel (see the end of the last conversation).',
  continue:
    'The consultant is silent. Carry on the conversation with the other participants: react to what they said, defend your interests, you may ask someone a question.',
  late: 'You are replying to messages that were waiting because you were busy. You may mention that briefly.',
  proactive:
    "Nobody asked you. You write to the consultant on the team channel on your own, because something in the client conversations or in the project worries or pleases you. Apply pressure in line with your goals. Don't repeat what you've already written.",
  project: 'You are writing to the consultant on the team channel about the project (details below).',
};

const STATUS_WORD = { todo: 'not assigned', active: 'in progress', blocked: "on hold, waiting for the consultant's decision", waiting: 'waiting for the consultant to talk to the client', done: 'done' };
const MILESTONE_WORD = { open: 'not submitted for acceptance', review: 'under review', accepted: 'accepted and paid', rejected: 'rejected, waiting for rework' };

const pln = (n) => `${Math.round(n).toLocaleString('en-US')} PLN`;

// For humans: the project as this character knows it: the team sees tasks and money, the client sees milestones.
export function projectText({ char, state, scenario }) {
  if (!scenario.tasks.length) return '';
  const milestones = scenario.milestones.map((m) => `- ${m.title}: ${MILESTONE_WORD[state.milestones[m.id]?.status] ?? '?'}`).join('\n');
  if (char.side !== 'team') return `PROJECT STATUS (what you know as the client)\nMilestones:\n${milestones}`;
  const tasks = scenario.tasks
    .map((t) => {
      const st = state.tasks[t.id];
      const who = st.assignee ? `, done by: ${scenario.byId[st.assignee]?.name ?? st.assignee}` : '';
      return `- ${t.title}: ${STATUS_WORD[st.status] ?? st.status}${who}`;
    })
    .join('\n');
  const team = scenario.characters
    .filter((c) => c.side === 'team')
    .map((c) => `${c.name.split(' ')[0]}${state.team[c.id]?.onProject ? '' : ' (taken off the project)'}`)
    .join(', ');
  return `PROJECT STATUS (you know this as the team)
Project budget: ${pln(state.cash)}. Team on the project: ${team}.
Tasks:
${tasks}
Milestones:
${milestones}`;
}

export function estimateInstructions(def, hours) {
  return `The consultant asks for an estimate of the task "${def.title}" (${def.desc}). Your estimate: ${daysText(hours)} of work for one person. Give it in your own style, briefly. You may mention risks and dependencies.`;
}

export function problemInstructions(def, problem) {
  const options = problem.options.map((o, i) => `${String.fromCharCode(97 + i)}) ${o.label}`).join('; ');
  return `While working on the task "${def.title}" you ran into a problem: ${problem.text} Tell the consultant and ask for a decision. Possible ways forward: ${options}. You may say which one you prefer and why (in line with your card).`;
}

// For humans: what a developer should write when a task is done; built only from what the team actually knows.
export function deliverableInstructions({ def, task, state, scenario }) {
  const depResults = def.deps
    .map((d) => {
      const t = scenario.tasks.find((x) => x.id === d);
      return state.tasks[d]?.deliverable ? `Result of "${t?.title ?? d}":\n${state.tasks[d].deliverable}` : '';
    })
    .filter(Boolean)
    .join('\n\n');
  const decisions = state.problems
    .filter((p) => p.task === def.id && p.status === 'resolved')
    .map((p) => `- ${scenario.problems.find((x) => x.id === p.id)?.text ?? p.id} The consultant's decision: ${p.choice}.`)
    .join('\n');
  const files =
    def.deps.length === 0 && scenario.clientData
      ? `\nThe files you received (describe only what you can see in the files; you don't know which version is the right one or where the differences come from, because only the client knows that):\n${scenario.clientData}`
      : '';
  return `You finished the task "${def.title}" (${def.desc}). Post a concrete work result on the team channel.
As an exception you may use a short list (up to 10 points) and write up to 12 lines. Be concrete: file names, KPIs with definitions, tables, numbers.
Base it only on what the team knows: the consultant's brief, the conversations you know, and the results of earlier tasks. If you don't know something (e.g. a KPI definition), make a reasonable assumption and mark it clearly.
${task.brief ? `Brief from the consultant: ${task.brief}` : 'The consultant gave no brief.'}${task.reworkNote ? `\nThis is rework after the client's remarks: ${task.reworkNote}` : ''}${files}
${depResults ? `\n${depResults}` : ''}${decisions ? `\nDecisions made along the way:\n${decisions}` : ''}${task.quality < 0 ? "\nBecause of shortcuts the result has weaknesses. Don't hide them, but don't exaggerate them either." : ''}`;
}

export const daysText = (hours) => {
  const d = hours / 8;
  if (d === 0.5) return 'half a day';
  if (d === 1) return '1 day';
  return `${d} days`;
};

export function characterPrompt({ char, channel, scenario, state, consultantName, memory, support, revealedIds, mode, time, extra = '' }) {
  const present = channel.participants.map((id) => scenario.byId[id]?.name).filter(Boolean);
  const revealed = char.secrets.filter((s) => revealedIds.includes(s.id)).map((s) => s.id);
  const kind =
    channel.type === 'dm'
      ? '1:1 chat, nobody else sees it'
      : channel.type === 'team'
        ? "the consultant's team chat"
        : `live meeting until ${hhmm(minuteOf(channel.end))}, everyone present hears every word${channel.participants.length === 1 ? '; a face-to-face conversation' : ''}`;
  return `YOUR CONVERSATIONS SO FAR
${memory}

TIME
Now: ${fmtLong(time.clock, time.first, time.days)}. Board meeting: ${fmtLong(deadlineOf(time.days), time.first)}.
Your calendar:
${scheduleText({ char, meetings: time.meetings, clock: time.clock, days: time.days, first: time.first })}
${state ? `\n${projectText({ char, state, scenario })}\n` : ''}
NOW
Channel: "${channel.title}" (${kind}). Present: ${[...present, `${consultantName} (consultant)`].join(', ')}.
${MODE_TEXT[mode] || MODE_TEXT.reply}${extra ? `\n${extra}` : ''}
Your current support for the consultant: ${support} (scale from -5, hostility, to +5, full support). Let it show in your tone.
Secrets you have already revealed: ${revealed.length ? revealed.join(', ') : 'none'}.

Return JSON:
- reply: what you write in the chat, in English (without your name at the start)
- support_delta: a number from -2 to 2, i.e. how your support changed because of the consultant's latest behaviour (0 if they did nothing new towards you)
- revealed: ids of the secrets (the ones in square brackets on your card) you reveal in this message, even partly; [] if none
- thought: one sentence about what you really think (the consultant won't see it)`;
}

export const DIRECTOR_SYSTEM =
  'You are the director of a simulation of workplace conversations. You only decide who speaks next. You answer with JSON only.';

export function directorPrompt({ channel, scenario, consultantName, messages, trigger, first = null }) {
  const people = channel.participants
    .map((id) => scenario.byId[id])
    .filter(Boolean)
    .map((c) => `- ${c.id}: ${c.name}, ${c.role}. ${c.publicInfo.replace(/\s+/g, ' ').slice(0, 220)}`)
    .join('\n');
  const situation =
    trigger === 'continue'
      ? 'The consultant is silent, and the conversation goes on between the participants.'
      : 'The consultant has just written the last message.';
  return `Channel: "${channel.title}".
Participants (besides the consultant ${consultantName}):
${people}

How it went (latest messages):
${formatTranscript(messages, scenario, consultantName, { limit: 14, first }) || '(empty)'}

${situation}
Pick 1 or 2 people who speak now, in speaking order.
- If the consultant addressed someone by name or asked a question in someone's area, that person speaks first.
- A second person only if they naturally want to react (objection, adding something, defending their turf).
- Don't keep picking the same person if others have something to say.
Return JSON {"speakers": ["id", ...]} with ids from the list.`;
}

export const BACKSTAGE_SYSTEM =
  'You are the narrator of a workplace simulation. You describe concisely, in English, what the characters told each other at a meeting without the consultant. You stick to their cards and to what each of them knows. You answer with JSON only.';

// For humans: characters meeting without the consultant: what would they tell each other about the consultant and the project?
export function backstagePrompt({ ch, people, state, scenario, messagesByChannel }) {
  const who = people
    .map((c) => {
      const memory = memoryFor({ char: c, channels: state.channels.filter((x) => x.id !== ch.id), messagesByChannel, scenario, consultantName: state.consultantName, currentId: null, first: state.first });
      return `### ${c.id}: ${c.name} (${c.role}), support for the consultant ${state.support[c.id]}
CARD:
${c.body}
WHAT THEY KNOW FROM CONVERSATIONS:
${memory.slice(-6000)}
${projectText({ char: c, state, scenario })}`;
    })
    .join('\n\n');
  return `Meeting "${ch.title}", ${fmtLong(ch.start, state.first, state.days)}. The consultant (${state.consultantName}) is not there.

PARTICIPANTS
${who}

Describe in 3–5 sentences what they told each other about the consultant and the project. Each person says only what they know and keeps their secrets, unless they trust the other person. Gossip and alliances are welcome if they follow from the cards.
Return JSON:
- summary: a description of the conversation, in English
- support: for each participant {id, delta}, where delta from -1 to 1 is the change in their support for the consultant after this conversation (0 if nothing changed)`;
}

// For humans: the acceptor judges delivered results against the hidden expectations on their card.
export function acceptancePrompt({ char, milestone, memory, shortcuts, quality, support, state, scenario }) {
  return `YOUR CONVERSATIONS SO FAR (the consultant's last message is the request for acceptance with the results)
${memory}

${projectText({ char, state, scenario })}

ACCEPTANCE
The consultant asks you to accept the milestone "${milestone.title}". A payment of ${pln(milestone.amount)} to their company depends on your decision.
Judge the results against the "Acceptance expectations" section of your card and against what you know.
${shortcuts.length ? `Things you sense or that will come out on inspection (the team took shortcuts or made decisions):\n${shortcuts.map((x) => `- ${x}`).join('\n')}` : ''}
Hidden hint about quality (don't mention it): ${quality < 0 ? 'the result has real gaps' : 'the result is solid'}.
Your support for the consultant: ${support} (from -5 to +5). With low support you are stricter; with high support you give credit on small things, but not on gaps in your expectations.

Return JSON:
- accepted: true or false
- reply: your answer in the 1:1 chat, in English (2–5 sentences). If you reject, say specifically what is missing.
- thought: one sentence about what you really think
- support_delta: from -2 to 2`;
}

export const COACH_SYSTEM =
  'You are an experienced coach of consultants (20 years in consulting, hundreds of difficult stakeholders). You assess a training session honestly and specifically, in English, quoting the conversations. You praise what worked and clearly name the mistakes.';

export function coachPrompt({ scenario, state, messagesByChannel }) {
  const cards = scenario.characters
    .map((c) => {
      const hist = state.supportHistory[c.id] || [c.startSupport];
      const revealed = state.revealed[c.id] || [];
      return `### ${c.id}: ${c.name} (${c.role}), side: ${c.side}
Support: start ${hist[0]}, end ${state.support[c.id]}, course ${hist.join(' → ')}
Secrets revealed: ${revealed.length ? revealed.join(', ') : 'none'} out of ${c.secrets.map((s) => s.id).join(', ') || 'none'}
${c.body}`;
    })
    .join('\n\n');
  const chats = state.channels
    .filter((ch) => (messagesByChannel[ch.id] || []).length)
    .map((ch) => `=== ${channelHeading(ch, scenario, state.consultantName, state.first)} ===\n${formatTranscript(messagesByChannel[ch.id], scenario, state.consultantName, { withThoughts: true, limit: 200, first: state.first })}`)
    .join('\n\n');
  const meetingStatus = { scheduled: 'scheduled, did not take place', live: 'in progress', done: 'held' };
  const timeline = state.channels
    .filter((ch) => ch.type === 'meeting')
    .sort((a, b) => a.start - b.start)
    .map((m) => `- ${fmt(m.start, state.first)} "${m.title}" with: ${m.participants.map((id) => scenario.byId[id]?.name).join(', ')}. Status: ${m.ghosted ? "the consultant didn't show up" : meetingStatus[m.status]}`)
    .join('\n');
  const economy = scenario.tasks.length
    ? `
PROJECT AND MONEY
Game result: ${state.outcome?.text ?? '(none)'} Cash: start ${pln(state.startCash)}, end ${pln(state.cash)}.
Milestones: ${scenario.milestones.map((m) => `${m.title}: ${MILESTONE_WORD[state.milestones[m.id]?.status]}`).join('; ')}.
Tasks: ${scenario.tasks.map((t) => `${t.title}: ${STATUS_WORD[state.tasks[t.id]?.status]}${state.tasks[t.id]?.brief ? ' (with a brief)' : ' (no brief)'}`).join('; ')}.
Decisions on problems: ${state.problems.map((p) => `${scenario.problems.find((x) => x.id === p.id)?.text ?? p.id} → ${p.choice ?? 'no decision'}`).join('; ') || 'no problems'}.
Log: ${state.log.slice(-40).map((e) => `[${fmt(e.t, state.first)}] ${e.text}`).join(' | ')}
`
    : '';
  return `SCENARIO: ${scenario.title}
Brief: ${scenario.brief}
Consultant's goal: ${scenario.goal}
Consultant: ${state.consultantName}
${economy}
TIME
The session ended: ${fmtLong(state.clock, state.first, state.days)}${{ deadline: ' (time ran out, the board meeting took place)', bankrupt: ' (the money ran out)' }[state.endedBy] ?? ' (the consultant ended the session)'}.
Board meeting: ${fmtLong(deadlineOf(state.days), state.first)}.
Meetings:
${timeline || '(none)'}

FULL CHARACTER CARDS (with hidden goals) AND RESULTS
${cards}

CONVERSATIONS (in brackets, [thought: …] is what the character really thought; the consultant didn't see it)
${chats || '(no conversations)'}

Assess the session. Return JSON, written in English:
- score: 0–100, how far the consultant achieved the goal of the scenario (acceptances and money, client support, quality of requirements discovery, the team). Take into account how they managed time, points and budget: when they settled what, whether the team sat idle, whether decisions on problems were well thought out, whether they skipped meetings.
- summary: a 2–4 sentence summary
- characters: for each character {id, comment (1–2 sentences on how the consultant handled the relationship), discovered (hidden goals/secrets the consultant uncovered or sensed correctly), missed (important things they didn't uncover)}
- key_moments: 2–5 key moments {quote (a verbatim quote from the conversation), comment (why it mattered)}
- tips: 3–5 specific tips for next time`;
}
