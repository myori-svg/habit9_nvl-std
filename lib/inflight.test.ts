import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createInflightByKey, createSerialByKey } from './inflight.ts';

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

describe('createSerialByKey', () => {
  it('runs same-key work in call order, past failures, and forgets keys', async () => {
    const serial = createSerialByKey();
    const log: string[] = [];
    let fail = () => {};
    const first = serial.run(
      'a',
      () =>
        new Promise<void>((_, reject) => {
          log.push('first');
          fail = () => reject(new Error('x'));
        })
    );
    const second = serial.run('a', async () => {
      log.push('second');
      return 2;
    });
    await serial.run('b', async () => {
      log.push('other');
    });
    assert.deepEqual(log, ['first', 'other']);
    fail();
    await assert.rejects(first);
    assert.equal(await second, 2);
    assert.deepEqual(log, ['first', 'other', 'second']);
    await new Promise((r) => setImmediate(r));
    assert.equal(serial.has('a'), false);
    assert.equal(serial.has('b'), false);
  });
});
