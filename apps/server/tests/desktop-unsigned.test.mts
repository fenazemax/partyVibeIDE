import assert from 'node:assert/strict';
import { test } from 'node:test';
import { releaseVersion } from '../../../ops/desktop-unsigned.mjs';

test('unsigned desktop uses the package floor, then increments only for changed desktop inputs', () => {
  const changed = () => false;
  assert.equal(releaseVersion('0.9.1', ['v0.9.0'], undefined, changed), '0.9.1');
  assert.equal(releaseVersion('0.9.1', ['v0.9.10', 'v0.9.9', 'v1.0.0-rc'], undefined, changed), '0.9.11');
  assert.equal(releaseVersion('0.9.1', ['v0.9.1'], undefined, ref => ref === 'refs/tags/v0.9.1'), '');
  assert.equal(releaseVersion('0.9.1', ['v0.9.2'], 'v0.9.2', changed), '0.9.2');
  assert.throws(() => releaseVersion('0.9.1', ['v0.9.1', 'v0.9.2'], 'v0.9.1', changed));
  assert.throws(() => releaseVersion('0.9.1', ['v0.9.65535'], undefined, changed));
});
