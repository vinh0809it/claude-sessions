'use strict';

// Which sessions a Claude Code process has open right now. Claude Code keeps a
// file per running process in <config dir>/sessions/<pid>.json, e.g.
//   {"pid":319912,"sessionId":"6bbf…","cwd":"/work/api","procStart":"2303229","status":"idle",…}
// A file can outlive its process (a crash, a kill -9), so the process is
// checked too, and on Linux its start time, in case the pid was reused.

const fs   = require('fs');
const path = require('path');

function isAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (e) { return e.code === 'EPERM'; } // exists, but belongs to someone else
}

/** On Linux, the process's start time in clock ticks (field 22 of /proc/<pid>/stat); else null. */
function procStart(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] ?? null;
  } catch { return null; }
}

/**
 * Running sessions of these config dirs: Map sessionId → { pid, status, cwd }.
 * `alive(entry)` decides whether the process still runs (for tests).
 */
function runningSessions(configDirPaths, alive = isRunning) {
  const out = new Map();
  for (const dir of configDirPaths) {
    let names;
    try { names = fs.readdirSync(path.join(dir, 'sessions')); } catch { continue; }
    for (const name of names) {
      if (!/^\d+\.json$/.test(name)) continue;
      let e;
      try { e = JSON.parse(fs.readFileSync(path.join(dir, 'sessions', name), 'utf8')); } catch { continue; }
      if (!e || typeof e.sessionId !== 'string' || !Number.isInteger(e.pid) || !alive(e)) continue;
      out.set(e.sessionId, { pid: e.pid, status: typeof e.status === 'string' ? e.status : null, cwd: e.cwd ?? null });
    }
  }
  return out;
}

function isRunning(entry) {
  if (!isAlive(entry.pid)) return false;
  const started = entry.procStart && procStart(entry.pid);
  return !started || started === String(entry.procStart);
}

module.exports = { runningSessions };
