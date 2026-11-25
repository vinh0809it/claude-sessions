'use strict';

// What a reply would cost at Anthropic's API list prices (USD per million
// tokens). Subscription plans (Pro, Max) are not billed per token, so for them
// this is only a measure of size. Update when prices change.
//
// Cache writes cost 1.25x the input price for the 5-minute TTL and 2x for the
// 1-hour TTL; cache reads have their own price. Fast mode costs twice as much.

// [model id prefix, input, output, cache read]; the first matching prefix wins,
// so a more specific prefix comes before a shorter one.
const PRICES = [
  ['claude-fable-5-2',  8,    40,   0.20],
  ['claude-mythos-5-2', 8,    40,   0.20],
  ['claude-fable-5-1',  10,   50,   0.25],
  ['claude-mythos-5-1', 10,   50,   0.25],
  ['claude-fable-5',    10,   50,   1],
  ['claude-mythos-5',   10,   50,   1],
  ['claude-opus-5-5',   4,    20,   0.20],
  ['claude-opus-5',     5,    25,   0.50],
  ['claude-opus-4-8',   5,    25,   0.50],
  ['claude-opus-4-7',   5,    25,   0.50],
  ['claude-opus-4-6',   5,    25,   0.50],
  ['claude-opus-4-5',   5,    25,   0.50],
  ['claude-opus-4',     15,   75,   1.50], // Opus 4 and 4.1
  ['claude-sonnet-5-5', 2,    10,   0.10],
  ['claude-sonnet-5',   2,    10,   0.20],
  ['claude-sonnet-4',   3,    15,   0.30],
  ['claude-3-7-sonnet', 3,    15,   0.30],
  ['claude-3-5-sonnet', 3,    15,   0.30],
  ['claude-haiku-5-5',  0.10, 0.50, 0.01], // prompts up to 100K tokens; see below
  ['claude-haiku-4-5',  1,    5,    0.10],
  ['claude-3-5-haiku',  0.80, 4,    0.08],
  ['claude-3-haiku',    0.25, 1.25, 0.03],
];

/** Prices for a model id (also "us.anthropic.claude-…" style ids), or null if unknown. */
function priceOf(model, promptTokens = 0) {
  if (typeof model !== 'string') return null;
  const id = model.slice(Math.max(0, model.indexOf('claude-')));
  const row = PRICES.find(([prefix]) => id.startsWith(prefix));
  if (!row) return null;
  let [, input, output, cacheRead] = row;
  // Claude Haiku 5.5 costs 5x more once a prompt is over 100K tokens.
  if (row[0] === 'claude-haiku-5-5' && promptTokens > 100_000) { input *= 5; output *= 5; cacheRead *= 5; }
  return { input, output, cacheRead };
}

/** Cost in USD of one reply's `usage`, or null when the model's price is unknown. */
function replyCost(model, u) {
  if (model === '<synthetic>') return 0; // written by Claude Code itself (errors, notices); no API call
  const input = u.input_tokens || 0, read = u.cache_read_input_tokens || 0;
  const write = u.cache_creation_input_tokens || 0;
  const p = priceOf(model, input + read + write);
  if (!p) return null;
  // The write split by TTL, when recorded; otherwise taken as 5-minute writes.
  const write1h = Math.min(write, u.cache_creation?.ephemeral_1h_input_tokens || 0);
  const write5m = write - write1h;
  const usd = (input * p.input + write5m * p.input * 1.25 + write1h * p.input * 2 +
               read * p.cacheRead + (u.output_tokens || 0) * p.output) / 1e6;
  return u.speed === 'fast' ? usd * 2 : usd;
}

/** 0.004 → "<$0.01", 1.234 → "$1.23", 123.4 → "$123". */
function fmtUsd(n) {
  if (n >= 99.5) return `$${Math.round(n)}`;
  if (n >= 0.005) return `$${n.toFixed(2)}`;
  return n > 0 ? '<$0.01' : '$0';
}

module.exports = { priceOf, replyCost, fmtUsd };
