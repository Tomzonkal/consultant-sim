// ### For humans
// - All settings in one place; each can be overridden with an environment variable.
// - Models are Claude CLI aliases: characters on sonnet, the "who speaks next" director on haiku, the coach on opus.
// - SIM_FAKE_CLAUDE=1 answers with canned text instead of calling Claude (for UI work and tests).
// - SIM_NO_RANDOM=1 turns off random calendar entries and behind-the-scenes meetings (for repeatable tests).

import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const config = {
  root,
  port: Number(process.env.PORT || 4317),
  scenariosDir: process.env.SIM_SCENARIOS_DIR || path.join(root, 'scenarios'),
  sessionsDir: process.env.SIM_SESSIONS_DIR || path.join(root, 'sessions'),
  webDir: path.join(root, 'web'),
  claudeBin: process.env.CLAUDE_BIN || 'claude',
  models: {
    character: process.env.SIM_MODEL_CHARACTER || 'sonnet',
    director: process.env.SIM_MODEL_DIRECTOR || 'haiku',
    coach: process.env.SIM_MODEL_COACH || 'opus',
  },
  characterEffort: process.env.SIM_CHARACTER_EFFORT || 'low',
  fake: process.env.SIM_FAKE_CLAUDE === '1',
  noRandom: process.env.SIM_NO_RANDOM === '1',
  timeoutMs: Number(process.env.SIM_TIMEOUT_MS || 240000),
};

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
