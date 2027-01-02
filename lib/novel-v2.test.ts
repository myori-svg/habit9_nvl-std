import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Novel } from '../types/index';
import { clone, emptyNovel } from './__fixtures__/novel-shapes.ts';
import {
  type ListSnapshot,
  type NovelSource,
  type NovelsState,
  subscribeAssembled,
} from './novel-assemble.ts';
import { normalizeNovel, toV2 } from './novel-convert.ts';
import {
  applyGeneratedQuestions,
  applySceneSlotWrite,
  mutatePartInList,
} from './novel-mutations.ts';
import {
  type MutationPlan,
  NovelFrozenError,
  NovelTargetMissingError,
  planAddParts,
  planChangeCharacters,
  planDeleteParts,
  planReplaceQuestions,
  planReplaceSetupResult,
  planUpdateQuestion,
  runNovelMutation,
  withVersion,
} from './novel-tx.ts';
import {
  type DocPath,
  readNovelV2,
  removeV1Novel,
  removeV2Novel,
  runV2Write,
  type Scope,
  type V2Db,
  writeMeta,
} from './novel-v2.ts';

type Rec = Record<string, unknown>;

// ── 메모리 Firestore: 낙관적 동시성(읽은 문서가 바뀌었으면 다시 실행) ────────
function fakeDb() {
  const docs = new Map<string, Rec>();
  const versions = new Map<string, number>();
  const key = (p: DocPath) => p.join('/');
  const bump = (k: string) => versions.set(k, (versions.get(k) ?? 0) + 1);
  const setPath = (target: Rec, field: string, value: unknown) => {
    const segments = field.split('.');
    const last = segments.pop() as string;
    let node = target;
    for (const s of segments) {
      node[s] = { ...(node[s] as Rec | undefined) };
      node = node[s] as Rec;
    }
    if (value === undefined) delete node[last];
    else node[last] = clone(value);
  };
  const db: V2Db = {
    async get(path) {
      const data = docs.get(key(path));
      return data ? clone(data) : null;
    },
    async list(path) {
      const prefix = `${key(path)}/`;
      return [...docs]
        .filter(
          ([k]) => k.startsWith(prefix) && !k.slice(prefix.length).includes('/')
        )
        .map(([k, v]) => ({ id: k.slice(prefix.length), data: clone(v) }));
    },
    async transaction(run) {
      for (let attempt = 0; attempt < 50; attempt++) {
        const read = new Map<string, number>();
        const writes: (() => void)[] = [];
        const result = await run({
          get: async (path) => {
            read.set(key(path), versions.get(key(path)) ?? 0);
            await null;
            return db.get(path);
          },
          create: (path, data) =>
            writes.push(() => {
              docs.set(key(path), clone(data));
              bump(key(path));
            }),
          update: (path, data, remove) =>
            writes.push(() => {
              const next = clone(docs.get(key(path)) as Rec);
              assert.ok(next, `update of missing ${key(path)}`);
              for (const [f, v] of Object.entries(data)) setPath(next, f, v);
              for (const f of remove) setPath(next, f, undefined);
              docs.set(key(path), next);
              bump(key(path));
            }),
          delete: (path) =>
            writes.push(() => {
              docs.delete(key(path));
              bump(key(path));
            }),
        });
        if ([...read].some(([k, v]) => (versions.get(k) ?? 0) !== v)) continue;
        for (const write of writes) write();
        return result;
      }
      throw new Error('contention');
    },
  };
  return { db, docs };
}

function sample(): Novel {
  const dq = (id: string) => ({
    id,
    text: `t-${id}`,
    compositionPrompt: `c-${id}`,
  });
  const part = (id: string, ids: string[]) => ({
    id,
    label: `l-${id}`,
    content: 'x',
    discussionQuestions: ids.map(dq),
  });
  const character = (id: string) => ({
    id,
    name: id,
    info: '',
    textPrompt: '',
    createdAt: '2026-01-01',
  });
  return {
    id: 'n1',
    title: 'title',
    summary: '',
    stylePrompt: '',
    createdAt: '2026-01-01',
    characters: [character('alpha'), character('beta')],
    parts: [
      part('p1', ['q1', 'q2', 'q3', 'q4', 'q5', 'q6']),
      part('p2', ['q7']),
      part('p3', []),
    ],
  };
}

