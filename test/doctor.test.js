'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
require('./support/helpers');
const { doctorReport } = require('../lib/doctor');

test('doctor names the terminal, why, and that sessions run here', () => {
  const lines = doctorReport({ PATH: '', TERM: 'xterm-256color', TERM_PROGRAM: 'vscode' }).map(([, t]) => t).join('\n');
  assert.match(lines, /Detected terminal: here — TERM_PROGRAM=vscode/);
  assert.match(lines, /Enter runs sessions in this terminal/);
  assert.match(lines, /TERM_PROGRAM=vscode/);
});

test('doctor flags a detected terminal whose tab command is missing', () => {
  const report = doctorReport({ PATH: '', TERM: 'xterm-256color', VTE_VERSION: '7800', GNOME_TERMINAL_SCREEN: '/x' });
  const missing = report.find(([, t]) => t.startsWith('Tab command'));
  assert.equal(missing[0], false);
  assert.match(missing[1], /not found in PATH/);
});
