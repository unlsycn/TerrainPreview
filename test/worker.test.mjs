import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encode } from '../server/worker.mjs';

test('the wire carries signed 64-bit seeds and negative coordinates losslessly', () => {
  const spec = { seed: '-9223372036854775808', x: -3, z: 22, size: 128, spacing: 1, preset: 'default' };
  const b = encode(spec);
  assert.equal(b.readBigInt64BE(), -(2n ** 63n));
  assert.deepEqual(
    [8, 12, 16, 20, 24].map((i) => b.readInt32BE(i)),
    [-3, 22, 128, 1, 7]
  );
  assert.equal(b.toString('utf8', 28), 'default');
  assert.throws(() => encode({ ...spec, seed: '9223372036854775808' }));
  assert.throws(() => encode({ ...spec, size: 8192 }));
  assert.throws(() => encode({ ...spec, preset: {} }));
});
