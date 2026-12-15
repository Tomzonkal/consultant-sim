// ### For humans
// - runClaude() asks Claude through the local CLI (`claude -p`), so no API key is needed: it uses your Claude Code login.
// - Each call is isolated: --safe-mode (no CLAUDE.md, hooks or plugins), no tools, no saved session; it runs in the agent's folder.
// - The answer must match a JSON schema (--json-schema); we return the parsed object.
// - With SIM_FAKE_CLAUDE=1 it returns canned answers instead (UI work and tests without spending usage).

import { spawn } from 'node:child_process';
import { config } from './config.js';

// For humans: env vars that tie a process to the Claude Code session that launched it; a child CLI must not inherit them.
const PARENT_SESSION_VARS = [
  'CLAUDECODE',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CODE_SESSION_ID',
  'CLAUDE_CODE_CHILD_SESSION',
  'CLAUDE_CODE_SESSION_ATTENDED',
  'CLAUDE_CODE_MESSAGING_SOCKET',
  'CLAUDE_CODE_MESSAGING_TOKEN',
  'CLAUDE_CODE_EXECPATH',
  'CLAUDE_PID',
  'CLAUDE_EFFORT',
];

export function runClaude({ kind, system, prompt, model, effort, schema, cwd, fake = {} }) {
  if (config.fake) return Promise.resolve(fakeAnswer(kind, fake));
  const args = ['-p', '--safe-mode', '--tools', '', '--no-session-persistence', '--output-format', 'json', '--model', model];
  if (system) args.push('--system-prompt', system);
  if (effort) args.push('--effort', effort);
  if (schema) args.push('--json-schema', JSON.stringify(schema));
  const env = { ...process.env };
  for (const k of PARENT_SESSION_VARS) delete env[k];

  return new Promise((resolve, reject) => {
    const child = spawn(config.claudeBin, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error(`Claude nie odpowiedział w ${Math.round(config.timeoutMs / 1000)} s`));
    }, config.timeoutMs);
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(new Error(`Nie mogę uruchomić „${config.claudeBin}”: ${e.message}`));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      let res;
      try {
        res = JSON.parse(out);
      } catch {
        return reject(new Error(`CLI zakończyło się kodem ${code}: ${(err || out).trim().slice(0, 300)}`));
      }
      if (res.is_error) return reject(new Error(String(res.result || res.subtype || 'błąd CLI').slice(0, 300)));
      if (res.structured_output) return resolve(res.structured_output);
      try {
        resolve(JSON.parse(res.result));
      } catch {
        reject(new Error(`Odpowiedź bez JSON-a: ${String(res.result).slice(0, 200)}`));
      }
    });
    child.stdin.end(prompt);
  });
}

function fakeAnswer(kind, fake) {
  if (kind === 'director') return { speakers: (fake.participants || []).slice(0, 2) };
  if (kind === 'acceptance') return { accepted: true, reply: '(tryb testowy) Odbieram.', thought: 'Myśl testowa.', support_delta: 0 };
  if (kind === 'backstage') return { summary: '(tryb testowy) Rozmawiali o projekcie i konsultancie.', support: (fake.ids || []).map((id) => ({ id, delta: 0 })) };
  if (kind === 'coach') {
    return {
      score: 55,
      summary: 'Odpowiedź testowa coacha (tryb SIM_FAKE_CLAUDE).',
      characters: (fake.ids || []).map((id) => ({ id, comment: 'Komentarz testowy.', discovered: [], missed: ['Ukryty cel (test)'] })),
      key_moments: [{ quote: '—', comment: 'Moment testowy.' }],
      tips: ['Wskazówka testowa.'],
    };
  }
  return {
    reply: `(tryb testowy) ${fake.name || 'Postać'} odpowiada.`,
    support_delta: 0,
    revealed: [],
    thought: 'Myśl testowa.',
  };
}
