'use strict';

const path = require('path');
const { version } = require('../package.json');
const { groupTitle } = require('./ansi');
const { USAGE, parseArgs, discoverConfigDirs } = require('./config');
const { fmtAgo, fmtDate, fmtSize, shortenPath } = require('./format');
const { pad, trunc } = require('./text');
const { loadSessions, findSessions } = require('./sessions');
const { options: cacheOptions } = require('./cache');
const { resumePlan, runHere } = require('./launch');
const { emptyTrash } = require('./operations');
const { App } = require('./tui/app');
const { StatsStore, sessionStats } = require('./stats');
const { summarize, summaryLines } = require('./summary');
const { sessionMarkdown } = require('./export');
const { runningSessions } = require('./running');
const { printDoctor } = require('./doctor');

/** Color helper for plain output: styled only when writing to a terminal. */
function color(code, s) {
  return process.stdout.isTTY && !process.env.NO_COLOR ? `\x1b[${code}m${s}\x1b[0m` : s;
}

/** Sessions grouped by profile and project, for --list or piped output. */
function printList(sessions) {
  if (!sessions.length) { console.log('No sessions found.'); return; }
  let lastConfig = null, lastProject = null;
  for (const s of sessions) {
    if (s.configDir !== lastConfig) {
      if (lastConfig) console.log();
      console.log(color('1;36', `[${s.configDir}]`));
      lastConfig = s.configDir;
      lastProject = null;
    }
    if (s.project !== lastProject) {
      console.log(color('33', `  ${shortenPath(s.project)}`));
      lastProject = s.project;
    }
    const label = s.title
      ? groupTitle(s.title, '1;32', color)
      : color('2', `(${trunc(s.firstMessage || 'untitled', 60)})`);
    console.log(`    ${label}  ${color('2', `${fmtDate(s.lastModified)}  ${fmtSize(s.size)}`)}`);
    console.log(color('2', `    id: ${s.sessionId}`));
  }
}

function printJson(sessions) {
  const out = sessions.map(({ jsonlPath: _j, configDirPath: _c, ...rest }) => rest);
  console.log(JSON.stringify(out, null, 2));
}

/** The one session matching `query`, or null after saying why (none, or several: listed). */
function pickOne(sessions, query) {
  const hits = findSessions(sessions, query);
  if (!hits.length) { console.error(`No session matches "${query}".`); return null; }
  if (hits.length > 1) {
    console.error(`${hits.length} sessions match "${query}"; be more specific, or use an id:`);
    for (const s of hits.slice(0, 15)) {
      const label = s.title || `(${s.firstMessage || ''})`;
      console.error(`  ${pad(trunc(label, 40), 40)}  ${color('33', shortenPath(s.project))}  ${color('2', `${fmtAgo(s.lastModified)}  ${s.sessionId}`)}`);
    }
    return null;
  }
  return hits[0];
}

/** "-o <query>": resumes the one matching session here. Returns the exit code. */
function openByQuery(sessions, query) {
  const hit = pickOne(sessions, query);
  if (!hit) return 1;
  const running = runningSessions(discoverConfigDirs()).get(hit.sessionId);
  if (running) console.error(`Note: this session is already open in another claude (pid ${running.pid}).`);
  const plan = resumePlan(hit);
  if (!plan.cwd) { console.error(`Project folder not found: ${shortenPath(hit.project)}`); return 1; }
  const run = runHere(plan);
  if (!run.ok) { console.error(run.msg); return 1; }
  return 0;
}

/** --stats: counts every session (cached counts are reused), then prints the summary. */
async function printStats(sessions) {
  const store = new StatsStore();
  store.refresh(sessions.map(s => s.jsonlPath), { all: true });
  if (store.pending && process.stderr.isTTY) process.stderr.write(`Counting tokens in ${store.pending} sessions…\n`);
  await store.idle();
  const sum = summarize(sessions, s => store.get(s.jsonlPath));
  const style = (kind, t) => kind === 'heading' ? color('1;36', t) : kind === 'dim' ? color('2', t) : t;
  console.log(summaryLines(sum, process.stdout.columns || 100, style).join('\n').replace(/^\n/, ''));
}

/** --export <query>: the matching session as Markdown on stdout. Returns the exit code. */
async function printExport(sessions, query) {
  const hit = pickOne(sessions, query);
  if (!hit) return 1;
  process.stdout.write(await sessionMarkdown(hit, { stats: await sessionStats(hit.jsonlPath) }));
  return 0;
}

function main(argv = process.argv.slice(2)) {
  // Output piped into `head` & co. may be cut off; that's not an error.
  process.stdout.on('error', e => { if (e.code === 'EPIPE') process.exit(0); throw e; });
  const opts = parseArgs(argv);
  if (opts.version) { console.log(version); return; }
  if (opts.help)    { console.log(USAGE); return; }
  if (opts.noCache) cacheOptions.enabled = false;
  if (opts.doctor) { process.exitCode = printDoctor(color); return; }

  if (opts.emptyTrash) {
    const dirs = opts.dir ? [path.resolve(opts.dir)] : discoverConfigDirs();
    console.log(`Freed ${fmtSize(emptyTrash(dirs))}`);
    return;
  }

  const sessions = loadSessions(opts);
  if (opts.open !== null) { process.exitCode = openByQuery(sessions, opts.open); return; }
  if (opts.export !== null) { printExport(sessions, opts.export).then(code => { process.exitCode = code; }); return; }
  if (opts.stats) { printStats(sessions); return; }
  if (opts.json) { printJson(sessions); return; }
  const interactive = process.stdout.isTTY && process.stdin.isTTY && process.env.TERM !== 'dumb';
  if (opts.list || !interactive) {
    // Git Bash's mintty without ConPTY gives node pipes, not a terminal.
    if (!opts.list && process.platform === 'win32' && process.env.MSYSTEM && !process.stdin.isTTY) {
      process.stderr.write('No terminal input here (mintty). For the TUI, run: winpty claude-sessions, or use Windows Terminal.\n');
    }
    printList(sessions);
    return;
  }
  new App(sessions, opts).start();
}

module.exports = { main };
