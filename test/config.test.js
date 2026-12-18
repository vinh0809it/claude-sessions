'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const os = require('os');
const { parseArgs } = require('../lib/config');

describe('parseArgs', () => {
  test('expands ~ in the folder filter', () => {
    assert.equal(parseArgs(['~/x']).filterPath, path.join(os.homedir(), 'x'));
  });
  test('flags', () => {
    const o = parseArgs(['--empty-trash', '--no-cache', '--named-only']);
    assert.ok(o.emptyTrash && o.noCache && o.namedOnly);
    const p = parseArgs(['--doctor', '--stats', '--export', 'api fix']);
    assert.ok(p.doctor && p.stats);
    assert.equal(p.export, 'api fix');
  });
});

describe('discoverConfigDirs', () => {
  test('lists a folder reached through a symlink or $CLAUDE_CONFIG_DIR once, expanding ~', { skip: process.platform === 'win32' }, () => {
    const { discoverConfigDirs } = require('../lib/config');
    const { makeTmp, rmTmp } = require('./support/helpers');
    const fs = require('fs');
    const home = makeTmp(['.claude/projects', '.claude-work/projects']);
    const oldHome = process.env.HOME;
    try {
      fs.symlinkSync(path.join(home, '.claude'), path.join(home, '.claude-alias'));
      process.env.HOME = home;
      const dirs = discoverConfigDirs({ CLAUDE_CONFIG_DIR: '~/.claude' });
      assert.equal(dirs.length, 2);
      assert.deepEqual(dirs.map(d => path.basename(d)), ['.claude-work', '.claude']);
    } finally { process.env.HOME = oldHome; rmTmp(home); }
  });
});
