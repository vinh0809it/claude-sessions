'use strict';

// Reading Claude Code session files (~/.claude*/projects/<encoded-path>/<id>.jsonl)
// and listing them.

const fs   = require('fs');
const path = require('path');
const { discoverConfigDirs } = require('./config');
const { MAX_DIR_NAME, encodePathToDir, isWithin } = require('./paths');
const { shortenPath } = require('./format');
const { clean } = require('./text');
const { createCache } = require('./cache');

// Session files can reach hundreds of MB. Everything we need sits near the
// start (cwd, first prompt) or the end (latest title, recent messages).
const HEAD_BYTES = 256 * 1024;
const TAIL_BYTES = 256 * 1024;
// A first line longer than HEAD_BYTES (a pasted image) is read up to this far.
const MAX_HEAD_BYTES = 8 * 1024 * 1024;

// Text Claude Code injects into user turns (reminders, slash-command echoes, hook output).
const WRAPPER_RE = /^<(system-reminder|command-|local-command-|user-prompt-submit-hook|bash-|task-notification|pasted_content)/;

// ─── File reading ────────────────────────────────────────────────────────────

/** First `head` and last `tail` bytes of a file, as complete lines only. */
function readEdges(file, head = HEAD_BYTES, tail = TAIL_BYTES) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    if (size <= head + tail) {
      const buf = Buffer.alloc(size);
      fs.readSync(fd, buf, 0, size, 0);
      const lines = buf.toString('utf8').split('\n');
      return { headLines: lines, tailLines: lines, whole: true };
    }
    let headLines = [];
    if (head > 0) {
      // Grow the head until `head` bytes follow the first line, so a huge first
      // line (a pasted image) doesn't hide the metadata after it.
      let hb;
      for (let n = head; ; n *= 2) {
        n = Math.min(n, size, MAX_HEAD_BYTES);
        hb = Buffer.alloc(n);
        fs.readSync(fd, hb, 0, n, 0);
        const firstNl = hb.indexOf(0x0a);
        if ((firstNl >= 0 && n - firstNl >= head) || n >= size || n >= MAX_HEAD_BYTES) break;
      }
      headLines = hb.toString('utf8').split('\n').slice(0, -1); // drop the partial last line
    }
    const tb = Buffer.alloc(tail);
    fs.readSync(fd, tb, 0, tail, size - tail);
    return {
      headLines,
      tailLines: tb.toString('utf8').split('\n').slice(1), // drop the partial first line
      whole: false,
    };
  } finally { fs.closeSync(fd); }
}

function parseLine(line) {
  if (!line) return null;
  if (line.charCodeAt(0) === 0xfeff) line = line.slice(1); // UTF-8 BOM
  try {
    const r = JSON.parse(line);
    return r && typeof r === 'object' ? r : null;
  } catch { return null; }
}

const str = v => typeof v === 'string' && v ? v : null;

/** Human-typed text of a user/assistant record; '' for tool results, meta and injected text. */
function messageText(record) {
  if (!record || record.isMeta || !record.message) return '';
  const c = record.message.content;
  const parts = typeof c === 'string' ? [c]
    : Array.isArray(c) ? c.filter(x => x?.type === 'text' && typeof x.text === 'string').map(x => x.text) : [];
  return parts.map(t => t.trim()).filter(t => t && !WRAPPER_RE.test(t)).join(' ');
}

