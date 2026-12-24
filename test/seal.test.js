import test from 'node:test';
import assert from 'node:assert/strict';
import { seal, unseal, SealError, safeEqual } from '../src/seal.js';

const KEY = 'test-key-test-key-test-key-test-key-0123456789';

test('an envelope opens again with the same key and kind', async () => {
  const sealed = await seal(KEY, 'code', { hello: 'world' }, 60);
  assert.deepEqual(await unseal(KEY, 'code', sealed), { hello: 'world' });
  assert.ok(!sealed.includes('hello'), 'contents are not readable');
});

test('a changed, mis-typed, expired or wrong-key envelope is refused', async () => {
  const sealed = await seal(KEY, 'code', { a: 1 }, 60);
  // Change the second-to-last character to a different one (it must really differ, or nothing was changed).
  const flipped = sealed.slice(0, -2) + (sealed.at(-2) === 'A' ? 'B' : 'A') + sealed.slice(-1);
  assert.notEqual(flipped, sealed);
  await assert.rejects(unseal(KEY, 'code', flipped), SealError);
  await assert.rejects(unseal(KEY, 'access', sealed), SealError, 'a code cannot be used as an access token');
  await assert.rejects(unseal(KEY + 'x', 'code', sealed), SealError);
  await assert.rejects(unseal(KEY, 'code', sealed, Date.now() + 61_000), SealError);
  await assert.rejects(seal('short', 'code', {}, 60), SealError);
});

test('safeEqual', () => {
  assert.equal(safeEqual('abc', 'abc'), true);
  assert.equal(safeEqual('abc', 'abd'), false);
  assert.equal(safeEqual('abc', 'abcd'), false);
});
