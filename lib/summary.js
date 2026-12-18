'use strict';

// Token usage summed over many sessions: by period, month, profile, folder,
// and the heaviest sessions. Shared by the stats screen (S) and --stats.

const { totalTokens, fmtTokens, localDay } = require('./stats');
const { fmtUsd } = require('./pricing');
const { shortenPath } = require('./format');
const { pad, trunc } = require('./text');

const TOP = 10;
const MONTHS = 6;

const blank = () => ({ sessions: 0, tokens: 0, cost: 0 });
const add = (row, tokens, cost) => { row.sessions++; row.tokens += tokens; row.cost += cost; };

/**
 * `statsOf(session)` gives a session's counted stats (or null).
 * Returns { counted, missing, unpriced, periods, months, profiles, folders, top }:
 * each list holds rows { label, sessions, tokens, cost }, heaviest first
 * (periods and months in time order).
 */
function summarize(sessions, statsOf, now = new Date()) {
  const day = n => localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - n));
  const since7 = day(6), since30 = day(29);
  const periods = { today: blank(), week: blank(), month: blank(), all: blank() };
  const months = new Map(), profiles = new Map(), folders = new Map();
  const sessionRows = [];
  let counted = 0, unpriced = 0;

  for (const s of sessions) {
    const st = statsOf(s);
    if (!st) continue;
    counted++;
    unpriced += st.unpriced || 0;
    const tokens = totalTokens(st), cost = st.cost || 0;
    add(periods.all, tokens, cost);
    const get = (map, key) => map.get(key) || map.set(key, blank()).get(key);
    add(get(profiles, s.configDir), tokens, cost);
    add(get(folders, s.project || '(unknown)'), tokens, cost);
    sessionRows.push({ label: s.title || s.firstMessage || s.sessionId, sessions: 1, tokens, cost, session: s });

    // Periods and months count tokens by the day each reply was written.
    const inPeriod = { today: false, week: false, month: false };
    const inMonth = new Set();
    for (const [d, [t, c]] of Object.entries(st.days || {})) {
      const m = get(months, d.slice(0, 7));
      m.tokens += t; m.cost += c;
      if (!inMonth.has(d.slice(0, 7))) { inMonth.add(d.slice(0, 7)); m.sessions++; }
      for (const [key, from] of [['today', day(0)], ['week', since7], ['month', since30]]) {
        if (d < from) continue;
        periods[key].tokens += t; periods[key].cost += c;
        if (!inPeriod[key]) { inPeriod[key] = true; periods[key].sessions++; }
      }
    }
  }

  const heaviest = (map, label = k => k) => [...map].map(([k, v]) => ({ label: label(k), ...v }))
    .sort((a, b) => b.tokens - a.tokens);
  return {
    counted,
    missing: sessions.length - counted,
    unpriced,
    periods: [
      { label: 'Today', ...periods.today },
      { label: 'Last 7 days', ...periods.week },
      { label: 'Last 30 days', ...periods.month },
      { label: 'All time', ...periods.all },
    ],
    months: [...months].sort(([a], [b]) => b.localeCompare(a)).slice(0, MONTHS)
      .map(([k, v]) => ({ label: k, ...v })),
    profiles: heaviest(profiles),
    folders: heaviest(folders, shortenPath).slice(0, TOP),
    top: sessionRows.sort((a, b) => b.tokens - a.tokens).slice(0, TOP),
  };
}

/**
 * The summary as lines of text, at most `width` columns. `style` colors parts:
 * style('heading' | 'dim' | 'label', text).
 */
function summaryLines(sum, width = 80, style = (_, t) => t) {
  const numW = 26; // sessions, tokens, cost columns
  const labelW = Math.max(10, Math.min(60, width - numW - 4));
  const row = (label, r) => `  ${style('label', pad(trunc(label, labelW), labelW))}` +
    style('dim', `${String(r.sessions).padStart(5)}`) + `${fmtTokens(r.tokens).padStart(9)}${fmtUsd(r.cost).padStart(10)}`;
  const section = (title, rows, sessionsTitle = 'sess.') => {
    if (!rows.length) return [];
    const head = `  ${style('heading', pad(title, labelW))}` + style('dim', `${sessionsTitle.padStart(5)}${'tokens'.padStart(9)}${'~cost'.padStart(10)}`);
    return ['', head, ...rows.map(r => row(r.label, r))];
  };
  const lines = [
    ...section('Period', sum.periods),
    ...section('Month', sum.months),
    ...section('Profile', sum.profiles),
    ...section(`Top ${TOP} folders`, sum.folders),
    ...section(`Top ${TOP} sessions`, sum.top, ''),
    '',
    style('dim', `  Cost is an estimate at API list prices; Pro and Max plans aren't billed per token.`),
  ];
  if (sum.unpriced) lines.push(style('dim', `  ${sum.unpriced} replies are from models without a known price.`));
  return lines;
}

module.exports = { summarize, summaryLines };
