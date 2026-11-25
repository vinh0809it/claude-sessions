'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { priceOf, replyCost, fmtUsd } = require('../lib/pricing');

const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

describe('priceOf', () => {
  test('a longer prefix wins over a shorter one', () => {
    assert.equal(priceOf('claude-opus-5-5').input, 4);
    assert.equal(priceOf('claude-opus-5').input, 5);
    assert.equal(priceOf('claude-opus-4-5-20251101').input, 5);
    assert.equal(priceOf('claude-opus-4-1-20250805').input, 15);
    assert.equal(priceOf('claude-sonnet-5-5').cacheRead, 0.10);
    assert.equal(priceOf('claude-sonnet-5').cacheRead, 0.20);
  });

  test('provider-prefixed ids; unknown models', () => {
    assert.equal(priceOf('us.anthropic.claude-sonnet-4-5-20250929-v1:0').input, 3);
    assert.equal(priceOf('gpt-5'), null);
    assert.equal(priceOf(undefined), null);
  });

  test('Haiku 5.5 costs more past 100K prompt tokens', () => {
    assert.equal(priceOf('claude-haiku-5-5', 1000).input, 0.10);
    assert.equal(priceOf('claude-haiku-5-5', 200_000).input, 0.50);
  });
});

describe('replyCost', () => {
  test('input, 5m and 1h cache writes, cache reads and output', () => {
    const u = {
      input_tokens: 1e6, cache_read_input_tokens: 1e6, output_tokens: 1e6,
      cache_creation_input_tokens: 2e6, cache_creation: { ephemeral_1h_input_tokens: 1e6 },
    };
    // Opus 5.5: 4 + 0.20 + 20 + 1M at 5m (5) + 1M at 1h (8)
    close(replyCost('claude-opus-5-5', u), 37.2);
  });

  test('cache writes without a TTL split count as 5-minute writes; fast mode doubles', () => {
    close(replyCost('claude-opus-5-5', { cache_creation_input_tokens: 1e6 }), 5);
    close(replyCost('claude-opus-5-5', { output_tokens: 1e6, speed: 'fast' }), 40);
  });

  test('synthetic replies are free; unknown models have no price', () => {
    assert.equal(replyCost('<synthetic>', { output_tokens: 5 }), 0);
    assert.equal(replyCost('other-model', { output_tokens: 5 }), null);
  });
});

test('fmtUsd', () => {
  assert.deepEqual([0, 0.001, 0.012, 1.234, 99.4, 123.4].map(fmtUsd), ['$0', '<$0.01', '$0.01', '$1.23', '$99.40', '$123']);
});