/** A pr-link record as { number, url, repo }, or null. */
function prOf(r) {
  if (r?.type !== 'pr-link' || !str(r.prUrl) || !/^https?:\/\//.test(r.prUrl)) return null;
  return { number: Number.isInteger(r.prNumber) ? r.prNumber : null, url: clean(r.prUrl), repo: clean(str(r.prRepository)) || null };
}

/**
 * Title, first prompt, working directory, start time, git branch (the latest
 * one recorded) and linked pull requests of a session file.
 */
function readSession(jsonlPath) {
  let title = null, firstUserMessage = null, cwd = null, timestamp = null, branch = null;
  const prs = new Map(); // url → pr
  const result = () => ({ title: clean(title) || null, firstUserMessage, cwd, timestamp, branch, prs: [...prs.values()] });
  let edges;
  try { edges = readEdges(jsonlPath); }
  catch { return result(); }
  const takeBranch = r => { if (str(r.gitBranch)) branch = clean(r.gitBranch); };
  const takePr = r => { const pr = prOf(r); if (pr) prs.set(pr.url, pr); };

  for (const line of edges.headLines) {
    const r = parseLine(line);
    if (!r) continue;
    takeBranch(r);
    takePr(r);
    if (r.type === 'custom-title' && str(r.customTitle)) title = r.customTitle;
    if (!firstUserMessage && r.type === 'user') {
      const text = clean(messageText(r));
      if (text) firstUserMessage = [...text].slice(0, 80).join('');
    }
    if (!cwd) cwd = str(r.cwd);
    if (!timestamp && (str(r.timestamp) || Number.isFinite(r.timestamp))) timestamp = r.timestamp;
  }
  if (!edges.whole) {
    // Claude Code re-emits custom-title and pr-link throughout the file; the last title wins.
    for (const line of edges.tailLines) {
      if (line.includes('"pr-link"')) takePr(parseLine(line));
      if (!line.includes('"custom-title"')) continue;
      const r = parseLine(line);
      if (r?.type === 'custom-title' && str(r.customTitle)) title = r.customTitle;
    }
    // Most records carry the branch; the last one is current.
    for (let i = edges.tailLines.length - 1; i >= 0; i--) {
      if (!edges.tailLines[i].includes('"gitBranch"')) continue;
      const r = parseLine(edges.tailLines[i]);
      if (r && str(r.gitBranch)) { takeBranch(r); break; }
    }
  }
  return result();
}

/** The last `n` human-readable messages, oldest first. */
function readRecentMessages(jsonlPath, n = 8) {
  let lines;
  try { lines = readEdges(jsonlPath, 0, TAIL_BYTES).tailLines; } catch { return []; }
  const out = [];
  for (let i = lines.length - 1; i >= 0 && out.length < n; i--) {
    const r = parseLine(lines[i]);
    if (!r || (r.type !== 'user' && r.type !== 'assistant')) continue;
    const text = clean(messageText(r));
    if (text) out.push({ role: r.type, text });
  }
  return out.reverse();
}

// ─── Metadata cache ──────────────────────────────────────────────────────────
// readSession results keyed by path, valid while the file's size and mtime match.
// Bump the version when readSession's output changes, so old entries are dropped.

const cache = createCache('index.json', 4);
const fileSig = stat => `${stat.size}:${stat.mtimeMs}`;

function readSessionCached(jsonlPath, stat) {
  const hit = cache.get(jsonlPath, fileSig(stat));
  if (hit) return hit;
  const meta = readSession(jsonlPath);
  cache.set(jsonlPath, fileSig(stat), meta);
  return meta;
}

// ─── Scanning ────────────────────────────────────────────────────────────────

/**
 * True when Claude Code would store sessions started in `cwd` in folder
 * `folderName`. Windows paths are case-insensitive ("c:\\x" and "C:\\x" are the
 * same directory), so the comparison is too.
 */
function belongsTo(cwd, folderName, windows = process.platform === 'win32') {
  const fold = s => windows ? s.toLowerCase() : s;
  const encoded = fold(encodePathToDir(cwd));
  folderName = fold(folderName);
  return encoded === folderName
    // Long names are cut and given a hash suffix; compare the kept prefix.
    || (encoded.length > MAX_DIR_NAME && folderName.startsWith(encoded.slice(0, MAX_DIR_NAME)));
}

/**
 * The real path of a projects/ folder: its .project-path hint, else the cwd of
 * a session that belongs to it, else null. A session's cwd alone is not enough:
 * moved sessions keep the cwd they were started in.
 */
function folderPath(folderDir, folderName, files) {
  try {
    const hint = fs.readFileSync(path.join(folderDir, '.project-path'), 'utf8').trim();
    if (hint) return hint;
  } catch {}
  return files.find(f => f.meta.cwd && belongsTo(f.meta.cwd, folderName))?.meta.cwd ?? null;
}

/** Session files of a projects/ folder with their (cached) metadata. */
function readFolder(folderDir, livePaths) {
  let names;
  try { names = fs.readdirSync(folderDir).filter(f => f.endsWith('.jsonl')); } catch { return null; }
  const files = [];
  for (const name of names) {
    const jsonlPath = path.join(folderDir, name);
    try {
      const stat = fs.statSync(jsonlPath);
      livePaths?.add(jsonlPath);
      files.push({ name, jsonlPath, mtime: stat.mtime, size: stat.size, meta: readSessionCached(jsonlPath, stat) });
    } catch {}
  }
  return files;
}

/**
 * All sessions in one config dir, newest first. Each session file's path is
 * added to `livePaths` so the cache can drop stale entries.
 */
function scanConfigDir(configDir, filterPath, livePaths = new Set()) {
  const projectsDir = path.join(configDir, 'projects');
  let folders;
  try { folders = fs.readdirSync(projectsDir); } catch { return []; }
  const results = [];

  for (const folderName of folders) {
    const folderDir = path.join(projectsDir, folderName);
    const files = readFolder(folderDir, livePaths);
    if (!files) continue;

    const dirPath = folderPath(folderDir, folderName, files);
    for (const { name, jsonlPath, mtime, size, meta } of files) {
      const project = dirPath || meta.cwd || folderName;
      // A project known only by its encoded folder name is not a path: it can't be inside one.
      if (filterPath && !(path.isAbsolute(project) && isWithin(project, filterPath))) continue;
      results.push({
        configDir:     path.basename(configDir),
        configDirPath: configDir,
        project,
        sessionId:     name.replace(/\.jsonl$/, ''),
        title:         meta.title,
        firstMessage:  meta.firstUserMessage,
        branch:        meta.branch ?? null,
        prs:           meta.prs ?? [],
        lastModified:  mtime,
        timestamp:     meta.timestamp,
        size,
        jsonlPath,
      });
    }
  }
  return results.sort((a, b) => b.lastModified - a.lastModified);
}

/** Sessions from `opts.dir` or every discovered config dir, honoring the CLI filters. */
function loadSessions(opts) {
  const dirs = opts.dir ? [path.resolve(opts.dir)] : discoverConfigDirs();
  if (dirs.length === 0 && !opts.quiet) {
    process.stderr.write('No Claude Code config directories found (looked for ~/.claude* and $CLAUDE_CONFIG_DIR)\n');
  }
  const live = new Set();
  const all  = dirs.flatMap(d => scanConfigDir(d, opts.filterPath, live));
  cache.save(opts.filterPath || opts.dir ? null : live); // only prune after a full scan
  return opts.namedOnly ? all.filter(s => s.title) : all;
}

/** The real path of the projects/ folder `folderDir` (see folderPath), or null. */
function projectPathOf(folderDir) {
  return folderPath(folderDir, path.basename(folderDir), readFolder(folderDir) || []);
}

/**
 * Project folders of a config dir whose real path is known, sorted by path.
 * Folders without one (e.g. holding only memory/) can't be shown meaningfully
 * and are left out; a path can still be typed in the picker.
 */
function listProjectFolders(configDirPath) {
  const projectsDir = path.join(configDirPath, 'projects');
  let entries;
  try { entries = fs.readdirSync(projectsDir, { withFileTypes: true }); } catch { return []; }
  const folders = [];
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const projectPath = projectPathOf(path.join(projectsDir, e.name));
    if (projectPath) folders.push({ projectDirName: e.name, projectPath, displayPath: shortenPath(projectPath) });
  }
  return folders.sort((a, b) => a.displayPath.localeCompare(b.displayPath));
}

