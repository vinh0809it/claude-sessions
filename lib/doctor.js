'use strict';

// `claude-sessions --doctor`: what the tool sees about this machine, to tell
// why sessions open where they do (new tab or here) and what to change.

const fs   = require('fs');
const os   = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { version } = require('../package.json');
const { discoverConfigDirs } = require('./config');
const { explainTerminal, tabCommand, findClaude } = require('./launch');
const { runningSessions } = require('./running');
const { settings } = require('./settings');
const { shortenPath } = require('./format');
const { G } = require('./ansi');

// Variables that decide the terminal (see launch.explainTerminal).
const TERMINAL_VARS = [
  'CLAUDE_SESSIONS_TERMINAL', 'CLAUDE_SESSIONS_OPEN_CMD', 'TERM', 'TERM_PROGRAM', 'TMUX', 'STY', 'ZELLIJ',
  'KITTY_WINDOW_ID', 'WEZTERM_PANE', 'VTE_VERSION', 'PTYXIS_VERSION', 'GNOME_TERMINAL_SCREEN',
  'TERMINATOR_UUID', 'TILIX_ID', 'KONSOLE_VERSION', 'TERMINAL_EMULATOR', 'WT_SESSION', 'SSH_TTY', 'SHELL',
];

/** Absolute path of a command found in PATH, or null. */
function which(cmd, env = process.env) {
  if (path.isAbsolute(cmd)) return fs.existsSync(cmd) ? cmd : null;
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  for (const dir of (env.PATH || '').split(path.delimiter).filter(Boolean)) {
    for (const ext of exts) {
      const p = path.join(dir, cmd + ext);
      try { if (fs.statSync(p).isFile()) return p; } catch {}
    }
  }
  return null;
}

/** kitty only opens tabs with remote control on; `kitty @ ls` tells. */
function kittyRemoteControl() {
  const r = spawnSync('kitty', ['@', 'ls'], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 3000 });
  if (r.error) return r.error.code === 'ENOENT' ? 'kitty not found' : r.error.message;
  return r.status === 0 ? null : (r.stderr?.toString().trim().split('\n')[0] || `exit ${r.status}`);
}

/** The report as [ok, text] lines: ok is true (fine), false (a problem) or null (information). */
function doctorReport(env = process.env) {
  const lines = [];
  const add = (ok, text) => lines.push([ok, text]);

  add(null, `claude-sessions ${version} · node ${process.version} · ${process.platform} ${os.release()}`);

  // Where sessions open.
  const setting = settings.get('terminal');
  const openCommand = settings.get('openCommand');
  const detected = explainTerminal(env);
  const target = setting === 'auto' ? detected.terminal : setting;
  add(null, `Open sessions in (setting): ${setting}${setting === 'auto' ? '' : ' (set in Settings)'}`);
  add(target !== 'here' || null, `Detected terminal: ${detected.terminal} — ${detected.reason}`);
  if (openCommand) {
    add(null, `Custom open command: ${openCommand}${target === 'here' ? ' (not used: the terminal is "here")' : ''}`);
  } else if (target !== 'here') {
    const command = tabCommand(target, { cwd: os.homedir(), args: [], configDirPath: '', title: 'x' }, 'claude', env);
    const bin = command && which(command[0], env);
    add(!!bin, command ? `Tab command: ${command[0]}${bin ? ` (${bin})` : ' — not found in PATH, so sessions open here'}` : 'No tab command for this terminal');
    if (bin && target === 'kitty') {
      const err = kittyRemoteControl();
      const hint = /remote control/i.test(err || '') ? ' — add "allow_remote_control yes" to kitty.conf and restart kitty' : '';
      add(!err, err ? `kitty remote control: ${err}${hint}` : 'kitty remote control: on');
    }
  }
  if (target === 'here' && !openCommand) {
    add(null, 'Enter runs sessions in this terminal. For new tabs, pick your terminal in Settings (,), or set a');
    add(null, '  custom open command there (examples: README, "Custom open command").');
  }

  // claude itself.
  const claude = findClaude(env);
  add(!!claude, claude ? `claude: ${claude}` : 'claude: not found (looked in PATH, ~/.claude/local, ~/.local/bin)');

  // Profiles and running sessions.
  const dirs = discoverConfigDirs();
  if (!dirs.length) add(false, 'No Claude Code profiles found (no ~/.claude*/projects)');
  for (const d of dirs) {
    let folders = 0;
    try { folders = fs.readdirSync(path.join(d, 'projects')).length; } catch {}
    add(true, `Profile: ${shortenPath(d)} (${folders} project folder${folders === 1 ? '' : 's'})`);
  }
  const running = runningSessions(dirs);
  add(null, `Running sessions: ${running.size}${running.size ? ` (pids ${[...running.values()].map(r => r.pid).join(', ')})` : ''}`);

  add(null, `Settings: ${shortenPath(settings.file)}`);
  add(null, `Cache: ${shortenPath(path.dirname(require('./sessions').cache.file))}`);

  add(null, 'Environment:');
  for (const k of TERMINAL_VARS) if (env[k] !== undefined) add(null, `  ${k}=${env[k]}`);
  return lines;
}

/** Prints the report; returns the exit code (1 when something is wrong). */
function printDoctor(color = (_, s) => s) {
  const lines = doctorReport();
  for (const [ok, text] of lines) {
    const mark = ok === true ? color('32', G.check) : ok === false ? color('31', G.cross) : ' ';
    console.log(`${mark} ${text}`);
  }
  return lines.some(([ok]) => ok === false) ? 1 : 0;
}

module.exports = { doctorReport, printDoctor, which };
