// ### For humans
// - Local web server for the consultant simulator: `node server.js`, then open http://localhost:4317.
// - Serves the page from web/ and a small JSON API under /api (scenarios, cards, sessions, messages).
// - Messages are written to the session's chat files and answered in the background by lib/engine.js;
//   the page polls the session every ~1.5 s to pick up new lines.
// - Time actions (schedule / join / end a meeting, move the clock) also go through the engine's per-session queue.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { config, HttpError } from './lib/config.js';
import * as scenarios from './lib/scenarios.js';
import * as sessions from './lib/sessions.js';
import { createEngine } from './lib/engine.js';

const engine = createEngine();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
};

// For humans: the API, one line per endpoint: [method, path pattern, handler(params, body, query)].
const routes = [
  ['GET', /^\/api\/scenarios$/, () => scenarios.listScenarios()],
  ['POST', /^\/api\/scenarios$/, (_, b) => scenarios.createScenario(b.id, b.title)],
  ['GET', /^\/api\/scenarios\/([^/]+)\/files$/, ([id]) => scenarios.readScenarioFiles(id)],
  ['PUT', /^\/api\/scenarios\/([^/]+)\/files$/, ([id], b) => scenarios.writeScenarioFiles(id, b)],
  ['POST', /^\/api\/scenarios\/([^/]+)\/agents$/, ([id], b) => scenarios.addAgent(id, b.id, b.name, b.side)],
  ['DELETE', /^\/api\/scenarios\/([^/]+)\/agents\/([^/]+)$/, ([id, agent]) => scenarios.deleteAgent(id, agent)],
  ['GET', /^\/api\/sessions$/, () => sessions.listSessions()],
  ['POST', /^\/api\/sessions$/, (_, b) => sessions.createSession(b)],
  [
    'GET',
    /^\/api\/sessions\/([^/]+)$/,
    ([sid], _, q) => sessions.sessionView(sid, { trainer: q.get('trainer') === '1', engineStatus: engine.status(sid) }),
  ],
  [
    'POST',
    /^\/api\/sessions\/([^/]+)\/messages$/,
    ([sid], b) => {
      engine.postMessage(sid, b.channel, b.text);
      return { ok: true };
    },
  ],
  [
    'POST',
    /^\/api\/sessions\/([^/]+)\/continue$/,
    ([sid], b) => {
      engine.continueTalk(sid, b.channel);
      return { ok: true };
    },
  ],
  ['GET', /^\/api\/sessions\/([^/]+)\/slots$/, ([sid], _, q) => sessions.findSlots(sid, (q.get('participants') || '').split(',').filter(Boolean))],
  ['POST', /^\/api\/sessions\/([^/]+)\/channels$/, ([sid], b) => engine.scheduleMeeting(sid, b)],
  [
    'POST',
    /^\/api\/sessions\/([^/]+)\/meetings\/([^/]+)\/(join|end)$/,
    ([sid, cid, action]) => {
      (action === 'join' ? engine.joinMeeting : engine.endMeeting)(sid, cid);
      return { ok: true };
    },
  ],
  ...[
    // For humans: project actions; each answers at once and lets the engine do the slow part in the background.
    ['estimate', (sid, b) => engine.requestEstimate(sid, b.task)],
    ['assign', (sid, b) => engine.assignTask(sid, b.task, b.who, b.brief)],
    ['team', (sid, b) => engine.setOnProject(sid, b.who, b.onProject)],
    ['decide', (sid, b) => engine.resolveProblem(sid, b.problem, b.option)],
    ['accept', (sid, b) => engine.requestAcceptance(sid, b.milestone)],
    ['rework', (sid, b) => engine.rework(sid, b.task)],
  ].map(([action, fn]) => [
    'POST',
    new RegExp(`^/api/sessions/([^/]+)/project/${action}$`),
    ([sid], b) => {
      fn(sid, b);
      return { ok: true };
    },
  ]),
  [
    'POST',
    /^\/api\/sessions\/([^/]+)\/advance$/,
    ([sid], b) => {
      engine.advanceClock(sid, b.mode);
      return { ok: true };
    },
  ],
  ['PUT', /^\/api\/sessions\/([^/]+)\/notes$/, ([sid], b) => sessions.saveNote(sid, b.charId, b.text)],
  [
    'POST',
    /^\/api\/sessions\/([^/]+)\/end$/,
    ([sid]) => {
      engine.endSession(sid);
      return { ok: true };
    },
  ],
];

function send(res, status, data, type = MIME['.json']) {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(type === MIME['.json'] ? JSON.stringify(data) : data);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 1_000_000) reject(new HttpError(413, 'Za duże żądanie.'));
      else chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new HttpError(400, 'Niepoprawny JSON.'));
      }
    });
    req.on('error', reject);
  });
}

function serveStatic(res, pathname) {
  const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.slice(1));
  const file = path.resolve(config.webDir, rel);
  if (!file.startsWith(config.webDir + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    return send(res, 404, 'Nie znaleziono', 'text/plain; charset=utf-8');
  }
  send(res, 200, fs.readFileSync(file), MIME[path.extname(file)] || 'application/octet-stream');
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (!url.pathname.startsWith('/api/')) return serveStatic(res, url.pathname);
    for (const [method, re, handler] of routes) {
      const m = url.pathname.match(re);
      if (m && req.method === method) {
        const body = method === 'GET' ? {} : await readBody(req);
        return send(res, 200, await handler(m.slice(1).map(decodeURIComponent), body, url.searchParams));
      }
    }
    throw new HttpError(404, 'Nie ma takiego adresu API.');
  } catch (e) {
    if (!(e instanceof HttpError)) console.error(e);
    send(res, e.status || 500, { error: e.message });
  }
});

server.listen(config.port, '127.0.0.1', () => {
  console.log(`Symulator konsultanta: http://localhost:${config.port}`);
  console.log(`Scenariusze: ${config.scenariosDir}`);
  console.log(`Sesje:       ${config.sessionsDir}`);
  console.log(config.fake ? 'Tryb testowy: odpowiedzi bez Claude (SIM_FAKE_CLAUDE=1)' : `Modele: postacie ${config.models.character}, reżyser ${config.models.director}, coach ${config.models.coach}`);
});