function seed(db: ReturnType<typeof fakeDb>, novel: Novel) {
  const v2 = toV2(novel);
  const at = (path: string, data: object) =>
    db.docs.set(path, clone(data) as Rec);
  at(novel.id, { ...v2.meta.data, characters: [], parts: [] });
  for (const c of v2.characters) at(`${novel.id}/characters/${c.id}`, c.data);
  for (const p of v2.parts) at(`${novel.id}/parts/${p.id}`, p.data);
  for (const q of v2.questions)
    at(`${novel.id}/parts/${q.partId}/questions/${q.id}`, q.data);
}

async function assembled(db: V2Db): Promise<unknown> {
  return normalizeNovel(await readNovelV2(db, 'n1'));
}

const QUESTIONS_P1: Scope = { parts: ['p1'], questionsOf: ['p1'] };
const slotScope = (id: string): Scope => ({
  parts: ['p1'],
  question: { partId: 'p1', id },
});

// 서버의 updatePart와 같은 모양의 plan
const slotPlan =
  (dqId: string, slot: 'main' | 'optionA' | 'optionB') =>
  (novel: Novel): MutationPlan => {
    const out = mutatePartInList(novel.parts, 'p1', (part) => {
      const next = applySceneSlotWrite(
        part,
        dqId,
        slot,
        { url: `u-${dqId}-${slot}` },
        { isCurrentRun: (r) => !!r, nowIso: 'now' }
      );
      return next ? { result: 0, part: next } : { result: 0 };
    });
    return out.parts
      ? { kind: 'write', update: { parts: out.parts } }
      : { kind: 'noop' };
  };

const newDQ = (id: string) => ({ id, text: id, compositionPrompt: '' });
const newPart = (id: string) => ({
  id,
  label: id,
  content: 'y',
  discussionQuestions: [newDQ(`${id}-q`)],
});

describe('v1과 v2는 같은 작업에 같은 결과(순서 포함)', () => {
  const addition = {
    id: 'gamma',
    name: 'gamma',
    info: '',
    textPrompt: '',
    createdAt: '2026-01-02',
  };
  const steps: [string, Scope, (n: Novel) => MutationPlan][] = [
    [
      'question patch',
      slotScope('q2'),
      (n) => planUpdateQuestion(n, 'p1', 'q2', { text: 'new' }),
    ],
    ['slot write', slotScope('q3'), slotPlan('q3', 'optionA')],
    [
      'slot error then clear',
      slotScope('q3'),
      (n) =>
        planUpdateQuestion(n, 'p1', 'q3', {
          sceneImages: { optionA: { url: undefined, error: 'e' } },
        }),
    ],
    [
      'character patch and addition',
      { characters: 'all' },
      (n) =>
        planChangeCharacters(n, {
          patches: { beta: { info: 'i' } },
          additions: [addition],
        }),
    ],
    [
      'add parts',
      { parts: 'all' },
      (n) => planAddParts(n, [newPart('a1'), newPart('a0')]),
    ],
    [
      'delete middle part',
      { parts: 'all', questionsOf: ['p2'] },
      (n) => planDeleteParts(n, ['p2']),
    ],
    [
      'add after delete',
      { parts: 'all' },
      (n) => planAddParts(n, [newPart('b')]),
    ],
    [
      'replace questions',
      QUESTIONS_P1,
      (n) => planReplaceQuestions(n, 'p1', [newDQ('z2'), newDQ('a1')]),
    ],
    [
      'replace setup',
      { characters: 'all', parts: 'all', questionsOf: 'all' },
      () =>
        planReplaceSetupResult({
          parts: [newPart('s2'), newPart('s1')],
          characters: [addition],
        }),
    ],
  ];

  it('applies a sequence to both', async () => {
    let v1 = sample();
    const fake = fakeDb();
    seed(fake, sample());
    for (const [label, scope, plan] of steps) {
      await runNovelMutation(
        {
          read: async () => v1,
          write: (u) => {
            v1 = { ...v1, ...u } as Novel;
          },
        },
        plan
      );
      await runV2Write(fake.db, 'n1', scope, plan);
      assert.deepEqual(await assembled(fake.db), normalizeNovel(v1), label);
    }
    // 지운 챕터의 질문 문서가 남지 않고, 옛 배열은 건드리지 않는다.
    assert.equal(
      [...fake.docs.keys()].some((k) => k.startsWith('n1/parts/p1/')),
      false
    );
    assert.deepEqual(fake.docs.get('n1')?.parts, []);
    assert.equal(fake.docs.get('n1')?.partCount, 2);
  });

  it('writes a scene result as a single slot field', async () => {
    const fake = fakeDb();
    seed(fake, sample());
    const updates: [string, Rec][] = [];
    const spy: V2Db = {
      ...fake.db,
      transaction: (run) =>
        fake.db.transaction((tx) =>
          run({
            ...tx,
            update: (path, data, remove) => {
              updates.push([path.join('/'), data]);
              tx.update(path, data, remove);
            },
          })
        ),
    };
    await runV2Write(spy, 'n1', slotScope('q1'), slotPlan('q1', 'main'));
    assert.deepEqual(updates, [
      [
        'n1/parts/p1/questions/q1',
        { 'sceneImages.main': { url: 'u-q1-main' } },
      ],
    ]);
  });
});

