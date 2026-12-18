'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeTmp, rmTmp, writeJsonl } = require('./support/helpers');
const { sessionMarkdown, exportSession, exportFileName, exportParts } = require('../lib/export');

const user = (content, extra = {}) => ({ type: 'user', message: { role: 'user', content }, ...extra });
const assistant = (id, content) => ({ type: 'assistant', message: { id, role: 'assistant', content } });

describe('exportParts', () => {
  test('slash commands, injected text and tool calls', () => {
    assert.deepEqual(exportParts(user('<command-name>/model</command-name>\n<command-args>opus</command-args>')),
      [{ kind: 'text', text: '`/model opus`' }]);
    assert.deepEqual(exportParts(user([{ type: 'text', text: '<system-reminder>x</system-reminder>' }])), []);
    assert.deepEqual(exportParts(user([{ type: 'tool_result', content: 'out' }])), []);
    const [tool] = exportParts(assistant('m', [{ type: 'tool_use', name: 'Bash', input: { command: 'ls  -la\n`x`' } }]));
    assert.equal(tool.text, "**Bash** `ls -la 'x'`");
  });
});

describe('sessionMarkdown', () => {
  test('one heading per turn; thinking, meta, subagent turns and results left out; compaction noted', async () => {
    const root = makeTmp([]);
    try {
      const f = path.join(root, 's.jsonl');
      writeJsonl(f, [
        user('fix the bug', { timestamp: '2026-12-01T10:00:00Z' }),
        assistant('m1', [{ type: 'thinking', thinking: 'secret' }]),
        assistant('m1', [{ type: 'text', text: 'Looking.' }]),
        assistant('m1', [{ type: 'tool_use', name: 'Read', input: { file_path: '/a.js' } }]),
        user([{ type: 'tool_result', content: 'file body' }]),
        assistant('m2', [{ type: 'text', text: 'Fixed.' }]),
        user('meta', { isMeta: true }),
        user('side', { isSidechain: true }),
        { type: 'system', subtype: 'compact_boundary' },
        user('summary of before', { isCompactSummary: true }),
        user('thanks'),
      ]);
      const md = await sessionMarkdown({ jsonlPath: f, title: 'api/fix', sessionId: 'abc', project: '/w/api', configDir: '.claude' });
      assert.match(md, /^# api\/fix\n/);
      assert.equal(md.match(/## Claude/g).length, 1);
      assert.equal(md.match(/## You/g).length, 2);
      assert.match(md, /Looking\.\n\n- \*\*Read\*\* `\/a\.js`\n\nFixed\./);
      assert.match(md, /compacted/);
      for (const hidden of ['secret', 'file body', 'meta', 'side', 'summary of before']) assert.ok(!md.includes(hidden), hidden);
    } finally { rmTmp(root); }
  });

  test('exportSession never overwrites a file', async () => {
    const root = makeTmp([]);
    try {
      const f = path.join(root, 's.jsonl');
      writeJsonl(f, [user('hi')]);
      const out = path.join(root, 'out', 'x.md');
      await exportSession({ jsonlPath: f, sessionId: 'abc' }, out);
      assert.match(fs.readFileSync(out, 'utf8'), /hi/);
      await assert.rejects(exportSession({ jsonlPath: f, sessionId: 'abc' }, out), /already exists/);
    } finally { rmTmp(root); }
  });
});

test('exportFileName', () => {
  assert.equal(exportFileName({ title: 'api/fix: login?', sessionId: 'x' }), 'api-fix-login.md');
  assert.equal(exportFileName({ title: null, sessionId: 'abc' }), 'abc.md');
});
