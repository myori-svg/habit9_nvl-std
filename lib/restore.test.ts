import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { initializeApp } from 'firebase/app';
import {
  Bytes,
  doc,
  GeoPoint,
  getFirestore,
  Timestamp,
  vector,
} from 'firebase/firestore';
import { decodeValue, encodeValue, toDumpDoc } from './dump-format.ts';
import {
  liveBlocker,
  restoreInTx,
  restoreTarget,
  sourceProblem,
} from './restore.ts';

describe('덤프 값 되돌리기', () => {
  it('round-trips every supported type', () => {
    // 참조를 만들기만 하고 접속하지 않는다.
    const db = getFirestore(initializeApp({ projectId: 'demo-x' }, 'restore'));
    const original = {
      s: '',
      b: false,
      n: null,
      numbers: [1.5, -0, Number.NaN, Infinity, -Infinity],
      nested: { list: [{ at: new Timestamp(1, 2000) }] },
      geo: new GeoPoint(1, 2),
      bytes: Bytes.fromBase64String('AQID'),
      ref: doc(db, 'novels/a'),
      vec: vector([1, 2]),
    };
    const json = JSON.parse(JSON.stringify(encodeValue(original, 'x')));
    const decoded = decodeValue(json, (p) => doc(db, p), 'x') as object;
    assert.deepEqual(encodeValue(decoded, 'x'), json);
    assert.ok(Object.is((decoded as typeof original).numbers[1], -0));
    assert.throws(() => decodeValue({ __type__: 'x' }, String, 'x'));
    assert.throws(() => toDumpDoc('novels', 'a', { __id: 'b' }));
  });
});

describe('소설 되살리기 판단', () => {
  const stamp = (seconds: number) => ({
    updatedAt: { __type__: 'timestamp', seconds, nanoseconds: 0 },
  });
  const live = { __id: 'n', title: 'new', schemaVersion: 1, ...stamp(2) };
  const target = restoreTarget({ __id: 'n', title: 'old' });

  async function run(
    server: object | null,
    current: object | null,
    recreate = false
  ) {
    const writes: object[] = [];
    await restoreInTx(
      {
        read: async () => server as never,
        write: (t) => writes.push(t),
      },
      { target, current: current as never, recreate }
    );
    return writes;
  }

  it('adds schemaVersion 1 to an old dump and refuses other versions', () => {
    assert.deepEqual(target, { title: 'old', schemaVersion: 1 });
    // 하위 문서가 없는 버전 2 덤프는 온전하지 않다.
    assert.throws(() => restoreTarget({ __id: 'n', schemaVersion: 2 }));
    assert.throws(() => restoreTarget({ __id: 'n', migrating: true }));
  });

  it('writes only when the server still equals the current dump', async () => {
    assert.deepEqual(await run(live, { ...live }), [target]);
    await assert.rejects(run({ ...live, ...stamp(3) }, live));
    await assert.rejects(run(live, null));
    await assert.rejects(run(null, live, true));
    for (const extra of [{ schemaVersion: 2 }, { migrating: true }]) {
      await assert.rejects(run({ ...live, ...extra }, { ...live, ...extra }));
    }
  });

  it('refuses while an auto run is in progress', async () => {
    const at = (status: string) => ({
      ...live,
      parts: [{ autoRun: { status, updatedAt: new Date().toISOString() } }],
    });
    await assert.rejects(run(at('running'), at('running')));
    assert.equal(liveBlocker(at('done')), null);
    // 오래 멈춘 실행은 진행 중이 아니다.
    assert.equal(liveBlocker(at('running'), Date.now() + 3_600_000), null);
  });

  it('rejects an unknown dump format and duplicate ids', () => {
    const doc = { __id: 'n' };
    assert.equal(sourceProblem({}, [doc]), null);
    assert.ok(sourceProblem({ format: 9 }, [doc]));
    assert.ok(sourceProblem({}, [doc, doc]));
  });

  it('recreates a deleted novel only with --recreate', async () => {
    await assert.rejects(run(null, null));
    const [written] = (await run(null, null, true)) as [
      { structureRev: number },
    ];
    const { structureRev, ...rest } = written;
    assert.deepEqual(rest, target);
    assert.ok(structureRev > 1_000_000_000);
  });

  it('never moves structureRev backwards', async () => {
    const newer = { ...live, structureRev: 7 };
    assert.deepEqual(await run(newer, newer), [{ ...target, structureRev: 8 }]);
  });
});