describe('동시성·동결·버전', () => {
  it('keeps all 18 concurrent slot writes', async () => {
    const fake = fakeDb();
    seed(fake, sample());
    const slots = ['main', 'optionA', 'optionB'] as const;
    await Promise.all(
      ['q1', 'q2', 'q3', 'q4', 'q5', 'q6'].flatMap((id) =>
        slots.map((slot) =>
          runV2Write(fake.db, 'n1', slotScope(id), slotPlan(id, slot))
        )
      )
    );
    const novel = await readNovelV2(fake.db, 'n1');
    const images = novel?.parts[0].discussionQuestions.flatMap((q) =>
      Object.values(q.sceneImages ?? {})
    );
    assert.equal(images?.length, 18);
  });

  it('relists when a child is added between the query and the transaction', async () => {
    const fake = fakeDb();
    seed(fake, sample());
    let raced = false;
    const racing: V2Db = {
      ...fake.db,
      transaction: async (run) => {
        if (!raced) {
          raced = true;
          await runV2Write(fake.db, 'n1', { parts: 'all' }, (n) =>
            planAddParts(n, [newPart('other')])
          );
        }
        return fake.db.transaction(run);
      },
    };
    await runV2Write(racing, 'n1', { parts: 'all' }, (n) =>
      planAddParts(n, [newPart('mine')])
    );
    const novel = await readNovelV2(fake.db, 'n1');
    assert.deepEqual(
      novel?.parts.map((p) => p.id),
      ['p1', 'p2', 'p3', 'other', 'mine']
    );
    assert.equal(fake.docs.get('n1')?.partCount, 5);
  });

  it('ignores a late result for replaced questions and rejects stale edits', async () => {
    const fake = fakeDb();
    seed(fake, sample());
    fake.docs.set('n1/parts/p1', {
      ...fake.docs.get('n1/parts/p1'),
      autoRun: { id: 'r', status: 'running' },
    });
    await runV2Write(fake.db, 'n1', QUESTIONS_P1, (n) => {
      const out = mutatePartInList(n.parts, 'p1', (part) => {
        const next = applyGeneratedQuestions(
          part,
          'r',
          [{ text: 'g', compositionPrompt: '' }],
          { isCurrentRun: (r) => !!r, newId: () => 'g1', nowIso: 'now' }
        );
        return { result: 0, part: next?.part };
      });
      return { kind: 'write', update: { parts: out.parts ?? [] } };
    });
    const before = [...fake.docs.keys()];
    assert.equal(
      await runV2Write(fake.db, 'n1', slotScope('q1'), slotPlan('q1', 'main')),
      false
    );
    assert.deepEqual([...fake.docs.keys()], before);
    await assert.rejects(
      runV2Write(fake.db, 'n1', slotScope('q1'), (n) =>
        planUpdateQuestion(n, 'p1', 'q1', { text: 'x' })
      ),
      NovelTargetMissingError
    );
  });

  it('refuses every write while frozen', async () => {
    const fake = fakeDb();
    seed(fake, sample());
    fake.docs.set('n1', { ...fake.docs.get('n1'), migrating: true });
    const before = new Map(fake.docs);
    for (const write of [
      () => runV2Write(fake.db, 'n1', slotScope('q1'), slotPlan('q1', 'main')),
      () =>
        runV2Write(fake.db, 'n1', { parts: 'all' }, (n) =>
          planAddParts(n, [newPart('a')])
        ),
      () => writeMeta(fake.db, 'n1', { title: 'x' }),
      () => removeV2Novel(fake.db, 'n1'),
      () =>
        runNovelMutation(
          {
            read: async () => ({ ...sample(), migrating: true }) as Novel,
            write: () => assert.fail('wrote while frozen'),
          },
          (n) => planDeleteParts(n, ['p1'])
        ),
    ])
      await assert.rejects(write, NovelFrozenError);
    assert.deepEqual(fake.docs, before);
  });

  it('re-dispatches when the version differs from the hint, both ways', async () => {
    for (const actual of [1, 2] as const) {
      const fake = fakeDb();
      seed(fake, sample());
      fake.docs.set('n1', { ...sample(), schemaVersion: actual, partCount: 3 });
      let legacy = 0;
      await withVersion(actual === 1 ? 2 : 1, {
        v1: async () => {
          await runNovelMutation(
            {
              read: async () => fake.docs.get('n1') as unknown as Novel,
              write: () => legacy++,
            },
            (n) => planUpdateQuestion(n, 'p1', 'q1', { text: 'x' })
          );
        },
        v2: async () => {
          await runV2Write(fake.db, 'n1', slotScope('q1'), (n) =>
            planUpdateQuestion(n, 'p1', 'q1', { text: 'x' })
          );
        },
      });
      assert.equal(legacy, actual === 1 ? 1 : 0);
      assert.equal(
        fake.docs.get('n1/parts/p1/questions/q1')?.text,
        actual === 2 ? 'x' : 't-q1'
      );
    }
  });

  it('removes a v2 novel with all children, also beyond one transaction', async () => {
    for (const extra of [0, 600]) {
      const fake = fakeDb();
      seed(fake, sample());
      fake.docs.set('n1/sceneVersions/v', {});
      for (let i = 0; i < extra; i++)
        fake.docs.set(`n1/sceneVersions/e${i}`, {});
      await removeV2Novel(fake.db, 'n1');
      assert.equal(fake.docs.size, 0);
      await removeV2Novel(fake.db, 'n1'); // 다시 실행해도 안전
    }
  });

  it('removes leftover subdocs with a v1 novel, rechecking the freeze', async () => {
    for (const extra of [0, 600]) {
      const fake = fakeDb();
      seed(fake, sample());
      fake.docs.set('n1', { ...sample(), schemaVersion: 1 });
      // 챕터 문서가 없어진 챕터의 질문도 남아 있을 수 있다.
      fake.docs.delete('n1/parts/p1');
      for (let i = 0; i < extra; i++)
        fake.docs.set(`n1/sceneVersions/e${i}`, {});
      await removeV1Novel(fake.db, 'n1');
      assert.equal(fake.docs.size, 0);
      await removeV1Novel(fake.db, 'n1');
    }
    const fake = fakeDb();
    seed(fake, sample());
    fake.docs.set('n1', { ...sample(), schemaVersion: 1 });
    const size = fake.docs.size;
    const list = fake.db.list;
    fake.db.list = async (path) => {
      const docs = await list(path);
      fake.docs.set('n1', { ...sample(), migrating: true });
      return docs;
    };
    await assert.rejects(removeV1Novel(fake.db, 'n1'), NovelFrozenError);
    assert.equal(fake.docs.size, size);
  });

  it('throws instead of returning a partial v2 novel', async () => {
    const fake = fakeDb();
    seed(fake, sample());
    fake.docs.delete('n1/parts/p3');
    await assert.rejects(readNovelV2(fake.db, 'n1'), /전부 읽지 못했어요/);
  });
});

