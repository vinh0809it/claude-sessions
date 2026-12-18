'use strict';

// A session as Markdown: what you and Claude wrote, with a one-line note for
// each tool call. Tool results, thinking, subagents and Claude Code's own
// bookkeeping are left out.

const fs   = require('fs');
const path = require('path');
const { eachLine, totalTokens, fmtTokens, costText } = require('./stats');
const { fmtDate, shortenPath } = require('./format');

// Text Claude Code injects into user turns (see sessions.js); left out.
const WRAPPER_RE = /^<(system-reminder|local-command-|user-prompt-submit-hook|bash-|task-notification)/;
// A tool input field that says what the call did, in order of preference.
const TOOL_FIELDS = ['command', 'file_path', 'path', 'pattern', 'url', 'query', 'description', 'prompt', 'skill'];
const TOOL_SUMMARY_MAX = 160;

/** "/name args" for a slash-command echo, else null. */
function slashCommand(text) {
  const name = /<command-name>([\s\S]*?)<\/command-name>/.exec(text)?.[1]?.trim();
  if (!name) return null;
  const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1]?.trim();
  return `\`${name.startsWith('/') ? name : `/${name}`}${args ? ` ${args}` : ''}\``;
}

/** The parts of a message worth exporting: [{ kind: 'text' | 'tool', text }]. */
function exportParts(record) {
  const c = record.message?.content;
  const blocks = typeof c === 'string' ? [{ type: 'text', text: c }] : Array.isArray(c) ? c : [];
  const parts = [];
  for (const b of blocks) {
    if (b?.type === 'text' && typeof b.text === 'string') {
      const text = b.text.trim();
      if (!text) continue;
      const cmd = record.type === 'user' && text.startsWith('<command-') ? slashCommand(text) : null;
      if (cmd) parts.push({ kind: 'text', text: cmd });
      else if (!WRAPPER_RE.test(text) && !text.startsWith('<command-')) parts.push({ kind: 'text', text });
    } else if (b?.type === 'tool_use' && typeof b.name === 'string') {
      const input = b.input && typeof b.input === 'object' ? b.input : {};
      const field = TOOL_FIELDS.find(f => typeof input[f] === 'string' && input[f].trim());
      let summary = field ? input[field].trim().replace(/\s+/g, ' ') : '';
      if (summary.length > TOOL_SUMMARY_MAX) summary = summary.slice(0, TOOL_SUMMARY_MAX - 1) + '…';
      parts.push({ kind: 'tool', text: `**${b.name}**${summary ? ` \`${summary.replace(/`/g, "'")}\`` : ''}` });
    }
  }
  return parts;
}

/**
 * The session as Markdown. `session` is a loaded session (title, project,
 * sessionId, …); `stats`, when known, adds token usage to the header.
 */
async function sessionMarkdown(session, { stats = null } = {}) {
  const out = [];
  let role = null;     // whose turn the last heading opened
  let started = null;
  let inTools = false; // the last line written was a tool line
  const heading = (r) => {
    if (r === role) return;
    role = r;
    inTools = false;
    out.push('', `## ${r === 'user' ? 'You' : 'Claude'}`, '');
  };
  await eachLine(session.jsonlPath, (line) => {
    if (!line.includes('"type"')) return;
    let r;
    try { r = JSON.parse(line); } catch { return; }
    if (!r || typeof r !== 'object') return;
    if (!started && r.timestamp) started = r.timestamp;
    if (r.type === 'system' && r.subtype === 'compact_boundary') {
      role = null;
      out.push('', '---', '', '_The conversation was compacted here; earlier turns stay above._');
      return;
    }
    if ((r.type !== 'user' && r.type !== 'assistant') || r.isMeta || r.isSidechain || r.isCompactSummary) return;
    const parts = exportParts(r);
    if (!parts.length) return;
    heading(r.type);
    for (const p of parts) {
      if (p.kind === 'tool') {
        out.push(`- ${p.text}`);
        inTools = true;
      } else {
        if (inTools) out.push('');
        out.push(p.text, '');
        inTools = false;
      }
    }
  });

  const head = [`# ${session.title || session.firstMessage || session.sessionId}`, ''];
  const meta = [
    ['Session', `\`${session.sessionId}\``],
    ['Folder', session.project ? `\`${shortenPath(session.project)}\`` : null],
    ['Profile', session.configDir],
    ['Started', started ? fmtDate(new Date(started)) : null],
    ['Last activity', session.lastModified ? fmtDate(session.lastModified) : null],
    ['Usage', usageText(stats)],
  ];
  for (const [k, v] of meta) if (v) head.push(`- **${k}:** ${v}`);
  head.push('', '_Exported by claude-sessions. Tool results and thinking are left out._');
  return [...head, ...out].join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}

/** "6.8M tokens (6.5M from cache), 45K out · ~$12.34 at API prices · 120 replies" */
function usageText(st) {
  if (!st?.replies) return null;
  return `${fmtTokens(totalTokens(st))} tokens (${fmtTokens(st.cacheRead)} from cache, ${fmtTokens(st.output)} out) · ` +
    `${costText(st)} · ${st.replies} replies${st.models?.length ? ` · ${st.models.join(', ')}` : ''}`;
}

/** A file name for the export: the title made safe, else the session id. */
function exportFileName(session) {
  const base = (session.title || '').replace(/[\\/:*?"<>|\x00-\x1f\s]+/g, '-').replace(/-{2,}/g, '-').replace(/^[-.]+|-+$/g, '');
  return `${base.slice(0, 80) || session.sessionId}.md`;
}

/** Writes the export to `file` (folders created as needed); refuses to overwrite unless `overwrite`. */
async function exportSession(session, file, opts = {}) {
  if (!opts.overwrite && fs.existsSync(file)) throw new Error(`${shortenPath(file)} already exists`);
  const md = await sessionMarkdown(session, opts);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, md);
  return md.length;
}

module.exports = { sessionMarkdown, exportSession, exportFileName, exportParts, usageText };
