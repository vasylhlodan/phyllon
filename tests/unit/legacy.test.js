import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { migrateConfigDir, migrateAppData, migratePinsFile } from '../../server/legacy.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'phyllon-legacy-'));

test('config dir from the earlier name is copied, never overwritten', () => {
  const home = tmp();
  fs.mkdirSync(path.join(home, 'quire', 'state', 'x'), { recursive: true });
  fs.writeFileSync(path.join(home, 'quire', 'settings.json'), '{"a":1}');
  fs.writeFileSync(path.join(home, 'quire', 'state', 'x', 'runs.json'), '[]');
  const next = path.join(home, 'phyllon');
  assert.equal(migrateConfigDir(next), true);
  assert.equal(fs.readFileSync(path.join(next, 'settings.json'), 'utf8'), '{"a":1}');
  assert.ok(fs.existsSync(path.join(next, 'state', 'x', 'runs.json')));
  assert.ok(fs.existsSync(path.join(home, 'quire', 'settings.json')), 'old data is left in place');
  fs.writeFileSync(path.join(next, 'settings.json'), '{"a":2}');
  assert.equal(migrateConfigDir(next), false);
  assert.equal(fs.readFileSync(path.join(next, 'settings.json'), 'utf8'), '{"a":2}');
});

test('desktop app data and pins migrate', () => {
  const support = tmp();
  fs.mkdirSync(path.join(support, 'Quire', 'settings'), { recursive: true });
  fs.writeFileSync(path.join(support, 'Quire', 'quire-app.json'), '{"vault":"/n"}');
  fs.writeFileSync(path.join(support, 'Quire', 'settings', 's.json'), '{}');
  const ud = path.join(support, 'Phyllon');
  assert.equal(migrateAppData(ud), true);
  assert.equal(fs.readFileSync(path.join(ud, 'phyllon-app.json'), 'utf8'), '{"vault":"/n"}');
  assert.ok(fs.existsSync(path.join(ud, 'settings', 's.json')));
  const notes = tmp();
  fs.writeFileSync(path.join(notes, 'quire-pins.json'), '{"pinned":[]}');
  assert.equal(migratePinsFile(notes, 'phyllon-pins.json'), true);
  assert.ok(fs.existsSync(path.join(notes, 'phyllon-pins.json')));
});
