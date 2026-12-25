import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createInflightByKey } from './inflight.ts';

describe('createInflightByKey', () => {
  it('reuses the pending operation for the same key', async () => {
    const inflight = createInflightByKey<number>();
    let starts = 0;
    let finish = (_: number) => {};
    const start = () => {
      starts++;
      return new Promise<number>((r) => {
        finish = r;
      });
    };
    const first = inflight.run('a', start);
    assert.equal(inflight.run('a', start), first);
    assert.equal(starts, 1);
    finish(1);
    await first;
    assert.equal(inflight.has('a'), false);
  });

  it('starts again after a failure', async () => {
    const inflight = createInflightByKey<void>();
    await assert.rejects(
      inflight.run('a', () => Promise.reject(new Error('x')))
    );
    assert.equal(inflight.has('a'), false);
  });
});
