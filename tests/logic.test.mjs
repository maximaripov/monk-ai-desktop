// node tests/logic.test.mjs
import assert from 'node:assert/strict';
import { agendaParts, axis, buckets, DEFAULT_TUNING, itemsOf, newest, nextTime, samplingOf, setItem, settle, shares, short, speakParts, tuningOf, withTuning } from '../src/logic.js';

const at = (d, h = 9) => new Date(2026, 11, d, h).getTime(); // December 2026; the 22nd is a Tuesday
const now = at(22);

assert.equal(short(1500), '1.5k');
assert.equal(short(999_999), '1M');
assert.deepEqual(axis(1_400_000), [0, 500_000, 1_000_000, 1_500_000]);
assert.equal(buckets([{ day: '2026-12-22', tokens: 5 }], 'week', now).list.at(-1).tokens, 5);
assert.equal(shares([{ model: 'a', tokens: 1 }, { model: 'b', tokens: 3 }])[0].model, 'b');

assert.equal(nextTime(at(1), 'daily', now), at(22));
assert.equal(nextTime(at(18), 'weekly', now), at(25));
const parts = agendaParts([{ at: at(22, 10) }, { at: at(25) }], now);
assert.equal(parts[0].card.label, 'Today');
assert.equal(parts[1].free, 'Tomorrow and Thursday are free');

assert.deepEqual(itemsOf('a\n[x] b')[0], { line: 1, text: 'b', done: true });
assert.equal(setItem('[ ] a\n[ ] b', 1, { done: true }), '[ ] a\n[x] b');
assert.equal(setItem('[ ] a\n[ ] b', 0, null), '[ ] b');

assert.deepEqual(settle('what is the', 'What is the weather.'), { sure: 'What is the', maybe: 'weather' });
assert.ok(newest({ sure: 'word '.repeat(30).trim(), maybe: '' }).sure.startsWith('…'));
assert.deepEqual(speakParts('Sure. Here is', false), ['Sure.']);
assert.deepEqual(speakParts('Well that depends a lot on what', false), []);
assert.deepEqual(speakParts('That depends a lot, on what you', false), ['That depends a lot,']);
assert.deepEqual(speakParts('```js\nlet a = 1;', true), []);
// Whatever has been spoken of a half-written reply must still be the start of what the whole reply gives.
for (const full of [
  'The weather in Paris is usually mild and pleasant, with some rain. Pack a coat.',
  'Honestly, I would say yes because it is cheap and quick. Want more?',
  'It takes about 3.5 hours by train but the bus is cheaper, so people take it.',
]) {
  const all = speakParts(full, true);
  for (let i = 1; i <= full.length; i++) assert.deepEqual(speakParts(full.slice(0, i), false), all.slice(0, speakParts(full.slice(0, i), false).length), full.slice(0, i));
}
console.log('logic ok');

// Model settings: only changed values are kept, and a model back on the defaults leaves the list.
const tuned = withTuning({}, 'Qwen3 8B', { ...DEFAULT_TUNING, temperature: 0.2, same: true });
assert.deepEqual(tuned, { 'Qwen3 8B': { temperature: 0.2, same: true } });
assert.equal(tuningOf(tuned, 'Qwen3 8B').context, 8192);
assert.deepEqual(withTuning(tuned, 'Qwen3 8B', DEFAULT_TUNING), {});
// No limit on an answer, also when an older version saved one.
assert.equal(samplingOf(tuningOf({ m: { answer: 512 } }, 'm')).n_predict, -1);
assert.deepEqual([samplingOf(tuningOf(tuned, 'Qwen3 8B')).seed, samplingOf(DEFAULT_TUNING).seed], [42, -1]);
