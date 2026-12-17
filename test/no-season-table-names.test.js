// No table name is built from a season. Past seasons are read through the <entity>_at views
// with the season bound (models/seasonAt.js, migrations/season-history.sql); splicing it into
// an identifier (team<season>) is what the views replaced. It meant a season with no archive
// was `relation does not exist`, a process kill before the guards, and the only defence was
// checking the name first. Each reader was written that way once, so a copy from an older
// handler is the likely way it comes back.
//
// tools/season-history-backfill.js is exempt: it reads the old archives, by name, to copy
// them, and goes when they are dropped.

const { it } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DIRS = ['models', 'controllers', 'middleware', 'utils', 'tools'];
const EXEMPT = new Set(['tools/season-history-backfill.js']);
const ENTITY = '(team|club|division|player|venue|lewis)';
const PATTERNS = [
  new RegExp(`['"\`]${ENTITY}['"\`]\\s*\\+`),        // 'team' + season
  new RegExp(`\`${ENTITY}\\$\\{`),                    // `team${season}`
  new RegExp(`${ENTITY}'\\s*\\|\\|\\s*s\\.name`),     // 'team' || s.name
];

function files(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(d => {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) return d.name === 'node_modules' || d.name === 'generated' ? [] : files(p);
    return /\.(js|mjs|cjs)$/.test(d.name) ? [p] : [];
  });
}

it('nothing builds a table name from a season', () => {
  const found = [];
  for (const dir of DIRS) {
    for (const file of files(path.join(ROOT, dir))) {
      const rel = path.relative(ROOT, file);
      if (EXEMPT.has(rel)) continue;
      fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
        if (PATTERNS.some(p => p.test(line))) found.push(`${rel}:${i + 1}: ${line.trim().slice(0, 100)}`);
      });
    }
  }
  assert.deepStrictEqual(found, [], 'join the <entity>_at view with the season bound (models/seasonAt.js)');
});

it('the guard catches each form it is for', () => {
  for (const line of ['${sql ("team" + season)}', "sql('player' + name)", '`lewis${season}`', "'team' || s.name"]) {
    assert.ok(PATTERNS.some(p => p.test(line)), line);
  }
});
