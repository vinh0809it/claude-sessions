'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { summarize, summaryLines } = require('../lib/summary');

test('summarize: periods and months by reply day, profiles, folders and heaviest sessions', () => {
  const now = new Date(2026, 11, 18, 12);
  const s = (id, configDir, project) => ({ sessionId: id, title: id, configDir, project });
  const stats = {
    a: { input: 100, cacheWrite: 0, cacheRead: 0, output: 0, cost: 1, days: { '2026-12-18': [60, 0.6], '2026-11-02': [40, 0.4] } },
    b: { input: 10, cacheWrite: 0, cacheRead: 0, output: 0, cost: 0.1, days: { '2026-12-14': [10, 0.1] } },
  };
  const sessions = [s('a', '.claude', '/w/api'), s('b', '.claude-work', '/w/api'), s('c', '.claude', '/w/web')];
  const sum = summarize(sessions, x => stats[x.sessionId] || null, now);
  assert.equal(sum.counted, 2);
  assert.equal(sum.missing, 1);
  const byLabel = rows => Object.fromEntries(rows.map(r => [r.label, [r.sessions, r.tokens]]));
  assert.deepEqual(byLabel(sum.periods), { 'Today': [1, 60], 'Last 7 days': [2, 70], 'Last 30 days': [2, 70], 'All time': [2, 110] });
  assert.deepEqual(byLabel(sum.months), { '2026-12': [2, 70], '2026-11': [1, 40] });
  assert.deepEqual(sum.profiles.map(r => r.label), ['.claude', '.claude-work']);
  assert.deepEqual(byLabel(sum.folders), { '/w/api': [2, 110] });
  assert.deepEqual(sum.top.map(r => r.label), ['a', 'b']);
  assert.ok(summaryLines(sum, 80).some(l => l.includes('All time')));
});
