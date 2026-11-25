'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { makeTmp, rmTmp, writeJsonl } = require('./support/helpers');
const fs = require('fs');
const { sessionStats, fmtTokens, StatsStore } = require('../lib/stats');

const reply = (id, usage, model = 'claude-opus-5-5') => ({
  type: 'assistant', message: { id, model, usage, content: [{ type: 'text', text: 'x' }] },
});

describe('sessionStats', () => {
  test('counts each reply once, includes subagents and turns before /compact', async () => {
    const root = makeTmp([]);
    try {
      const f = path.join(root, 'abc.jsonl');
      const u = { input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 5 };
      writeJsonl(f, [
        reply('m1', u), reply('m1', u),                       // one reply, two content blocks
        { type: 'system', subtype: 'compact_boundary' },
        reply('m2', u, 'claude-sonnet-5-5'),
        reply('m3', u),
      ]);
      writeJsonl(path.join(root, 'abc', 'subagents', 'agent-1.jsonl'), [reply('s1', u, 'claude-haiku-5-5')]);

      const s = await sessionStats(f);
      assert.equal(s.replies, 4);
      assert.deepEqual([s.input, s.cacheWrite, s.cacheRead, s.output], [40, 400, 4000, 20]);
      assert.equal(s.models[0], 'claude-opus-5-5');
      assert.equal(s.models.length, 3);
      assert.ok(s.cost > 0);
      assert.equal(s.unpriced, 0);
    } finally { rmTmp(root); }
  });

  test('a file without usage yields zeros', async () => {
    const root = makeTmp([]);
    try {
      const f = path.join(root, 'x.jsonl');
      writeJsonl(f, [{ type: 'user', message: { content: 'hi' } }]);
      const s = await sessionStats(f);
      assert.equal(s.replies, 0);
      assert.deepEqual(s.models, []);
    } finally { rmTmp(root); }
  });
});

describe('StatsStore', () => {
  const u = { input_tokens: 10, output_tokens: 5 };
  const settled = (store) => new Promise(resolve => {
    const check = () => store.pending ? setTimeout(check, 5) : resolve();
    check();
  });

  test('counts in the background, then again only after a file changes', async () => {
    const root = makeTmp([]);
    try {
      const f = path.join(root, 'abc.jsonl');
      writeJsonl(f, [reply('m1', u)]);
      let updates = 0;
      const store = new StatsStore(() => updates++);
      store.refresh([f]);
      assert.equal(store.get(f), null);
      await settled(store);
      assert.equal(store.get(f).output, 5);

      store.refresh([f]);           // unchanged: nothing to count
      assert.equal(store.pending, 0);

      // A new subagent transcript changes the session's count.
      writeJsonl(path.join(root, 'abc', 'subagents', 'a.jsonl'), [reply('s1', u)]);
      store.refresh([f]);
      assert.equal(store.pending, 1);
      assert.equal(store.get(f).output, 5); // the last count meanwhile
      await settled(store);
      assert.equal(store.get(f).output, 10);

      fs.appendFileSync(f, '\n' + JSON.stringify(reply('m2', u)));
      store.refresh([f]);
      await settled(store);
      assert.equal(store.get(f).replies, 3);
      assert.ok(updates >= 3);
    } finally { rmTmp(root); }
  });
});

describe('fmtTokens', () => {
  test('short forms', () => {
    assert.deepEqual([999, 1234, 56789, 3456789, 45e6, 2.1e9].map(fmtTokens), ['999', '1.2K', '57K', '3.5M', '45M', '2.1B']);
  });
});
