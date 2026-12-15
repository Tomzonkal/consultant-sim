# Consultant Simulator

### Overview
- A local web app for practising conversations with stakeholders: characters played by AI have public roles, hidden goals and politics.
- The consultant talks in meetings (a shared chat), in 1:1s and on their own team's channel, which applies pressure on its own.
- Each character is a folder with a markdown card. Replies come from `claude -p` (your Claude Code login, no API key).
- Conversations are saved to files in `sessions/<id>/channels/*.jsonl`, and the page reads them.
- Time moves: 10 working days until the board meeting. People have calendars (including random errands and meetings among themselves), you book meetings in their free hours, and chat costs time.
- You run a project: the developer team costs money every day, you assign tasks with a brief, decide when the team hits a problem, and the client pays for accepted milestones. If the money runs out or the dashboard isn't accepted, you lose.
- Meetings use activity points. When they run out, your day is over.
- At the end a coach (opus) reviews the session: who supports you, which hidden goals you uncovered, what you missed.
- The first time you open a session, a short tour walks you through the screen. The "Tour" button in the top bar replays it.

![Client kick-off: a meeting with Anna and Marek](docs/meeting.png)

![Project view: budget, milestones and the team's tasks](docs/project.png)

## Running it

You need:
- Node 20 or newer. The project has no npm dependencies, so there is nothing to install.
- [Claude Code](https://claude.com/claude-code) installed and logged in (the `claude` command on your PATH). Characters reply through `claude -p`, so conversations use your Claude account's limits. Without it, only test mode works.

```bash
git clone https://github.com/Tomzonkal/consultant-sim.git
cd consultant-sim
npm start            # http://localhost:4317
npm run start:fake   # no Claude, canned test replies (for UI work)
npm test             # backend tests, no Claude calls
```

The server listens only on `127.0.0.1`, so the app is reachable only from your own computer. Sessions are saved in `sessions/` and are not committed to git.

## How it works

```
scenarios/<scenario>/
  scenario.md                brief, goal, shared context, project, starting meetings, opening messages
  agents/<character>/card.md role card (the agent's folder)

sessions/<date>-<scenario>/    one training session
  scenario.md, agents/         frozen copy of the scenario (editing cards doesn't change a running session)
  agents/<character>/last-call.md   what the character last "saw" and what it answered (for tuning cards)
  channels/<channel>.jsonl     chats: one message per line
  state.json                   hidden game state: support -5…+5, revealed secrets, notes, project
  debrief.json, debrief.md     the coach's review
```

Game time (`state.json` → `clock`):
- A session lasts `working_days` days (Mon–Fri, 9:00–17:00). The board meets on the next working day at 9:00. At that point the session ends on its own and the coach reviews it.
- **Meetings** (including face-to-face 1:1s) are booked in hours when everyone invited and you are free. A meeting lasts an hour, with at most 8 of your messages (each takes about 7 minutes). You can only write while the meeting is on. If you miss it, the participants lose trust in you.
- **Chat** (1:1 and the team channel): each of your messages takes 10 minutes. A busy person replies in their next free slot.
- **Advance time** (by an hour, to tomorrow, to the next meeting): pending replies arrive along the way, and meetings start and end.
- After every client meeting you attended, someone from the team comments on it on the team channel.

Activity points: `daily_points` per day. A meeting costs `meeting_cost`; a face-to-face talk and an acceptance request cost `talk_cost`. At zero your day ends (the team keeps working until 17:00). If you end the day early, unused points carry over to tomorrow, up to one daily pool.

Project (sections in `scenario.md`, the "Project" view in a session):
- **Money:** `starting_budget`. Every team member on the project costs their card's `rate` per working day, even without a task. You can take people off the project.
- **`## Tasks`:** `- id | title | 8h | who | deps | description`. The team's estimate is the real effort ±20%. Work moves only in the person's free hours. When done, the developer writes up the result (text), based on the brief and what the team knows.
- **`## Milestones`:** `- id | title | amount | acceptor | task ids`. The acceptor judges the results against the "Acceptance expectations" section of their card and their support for you. They accept and pay, or reject, and then you assign rework.
- **`## Problems`:** `- id | task | chance | what happened`, with options underneath: `  - label | effects`. Effects: `time +6h`, `quality -1`, `cost 2500`, `trust marek +1`, `talk marek` (the task waits until you talk to that person).
- **`## Client data`:** the truth about the files. The team sees only what can be seen in the files.
- **`## Backstage meetings`:** `- anna, marek | title | chance per day`. After such a meeting there is a note of what they said to each other, and their support changes. In trainer mode you see it under "Backstage".
- **Outcome:** success when the last milestone is accepted and the project made a profit. You lose if the money drops below zero or nothing is accepted by the board meeting.

In a meeting, after each of your messages:
1. The "director" (haiku) picks 1–2 people to speak. With one person in the meeting, that person replies.
2. Each chosen character is a separate `claude -p --safe-mode --tools ""` call (sonnet) in its own folder. It gets its card, the current time, its calendar and only the conversations it took part in. Members of your team also know how the client meetings went.
3. The character returns a reply, a change in support, revealed secrets and a hidden thought. Everything goes into the session files.

Trainer mode (a toggle in the session) shows hidden support, secrets and the characters' thoughts. It's for testing cards. After the session ends, everything is revealed.

## Settings (environment variables)

| Variable | Default | What it does |
|---|---|---|
| `PORT` | `4317` | server port |
| `SIM_MODEL_CHARACTER` | `sonnet` | model for the characters |
| `SIM_MODEL_DIRECTOR` | `haiku` | model that picks who speaks |
| `SIM_MODEL_COACH` | `opus` | model that reviews the session |
| `SIM_CHARACTER_EFFORT` | `low` | how much a character "thinks" before replying |
| `SIM_FAKE_CLAUDE` | — | `1` = canned test replies instead of Claude |
| `CLAUDE_BIN` | `claude` | path to the CLI |
| `SIM_NO_RANDOM` | — | `1` = no random calendar entries or backstage meetings (tests) |

## Writing cards

The format and an example are in the in-app editor (right panel) and in `scenarios/dashboard-2-weeks/agents/*/card.md`. The essentials:
- Frontmatter: `name`, `role`, `side` (`team` or `client`), `color`, `start_support` (-5…+5), and for team members `rate` (PLN per working day).
- `## Public` is the only thing the consultant sees.
- `## Secrets`: each secret looks like `- [id] text. Reveals when: condition`. The condition can refer to support (-5…+5) and to whether the talk is 1:1.
- `side: team` marks a person from your team. They join the "Team" channel and apply pressure.
- `## Calendar`: entries like `- mon-fri 9-12 | Title` or `- d3 13-15 | Title | private`. Days: `mon`…`fri`, a range (`mon-fri`), a list (`tue,thu`), `daily`, or working days (`d3`, `d3-d5`). The consultant sees private entries as "Busy"; the titles of the others are visible, so they can be hints.
- `## Random meetings`: a pool of titles for random calendar entries. `## Acceptance expectations`: what this person needs to accept a milestone.
- In the scenario: `working_days`, `start_date` (the day of the month of day 1, which is a Monday), `start: d1 12:00`, and an optional time in the starting meetings: `- kickoff | Kick-off | anna, marek | d1 12:00`.

## License

Copyright (C) 2026 Tomasz Jazdzewski

[GNU AGPL-3.0](LICENSE) or any later version. You can use, change and share this simulator. If you share a changed version, or let people use it over a network (for example as a hosted training), you must publish your source code under the same license.
