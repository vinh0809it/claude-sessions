'use strict';

// Token usage of a session, from the `usage` Claude Code records on each reply.
//
// - A reply is written as several lines (one per content block) that repeat
//   the same usage, so replies are counted once, by message id.
// - Subagents keep their own transcripts in <id>/subagents/*.jsonl; they count.
// - /compact keeps earlier turns in the file, so they count too. A session
//   continued in a new file only covers that file's part.

const fs   = require('fs');
const path = require('path');
const { StringDecoder } = require('string_decoder');
const { createCache } = require('./cache');
const { replyCost, fmtUsd } = require('./pricing');
const { prOf } = require('./sessions');

const CHUNK_BYTES = 1024 * 1024;

/**
 * Calls onLine for each line of a file, reading it in chunks. Stops early when
 * onLine returns false or `signal` aborts. A line split over many chunks is
 * joined once, so a huge single line costs linear time.
 */
async function eachLine(file, onLine, { signal } = {}) {
  const handle = await fs.promises.open(file, 'r');
  try {
    const buf = Buffer.alloc(CHUNK_BYTES);
    const decoder = new StringDecoder('utf8'); // keeps a character split across chunks whole
    let pending = [];                           // pieces of the current, unfinished line
    for (;;) {
      if (signal?.aborted) return;
      const { bytesRead } = await handle.read(buf, 0, CHUNK_BYTES, null);
      const text = bytesRead ? decoder.write(buf.subarray(0, bytesRead)) : decoder.end();
      let start = 0;
      for (let nl = text.indexOf('\n'); nl !== -1; nl = text.indexOf('\n', start)) {
        pending.push(text.slice(start, nl));
        const line = pending.length === 1 ? pending[0] : pending.join('');
        pending = [];
        start = nl + 1;
        if (onLine(line) === false) return;
      }
      if (start < text.length) pending.push(text.slice(start));
      if (!bytesRead) {
        if (pending.length) onLine(pending.join(''));
        return;
      }
    }
  } finally { await handle.close(); }
}

function subagentFiles(jsonlPath) {
  const dir = path.join(jsonlPath.replace(/\.jsonl$/, ''), 'subagents');
  try { return fs.readdirSync(dir).filter(f => f.endsWith('.jsonl')).sort().map(f => path.join(dir, f)); }
  catch { return []; }
}

/**
 * Token totals of a session and its subagents:
 * { input, cacheWrite, cacheRead, output, replies, models: [most used first],
 *   cost: USD at API prices, unpriced: replies of models without a known price,
 *   days: { "YYYY-MM-DD" (local date of the reply): [tokens, cost] },
 *   prs: pull requests linked anywhere in the file (the list only reads its edges) }.
 */
async function sessionStats(jsonlPath) {
  const totals = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0, replies: 0, cost: 0, unpriced: 0 };
  const models = new Map();
  const days = {};
  const prs = new Map();
  const seen = new Set();
  const onLine = (line) => {
    if (line.includes('"pr-link"')) {
      try { const pr = prOf(JSON.parse(line)); if (pr) prs.set(pr.url, pr); } catch {}
      return;
    }
    if (!line.includes('"usage"')) return; // cheap check before parsing
    let r;
    try { r = JSON.parse(line); } catch { return; }
    const m = r.message;
    if (r.type !== 'assistant' || !m?.usage) return;
    const id = m.id || r.requestId || r.uuid;
    if (seen.has(id)) return;
    seen.add(id);
    const u = m.usage;
    totals.input      += u.input_tokens || 0;
    totals.cacheWrite += u.cache_creation_input_tokens || 0;
    totals.cacheRead  += u.cache_read_input_tokens || 0;
    totals.output     += u.output_tokens || 0;
    totals.replies++;
    const usd = replyCost(m.model, u);
    if (usd === null) totals.unpriced++; else totals.cost += usd;
    const day = localDay(r.timestamp);
    if (day) {
      const d = days[day] || (days[day] = [0, 0]);
      d[0] += (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.output_tokens || 0);
      d[1] += usd || 0;
    }
    if (m.model && m.model !== '<synthetic>') models.set(m.model, (models.get(m.model) || 0) + 1);
  };
  for (const file of [jsonlPath, ...subagentFiles(jsonlPath)]) {
    try { await eachLine(file, onLine); } catch {}
  }
  return { ...totals, days, prs: [...prs.values()], models: [...models].sort((a, b) => b[1] - a[1]).map(([name]) => name) };
}