describe('구독 조립', () => {
  function fakeSource() {
    const listeners = new Map<
      string,
      { next: (s: ListSnapshot) => void; error: (e: unknown) => void }
    >();
    const listen =
      (name: string): NovelSource['novels'] =>
      (next, error) => {
        listeners.set(name, { next, error });
        return () => listeners.delete(name);
      };
    const source: NovelSource = {
      novels: listen('novels'),
      characters: (n) => listen(`${n}/characters`),
      parts: (n) => listen(`${n}/parts`),
      questions: (n, p) => listen(`${n}/${p}`),
    };
    const send = (name: string, docs: object[], fromCache = false) =>
      listeners.get(name)?.next({
        docs: docs.map((d) => ({
          id: (d as { id: string }).id,
          data: d as Rec,
        })),
        fromCache,
      });
    return { source, listeners, send };
  }

  it('never exposes a partial novel, keeps the last complete one, detaches', () => {
    const { source, listeners, send } = fakeSource();
    const v2 = toV2(sample());
    const meta = v2.meta.data;
    const parts = v2.parts.map((p) => p.data);
    const questionsOf = (id: string) =>
      v2.questions.filter((q) => q.partId === id).map((q) => q.data);
    let state = {} as NovelsState;
    const { stop, setActive } = subscribeAssembled(
      source,
      (s) => {
        state = s;
      },
      (emit) => emit()
    );
    setActive('n1');
    // v1로 시작해 실시간으로 v2가 된다: 다 올 때까지 v1 값 유지
    send('novels', [sample()]);
    send('novels', [{ ...meta, parts: [] }]);
    assert.equal(state.novels[0].parts.length, 3);
    send(
      'n1/characters',
      v2.characters.map((c) => c.data)
    );
    send('n1/parts', [], true); // 캐시의 빈 목록은 무시
    send('n1/parts', parts);
    send('n1/p1', questionsOf('p1'));
    send('n1/p2', questionsOf('p2'));
    send('n1/p3', [], true);
    assert.equal(state.versions.get('n1'), 2);
    send('n1/p3', []);
    assert.deepEqual(state.status, {});
    assert.deepEqual(normalizeNovel(state.novels[0]), normalizeNovel(sample()));
    // 챕터 삭제: 그 질문 리스너 해제
    send('novels', [{ ...meta, partCount: 2 }]);
    assert.equal(state.novels[0].parts.length, 3);
    send('n1/parts', parts.slice(0, 2));
    assert.equal(listeners.has('n1/p3'), false);
    assert.equal(state.novels[0].parts.length, 2);
    // 오류 → stale, v1 복귀 → 하위 리스너 전부 해제
    listeners.get('n1/p1')?.error(new Error('x'));
    assert.equal(state.status.n1, 'stale');
    send('novels', [sample()]);
    assert.deepEqual([...listeners.keys()], ['novels']);
    assert.deepEqual(state.status, {});
    send('novels', []);
    assert.deepEqual(state.novels, []);
    stop();
    assert.equal(listeners.size, 0);
  });

  it('does not keep a half-applied change as the last complete state', () => {
    const { source, send } = fakeSource();
    const v2 = toV2(sample());
    const queue: (() => void)[] = [];
    const flush = () => {
      for (const emit of queue.splice(0)) emit();
    };
    let state = {} as NovelsState;
    subscribeAssembled(
      source,
      (s) => {
        state = s;
      },
      (emit) => queue.push(emit)
    ).setActive('n1');
    send('novels', [v2.meta.data]);
    send(
      'n1/characters',
      v2.characters.map((c) => c.data)
    );
    send(
      'n1/parts',
      v2.parts.map((p) => p.data)
    );
    for (const p of ['p1', 'p2', 'p3'])
      send(
        `n1/${p}`,
        v2.questions.filter((q) => q.partId === p).map((q) => q.data)
      );
    flush();
    // 챕터 교체: 옛 질문이 비는 알림이 먼저 오고 새 챕터의 질문은 아직 없다.
    send('n1/p1', []);
    send('n1/parts', [
      { ...v2.parts[0].data, id: 'p9' },
      v2.parts[1].data,
      v2.parts[2].data,
    ]);
    flush();
    assert.equal(state.novels[0].parts[0].discussionQuestions.length, 6);
  });

  it('stays stale after a listener failure until it rebuilds', () => {
    const { source, listeners, send } = fakeSource();
    const v2 = toV2(sample());
    let state = {} as NovelsState;
    const { stop, setActive } = subscribeAssembled(
      source,
      (s) => {
        state = s;
      },
      (emit) => emit()
    );
    const load = () => {
      send(
        'n1/characters',
        v2.characters.map((c) => c.data)
      );
      send(
        'n1/parts',
        v2.parts.map((p) => p.data)
      );
      for (const p of ['p1', 'p2', 'p3'])
        send(
          `n1/${p}`,
          v2.questions.filter((q) => q.partId === p).map((q) => q.data)
        );
    };
    setActive('n1');
    send('novels', [v2.meta.data]);
    load();
    listeners.get('n1/p1')?.error(new Error('x'));
    send('novels', [v2.meta.data]);
    assert.equal(state.status.n1, 'stale');
    load();
    assert.deepEqual(state.status, {});
    stop();
  });

  it('turns a lasting mismatch into stale/error and recovers', () => {
    const { source, listeners, send } = fakeSource();
    const v2 = toV2(sample());
    const meta = v2.meta.data;
    const parts = v2.parts.map((p) => p.data);
    let now = 0;
    const pending = new Map<number, { at: number; run: () => void }>();
    let next = 0;
    const tick = (ms: number) => {
      now += ms;
      for (const [id, timer] of pending) {
        if (timer.at > now) continue;
        pending.delete(id);
        timer.run();
      }
    };
    let state = {} as NovelsState;
    const { stop, setActive } = subscribeAssembled(
      source,
      (s) => {
        state = s;
      },
      (emit) => emit(),
      {
        set: (run, ms) => {
          pending.set(++next, { at: now + ms, run });
          return next;
        },
        clear: (handle) => pending.delete(handle as number),
      }
    );
    const load = () => {
      send(
        'n1/characters',
        v2.characters.map((c) => c.data)
      );
      send('n1/parts', parts);
      for (const p of ['p1', 'p2', 'p3'])
        send(
          `n1/${p}`,
          v2.questions.filter((q) => q.partId === p).map((q) => q.data)
        );
    };
    setActive('n1');
    // 완성본이 한 번도 없으면 error
    send('novels', [{ ...meta, partCount: 4 }]);
    load();
    tick(4999);
    assert.equal(state.status.n1, 'loading');
    tick(1);
    assert.equal(state.status.n1, 'error');
    send('novels', [meta]);
    assert.deepEqual(state.status, {});
    // 일반적인 삭제: 잠깐 어긋났다가 맞으면 stale이 아니다
    send('novels', [{ ...meta, partCount: 2 }]);
    tick(100);
    send('n1/parts', parts.slice(0, 2));
    assert.equal(pending.size, 0);
    assert.deepEqual(state.status, {});
    // 계속 어긋나면 stale, 맞으면 풀린다
    send('novels', [meta]);
    tick(5000);
    assert.equal(state.status.n1, 'stale');
    send('n1/parts', parts);
    send('n1/p3', []);
    assert.deepEqual(state.status, {});
    // 해제하면 타이머도 없어진다
    send('novels', [{ ...meta, partCount: 9 }]);
    assert.equal(pending.size, 1);
    stop();
    assert.equal(pending.size, 0);
    assert.equal(listeners.size, 0);
  });

  it('marks a never-loaded novel as loading; zero parts is ready', () => {
    const { source, send } = fakeSource();
    let state = {} as NovelsState;
    const id = emptyNovel.id;
    subscribeAssembled(
      source,
      (s) => {
        state = s;
      },
      (emit) => emit()
    ).setActive(id);
    send('novels', [toV2(emptyNovel).meta.data]);
    assert.deepEqual(state.status, { [id]: 'loading' });
    send(
      `${id}/characters`,
      toV2(emptyNovel).characters.map((c) => c.data)
    );
    send(`${id}/parts`, []);
    assert.deepEqual(state.status, {});
  });
});
