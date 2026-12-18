'use strict';

const { screen, G, bold, dim, fg, trunc } = require('../ansi');
const { summarize, summaryLines } = require('../summary');
const { is } = require('./keys');

const { moveTo, clearLine } = screen;

const FIRST_ROW = 3;

/**
 * Token usage and estimated cost of all sessions: by period, month, profile,
 * folder, and the heaviest sessions. Scrolls with ↑↓; any other key closes it.
 */
class StatsScreen {
  /**
   * @param {() => object[]} sessions   All sessions
   * @param {object} store              StatsStore with their counts
   */
  constructor(sessions, store) {
    this.sessions = sessions;
    this.store = store;
    this.scroll = 0;
    this.hover = -1;
    this._rows = 0;
    this._lines = 0;
  }

  enter() { this.scroll = 0; }

  moveSelection(delta) {
    this.scroll = Math.max(0, Math.min(Math.max(0, this._lines - this._rows), this.scroll + delta));
  }

  handleKey(key) {
    if (is(key, 'UP') || key === 'k') this.moveSelection(-1);
    else if (is(key, 'DOWN') || key === 'j') this.moveSelection(+1);
    else if (is(key, 'PAGE_UP')) this.moveSelection(-this._rows);
    else if (is(key, 'PAGE_DOWN') || key === ' ') this.moveSelection(+this._rows);
    else if (key === 'g') this.moveSelection(-Infinity);
    else if (key === 'G') this.moveSelection(+Infinity);
    else return false;
    return true;
  }

  clickRow()  { return true; }
  itemAt()    { return -1; }
  hints()     { return '  ↑↓/PgUp PgDn=scroll  any other key=close'; }

  render(out, W, H) {
    const sessions = this.sessions();
    const sum = summarize(sessions, s => this.store.get(s.jsonlPath));
    const pending = this.store.pending;
    const status = pending ? fg('93', `counting ${pending} more session${pending === 1 ? '' : 's'}…`)
      : dim(`${sum.counted} sessions`);
    out.push(moveTo(2, 1), clearLine, `  ${bold('Token usage')}  ${status}`);

    const style = (kind, t) => kind === 'heading' ? bold(fg('96', t)) : kind === 'dim' ? dim(t) : t;
    const lines = summaryLines(sum, W - 2, style);
    if (lines[0] === '') lines.shift();
    this._rows = Math.max(0, H - FIRST_ROW - 1);
    this._lines = lines.length;
    this.moveSelection(0); // clamp after a resize
    for (let r = 0; r < this._rows; r++) {
      out.push(moveTo(FIRST_ROW + r, 1), clearLine, lines[this.scroll + r] ?? '');
    }
    if (this.scroll + this._rows < lines.length) {
      out.push(moveTo(H - 1, 1), clearLine, dim(trunc(`  ${G.down} ${lines.length - this.scroll - this._rows} more lines`, W)));
    }
  }
}

module.exports = { StatsScreen };