/** "2026-12-18" for a timestamp, in local time; null if it isn't one. */
function localDay(ts) {
  if (typeof ts !== 'string' && typeof ts !== 'number' && !(ts instanceof Date)) return null;
  const d = new Date(ts);
  if (Number.isNaN(d.valueOf())) return null;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Total tokens of a session's stats: everything read and written. */
const totalTokens = st => st.input + st.cacheWrite + st.cacheRead + st.output;

// ─── Store ───────────────────────────────────────────────────────────────────
// Stats of many sessions, computed in the background a few files at a time and
// kept on disk (tokens.json), valid while the session's files are unchanged.
// Bump the version when sessionStats's output changes.

const statsCache = createCache('tokens.json', 4);
const PARALLEL = 2;

/** Changes whenever the session file or one of its subagent files does. */
function statsSig(jsonlPath) {
  return [jsonlPath, ...subagentFiles(jsonlPath)].map(f => {
    try { const st = fs.statSync(f); return `${st.size}:${st.mtimeMs}`; } catch { return '-'; }
  }).join(',');
}

class StatsStore {
  /** `onUpdate()` is called (often) as stats come in. */
  constructor(onUpdate = () => {}) {
    this.onUpdate = onUpdate;
    this.known    = new Map(); // jsonlPath → { sig, stats }
    this.queue    = [];        // [jsonlPath, sig] waiting to be counted
    this.queued   = new Set();
    this.running  = 0;
    this._live    = null;
    this._waiters = [];
  }

  /** Resolves once nothing is left to count. */
  idle() {
    return this.pending ? new Promise(resolve => this._waiters.push(resolve)) : Promise.resolve();
  }

  /** Stats of a session (possibly from before its latest change), or null if not counted yet. */
  get(jsonlPath) { return this.known.get(jsonlPath)?.stats ?? null; }

  /** Sessions still to count (queued or being counted). */
  get pending() { return this.queue.length + this.running; }

  /**
   * Makes sure the stats of these sessions are current: from memory or disk if
   * their files are unchanged, otherwise counted again in the background. With
   * `all`, the list is every session, so cached entries of others are dropped.
   */
  refresh(jsonlPaths, { all = false } = {}) {
    if (all) this._live = new Set(jsonlPaths);
    for (const p of jsonlPaths) {
      const sig = statsSig(p);
      if (this.known.get(p)?.sig === sig) continue;
      const cached = statsCache.get(p, sig);
      if (cached) { this.known.set(p, { sig, stats: cached }); continue; }
      if (!this.queued.has(p)) { this.queued.add(p); this.queue.push([p, sig]); }
    }
    this._pump();
  }

  _pump() {
    while (this.running < PARALLEL && this.queue.length) {
      const [p, sig] = this.queue.shift();
      this.running++;
      sessionStats(p).then(stats => {
        this.known.set(p, { sig, stats });
        statsCache.set(p, sig, stats);
      }, () => {}).finally(() => {
        this.queued.delete(p);
        this.running--;
        if (!this.pending) {
          statsCache.save(this._live);
          for (const resolve of this._waiters.splice(0)) resolve();
        }
        this._pump();
        this.onUpdate();
      });
    }
  }
}

/** 1234 → "1.2K", 3456789 → "3.5M". */
function fmtTokens(n) {
  if (n < 1000) return String(n);
  if (n < 1e6) return `${(n / 1e3).toFixed(n < 1e4 ? 1 : 0)}K`;
  if (n < 1e9) return `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)}M`;
  return `${(n / 1e9).toFixed(1)}B`;
}

/** "~$1.23 at API prices", noting replies whose model has no known price. */
function costText(st) {
  if (st.cost === undefined) return 'cost unknown';
  const unpriced = st.unpriced ? ` + ${st.unpriced} unpriced repl${st.unpriced === 1 ? 'y' : 'ies'}` : '';
  return `~${fmtUsd(st.cost)} at API prices${unpriced}`;
}

module.exports = { costText, eachLine, sessionStats, totalTokens, fmtTokens, localDay, StatsStore, statsCache };
