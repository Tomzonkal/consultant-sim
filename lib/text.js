// ### For humans
// - Tiny parsers for the markdown files people edit by hand.
// - Frontmatter (`key: value` between `---` lines), `## Section` blocks, and `- a | b | c` list lines.
// - Section lookup ignores case and Polish diacritics, so "## Sekrety" and "## sekrety" both work.

export function normalize(s) {
  return String(s)
    .toLowerCase()
    .replace(/ł/g, 'l')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .trim();
}

export function parseFrontmatter(text) {
  const m = String(text).match(/^﻿?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/);
  if (!m) return { meta: {}, body: String(text) };
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^\s*([\w-]+)\s*:\s*(.*?)\s*$/);
    if (kv) meta[kv[1]] = kv[2].replace(/^(["'])(.*)\1$/, '$2');
  }
  return { meta, body: m[2] };
}

export function parseSections(body) {
  const sections = [];
  let current = null;
  for (const line of String(body).split(/\r?\n/)) {
    const h = line.match(/^##\s+(.+?)\s*$/);
    if (h) {
      current = { title: h[1], key: normalize(h[1]), lines: [] };
      sections.push(current);
    } else if (current) {
      current.lines.push(line);
    }
  }
  return sections.map(({ title, key, lines }) => ({ title, key, content: lines.join('\n').trim() }));
}

// First section whose normalized title starts with one of the given prefixes.
export function section(sections, ...prefixes) {
  const wanted = prefixes.map(normalize);
  const hit = sections.find((s) => wanted.some((p) => s.key.startsWith(p)));
  return hit ? hit.content : '';
}

export function listItems(content) {
  return String(content)
    .split(/\r?\n/)
    .map((l) => l.match(/^\s*[-*]\s+(.*\S)\s*$/))
    .filter(Boolean)
    .map((m) => m[1]);
}

export function clamp(n, lo, hi) {
  return Math.max(lo, Math.min(hi, n));
}
