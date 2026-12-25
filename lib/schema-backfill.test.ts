import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DUMP_FORMAT } from './dump-format.ts';
import {
  backfillInTx,
  checkDumpForApply,
  planBackfill,
  schemaStateOf,
} from './schema-backfill.ts';

async function run(data: object | null) {
  const writes: object[] = [];
  const outcome = await backfillInTx({
    read: async () => data,
    write: (u) => writes.push(u),
  });
  return { outcome, writes };
}

describe('schemaVersion 백필 판단', () => {
  it('writes only when the field is missing', async () => {
    assert.deepEqual(await run({ title: 'x' }), {
      outcome: 'updated',
      writes: [{ schemaVersion: 1 }],
    });
    for (const [data, outcome] of [
      [{ schemaVersion: 1 }, 'v1'],
      [{ schemaVersion: 2 }, 'v2'],
      [null, 'deleted'],
    ] as const) {
      assert.deepEqual(await run(data), { outcome, writes: [] });
    }
  });

  it('stops on unexpected values', async () => {
    for (const schemaVersion of [null, '1', 0, 3, undefined]) {
      assert.equal(schemaStateOf({ schemaVersion }), 'invalid');
      await assert.rejects(run({ schemaVersion }));
    }
  });

  it('limits the plan with only, but still reports invalid docs', () => {
    const novels = [
      { id: 'a', data: {} },
      { id: 'b', data: {} },
      { id: 'c', data: { schemaVersion: 9 } },
    ];
    const plan = planBackfill(novels, 'b');
    assert.deepEqual(plan.missing, ['b']);
    assert.deepEqual(plan.invalid, ['c']);
    assert.throws(() => planBackfill(novels, 'zz'));
  });

  it('requires a fresh complete dump covering every live novel', () => {
    const now = Date.parse('2026-01-01T01:00:00Z');
    const summary = {
      format: DUMP_FORMAT,
      complete: true,
      project: 'p',
      exportedAt: '2026-01-01T00:40:00Z',
    };
    const live = { project: 'p', ids: ['a'] };
    const check = (s: object, ids = ['a']) =>
      checkDumpForApply(
        { summary: s, novels: ids.map((__id) => ({ __id })) },
        live,
        now
      ).length;
    assert.equal(check(summary), 0);
    assert.equal(check({ ...summary, exportedAt: '2026-01-01T00:29:00Z' }), 1);
    assert.equal(check({ ...summary, exportedAt: undefined }), 1);
    assert.equal(check({ ...summary, project: 'other' }), 1);
    assert.equal(check({ ...summary, complete: false }), 1);
    assert.equal(check(summary, ['b']), 1);
  });
});
