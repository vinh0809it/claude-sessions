'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeTmp, rmTmp } = require('./support/helpers');
const { runningSessions } = require('../lib/running');

const writeEntry = (dir, entry) => {
  fs.mkdirSync(path.join(dir, 'sessions'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'sessions', `${entry.pid}.json`), JSON.stringify(entry));
};

describe('runningSessions', () => {
  test('lists sessions whose process runs; skips dead ones and other files', () => {
    const root = makeTmp(['.claude']);
    try {
      const dir = path.join(root, '.claude');
      writeEntry(dir, { pid: 11, sessionId: 'a', status: 'idle', cwd: '/w' });
      writeEntry(dir, { pid: 12, sessionId: 'b' });
      fs.writeFileSync(path.join(dir, 'sessions', '13.key'), 'x');
      fs.writeFileSync(path.join(dir, 'sessions', '14.json'), '{broken');
      const running = runningSessions([dir, path.join(root, 'missing')], e => e.pid === 11);
      assert.deepEqual([...running], [['a', { pid: 11, status: 'idle', cwd: '/w' }]]);
    } finally { rmTmp(root); }
  });

  test('checks the real process: this one runs, a reused pid does not', () => {
    const root = makeTmp(['.claude']);
    try {
      const dir = path.join(root, '.claude');
      writeEntry(dir, { pid: process.pid, sessionId: 'me' });
      assert.ok(runningSessions([dir]).has('me'));
      if (fs.existsSync(`/proc/${process.pid}/stat`)) {
        writeEntry(dir, { pid: process.pid, sessionId: 'me', procStart: '1' }); // started at another time
        assert.equal(runningSessions([dir]).size, 0);
      }
    } finally { rmTmp(root); }
  });
});