/**
 * Sessions matching `query` for "-o", best kind of match first: exact title or
 * id, then id prefix (only for id-like queries: 8+ hex characters or dashes, so
 * a word like "feed" or "cafe" is not taken for one), then title, first
 * message, folder containing it (case-insensitive). Returns only the best kind
 * found, newest first.
 */
/**
 * Whether a lowercased query matches the session's git branch or a linked
 * pull request: its URL, "#123", or "owner/repo#123".
 */
function matchesGitRef(s, q) {
  if (!q) return false;
  if ((s.branch || '').toLowerCase().includes(q)) return true;
  return (s.prs || []).some(pr => pr.url.toLowerCase().includes(q) ||
    (pr.number !== null && (q === `#${pr.number}` || q === `${(pr.repo || '').toLowerCase()}#${pr.number}`)));
}

function findSessions(sessions, query) {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const has = (v) => (v || '').toLowerCase().includes(q);
  const idLike = /^[0-9a-f-]{8,}$/.test(q);
  const tiers = [
    s => (s.title || '').toLowerCase() === q || s.sessionId === q,
    s => idLike && s.sessionId.startsWith(q),
    s => has(s.title),
    s => has(s.firstMessage),
    s => has(s.project),
    s => matchesGitRef(s, q),
  ];
  for (const test of tiers) {
    const hits = sessions.filter(test);
    if (hits.length) return hits.sort((a, b) => b.lastModified - a.lastModified);
  }
  return [];
}

const SORTS = ['date', 'size', 'name', 'tokens'];

/**
 * Sorts within each profile, keeping profiles in their original order.
 * `tokensOf(session)` gives the total tokens for the "tokens" sort (-1: unknown).
 */
function sortSessions(sessions, mode, isPinned = () => false, tokensOf = () => -1) {
  const order = new Map();
  for (const s of sessions) if (!order.has(s.configDir)) order.set(s.configDir, order.size);
  const compare = {
    date: (a, b) => b.lastModified - a.lastModified,
    size: (a, b) => b.size - a.size,
    tokens: (a, b) => (tokensOf(b) - tokensOf(a)) || (b.lastModified - a.lastModified),
    name: (a, b) => (a.title || a.firstMessage || '~').localeCompare(b.title || b.firstMessage || '~'),
  }[mode];
  return [...sessions].sort((a, b) =>
    (order.get(a.configDir) - order.get(b.configDir)) ||
    (isPinned(b.sessionId) - isPinned(a.sessionId)) || // pinned first within a profile
    compare(a, b));
}

module.exports = {
  cache, matchesGitRef, prOf, messageText, readSession, readRecentMessages, scanConfigDir, loadSessions, findSessions, belongsTo, projectPathOf, listProjectFolders, SORTS, sortSessions,
};
