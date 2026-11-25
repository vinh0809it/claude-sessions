'use strict';

// Small on-disk caches in ~/.cache/claude-sessions: values computed from a file,
// keyed by its path and valid while its signature (size, mtime, …) matches.
// Bump a cache's version when the shape of its values changes, so old entries
// are dropped.

const fs   = require('fs');
const os   = require('os');
const path = require('path');

const DIR = path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'claude-sessions');

/** Turned off by --no-cache and in tests: nothing is read from or written to disk. */
const options = { enabled: true };

function createCache(fileName, version) {
  return {
    file: path.join(DIR, fileName),
    data: null,
    dirty: false,

    load() {
      if (this.data) return;
      this.data = {};
      if (!options.enabled) return;
      try {
        const stored = JSON.parse(fs.readFileSync(this.file, 'utf8'));
        if (stored?.version === version && stored.entries && typeof stored.entries === 'object') this.data = stored.entries;
      } catch {}
    },

    get(key, sig) {
      this.load();
      const e = this.data[key];
      return e && e.sig === sig ? e.value : null;
    },

    set(key, sig, value) {
      this.load();
      this.data[key] = { sig, value };
      this.dirty = true;
    },

    /** Writes atomically. With `liveKeys`, entries not in it are dropped. */
    save(liveKeys) {
      if (!options.enabled || !this.dirty) return;
      if (liveKeys) for (const k of Object.keys(this.data)) if (!liveKeys.has(k)) delete this.data[k];
      try {
        fs.mkdirSync(path.dirname(this.file), { recursive: true });
        const tmp = `${this.file}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify({ version, entries: this.data }));
        fs.renameSync(tmp, this.file);
        this.dirty = false;
      } catch {}
    },
  };
}

module.exports = { createCache, options };
