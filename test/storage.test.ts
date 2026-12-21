import { test } from 'node:test';
import assert from 'node:assert/strict';
import { processAlive } from '../src/storage.ts';

const failing = (code: string) => () => { throw Object.assign(new Error(code), { code }); };

test('a workspace lock is stale when its pid is gone or now belongs to another user', () => {
  assert.equal(processAlive(process.pid), true);
  assert.equal(processAlive(123, () => true), true);
  assert.equal(processAlive(123, failing('ESRCH')), false);
  assert.equal(processAlive(785, failing('EPERM')), false);
  assert.throws(() => processAlive(123, failing('EINVAL')), /EINVAL/);
});
