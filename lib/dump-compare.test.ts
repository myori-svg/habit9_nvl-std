import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { GeoPoint, Timestamp } from 'firebase/firestore';
import { compareDumps, summaryProblems } from './dump-compare.ts';
import {
  assertBaseOutsideRepo,
  isSameFolder,
  loadDump,
  writeDump,
} from './dump-files.ts';
import { type DumpData, toDumpDoc } from './dump-format.ts';

const dump = (novel: object, template: object = {}): DumpData => ({
  novels: [{ __id: 'n', ...novel }],
  promptTemplates: [{ __id: 't', ...template }],
  grammarJobs: [],
});

describe('덤프 비교', () => {
  const before = dump({ parts: [{ id: 'a' }, { id: 'b' }] });

  it('ignores only the allowed top-level novel fields', () => {
    const after = dump({
      parts: [{ id: 'a' }, { id: 'b' }],
      schemaVersion: 1,
      updatedAt: { __type__: 'timestamp', seconds: 1, nanoseconds: 0 },
    });
    const options = {
      allow: ['schemaVersion', 'updatedAt'] as const,
      expectSchemaVersion: 1,
    };
    assert.deepEqual(compareDumps(before, after, options), []);
    assert.equal(compareDumps(before, after).length, 1);
    // 다른 컬렉션의 updatedAt은 무시하지 않는다.
    assert.equal(
      compareDumps(dump({}, { updatedAt: '1' }), dump({}, { updatedAt: '2' }), {
        allow: options.allow,
      }).length,
      1
    );
  });

  it('allows schemaVersion only from missing to 1', () => {
    const options = { allow: ['schemaVersion'] as const };
    for (const [from, to] of [
      [{ schemaVersion: 1 }, {}],
      [{ schemaVersion: 2 }, { schemaVersion: 1 }],
      [{}, { schemaVersion: 2 }],
    ]) {
      assert.equal(compareDumps(dump(from), dump(to), options).length, 1);
    }
    assert.equal(summaryProblems({}, { complete: false }).length, 1);
    assert.equal(summaryProblems({ project: 'a' }, { project: 'b' }).length, 1);
  });

  it('reports reordered arrays, missing docs and missing schemaVersion', () => {
    const reordered = dump({ parts: [{ id: 'b' }, { id: 'a' }] });
    assert.deepEqual(compareDumps(before, reordered), [
      'novels/n: 다름 .parts[0].id, .parts[1].id',
    ]);
    const gone = { ...before, novels: [{ __id: 'm' }] };
    assert.equal(compareDumps(before, gone).length, 2);
    assert.equal(
      compareDumps(before, before, { expectSchemaVersion: 1 }).length,
      1
    );
  });
});

describe('덤프 직렬화와 파일', () => {
  it('encodes special types distinguishably and losslessly', () => {
    const encoded = toDumpDoc('novels', 'n', {
      updatedAt: new Timestamp(1700000000, 123456000),
      lookalike: { seconds: 1700000000, nanoseconds: 123456000 },
      where: new GeoPoint(1, 2),
      nan: Number.NaN,
    });
    assert.deepEqual(encoded.updatedAt, {
      __type__: 'timestamp',
      seconds: 1700000000,
      nanoseconds: 123456000,
    });
    assert.deepEqual(encoded.lookalike, {
      seconds: 1700000000,
      nanoseconds: 123456000,
    });
    assert.deepEqual(encoded.nan, { __type__: 'number', value: 'NaN' });
    assert.throws(() => toDumpDoc('novels', 'n', { d: new Date() }));
  });

  it('refuses the repo, never overwrites, and restricts permissions', () => {
    const temp = mkdtempSync(join(tmpdir(), 'nvl-dump-test-'));
    try {
      const root = process.cwd();
      symlinkSync(root, join(temp, 'link'));
      for (const base of [root, join(root, 'x/y'), join(temp, 'link/z')]) {
        assert.throws(() => assertBaseOutsideRepo(base, root), base);
      }
      const data = dump({});
      const summary = { complete: true, summary: { novels: 1 } };
      const dir = writeDump(temp, 'd', data, summary);
      assert.equal(statSync(dir).mode & 0o777, 0o700);
      assert.equal(statSync(join(dir, 'novels.json')).mode & 0o777, 0o600);
      assert.deepEqual(loadDump(dir).data, data);
      symlinkSync(dir, join(temp, 'same'));
      assert.equal(isSameFolder(dir, join(temp, 'same')), true);
      assert.equal(isSameFolder(dir, temp), false);
      assert.throws(() => writeDump(temp, 'd', data, {}));
      const short = writeDump(temp, 'e', data, {
        summary: { novels: { count: 2 } },
      });
      assert.throws(() => loadDump(short));
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });
});
