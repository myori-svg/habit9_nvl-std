// 선택한 소설만 상세 구독 + 그 사이의 저장 (SA-06 S3-3·S3-4). 네트워크를 쓰지 않는다.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Novel } from '../types/index';
import {
  type ListSnapshot,
  type NovelSource,
  subscribeAssembled,
} from './novel-assemble.ts';
import { toV2 } from './novel-convert.ts';
import { applyAddPartsLocal } from './novel-mutations.ts';
import {
  createNovelPersister,
  NOT_READY_MESSAGE,
  type ScreenState,
} from './novel-persist.ts';
import { connectNovels, followSelection } from './novel-wiring.ts';
import { selectionAfterDelete } from './selection.ts';

type Callbacks = Parameters<NovelSource['novels']>;

const part = (id: string) => ({
  id,
  label: id,
  content: 'x',
  discussionQuestions: [{ id: `${id}-q`, text: 'q', compositionPrompt: '' }],
});
const novel = (id: string): Novel => ({
  id,
  title: id,
  summary: '',
  stylePrompt: '',
  createdAt: 'c',
  characters: [],
  parts: [part(`${id}p1`), part(`${id}p2`)],
});

function setup() {
  const open = new Map<string, Callbacks>();
  const listen =
    (name: string): NovelSource['novels'] =>
    (next, error) => {
      open.set(name, [next, error]);
      return () => open.delete(name);
    };
  const source: NovelSource = {
    novels: listen('novels'),
    characters: (n) => listen(`${n}/characters`),
    parts: (n) => listen(`${n}/parts`),
    questions: (n, p) => listen(`${n}/${p}`),
  };
  const lost: string[] = [];
  let screen: ScreenState & { partCounts: Record<string, number> } = {
    activeNovelId: null,
    novels: [],
    novelStatus: {},
    partCounts: {},
  };
  const persister = createNovelPersister(
    () => screen,
    (update) => {
      screen = { ...screen, novels: update(screen.novels) };
    },
    (message) => lost.push(message)
  );
  let listErrors = 0;
  let listStatus = 'loading';
  let emits = 0;
  const subscription = connectNovels(
    (cb, onListError) =>
      subscribeAssembled(source, cb, (emit) => emit(), undefined, onListError),
    null,
    (state, status) => {
      emits++;
      listStatus = status;
      screen = { ...screen, ...persister.snapshot(state, screen.novels) };
    },
    () => listErrors++
  );
  const location = { href: 'http://localhost/?tab=manual&step=scene&sub=info' };
  // 스토어의 선택 변경과 같은 일을 한다.
  const select = (id: string | null) => {
    const previous = screen.activeNovelId;
    screen = { ...screen, activeNovelId: id };
    persister.switched();
    followSelection(subscription, id, previous, {
      location,
      history: {
        replaceState: (_d, _u, url) => {
          location.href = url.href;
        },
      },
    });
  };
  const snapshot = (docs: object[]): ListSnapshot => ({
    docs: docs.map((d) => ({
      id: (d as { id: string }).id,
      data: d as Record<string, unknown>,
    })),
    fromCache: false,
  });
  const send = (name: string, docs: object[]) =>
    open.get(name)?.[0](snapshot(docs));
  const load = (n: Novel) => {
    const v2 = toV2(n);
    send(
      `${n.id}/characters`,
      v2.characters.map((c) => c.data)
    );
    send(
      `${n.id}/parts`,
      v2.parts.map((p) => p.data)
    );
    for (const p of v2.parts)
      send(
        `${n.id}/${p.id}`,
        v2.questions.filter((q) => q.partId === p.id).map((q) => q.data)
      );
  };
  const metas = () => [toV2(novel('a')).meta.data, toV2(novel('b')).meta.data];
  const byId = (id: string) => screen.novels.find((n) => n.id === id) as Novel;
  return {
    open,
    persister,
    subscription,
    snapshot,
    send,
    load,
    metas,
    byId,
    screen: () => screen,
    select,
    lost,
    location,
    listErrors: () => listErrors,
    listStatus: () => listStatus,
    emits: () => emits,
    put: (value: typeof screen.novels) => {
      screen = { ...screen, novels: value };
    },
  };
}

describe('선택한 v2 소설만 상세 구독', () => {
  it('moves listeners on switch, leaks nothing, ignores late callbacks', () => {
    const t = setup();
    t.send('novels', t.metas());
    assert.deepEqual([...t.open.keys()], ['novels']);
    assert.deepEqual(t.screen().novelStatus, { a: 'unloaded', b: 'unloaded' });
    assert.deepEqual(t.screen().partCounts, { a: 2, b: 2 });

    t.subscription.setActive('a');
    assert.equal(t.screen().novelStatus.a, 'loading');
    t.load(novel('a'));
    assert.equal(t.screen().novelStatus.a, undefined);
    const late = [...t.open].filter(([k]) => k.startsWith('a/'));
    assert.equal(late.length, 4);

    t.subscription.setActive('b');
    assert.deepEqual(
      [...t.open.keys()].filter((k) => k.startsWith('a/')),
      []
    );
    assert.equal(t.screen().novelStatus.a, 'released');
    assert.deepEqual(t.byId('a').parts, []);
    assert.equal(t.screen().partCounts.a, 2);
    for (const [, [next, error]] of late) {
      next(t.snapshot([{ id: 'zzz' }]));
      error(new Error('late'));
    }
    assert.equal(t.screen().novelStatus.a, 'released');
    assert.equal(t.screen().novelStatus.b, 'loading');
    t.load(novel('b'));
    assert.equal(t.byId('b').parts.length, 2);

    // 다시 고르면 처음부터 읽는다
    t.subscription.setActive('a');
    assert.equal(t.screen().novelStatus.a, 'reloading');
    assert.deepEqual(t.byId('a').parts, []);
    t.subscription.stop();
    assert.equal(t.open.size, 0);
  });

  it('keeps v1 novels complete whichever is active', () => {
    const t = setup();
    t.subscription.setActive('a'); // 목록 전: 아무것도 내보내지 않는다
    t.send('novels', [novel('a'), novel('b')]);
    t.subscription.setActive('b');
    assert.deepEqual([...t.open.keys()], ['novels']);
    assert.deepEqual(t.screen().novelStatus, {});
    assert.deepEqual(t.screen().partCounts, {});
    assert.equal(t.byId('a').parts.length, 2);
    assert.equal(t.persister.cacheable('a', undefined), true);
  });
});

describe('저장과 전환', () => {
  const add = (n: Novel) => ({
    ...n,
    parts: applyAddPartsLocal(n.parts, [part('new')]),
  });

  it('blocks saves until ready and never caches v2 or unready novels', async () => {
    const t = setup();
    t.send('novels', t.metas());
    let writes = 0;
    const save = () => t.persister.persist('a', async () => writes++);
    await assert.rejects(save, { message: NOT_READY_MESSAGE }); // unloaded
    t.subscription.setActive('a');
    await assert.rejects(save, { message: NOT_READY_MESSAGE }); // loading
    assert.equal(writes, 0);
    t.load(novel('a'));
    await save();
    assert.equal(writes, 1);
    assert.equal(t.persister.cacheable('a', undefined), false);
  });

  it('finishes an in-flight save across a switch without restoring old details', async () => {
    for (const fails of [false, true]) {
      const t = setup();
      t.send('novels', t.metas());
      t.subscription.setActive('a');
      t.load(novel('a'));
      const gate = Promise.withResolvers<string>();
      const saving = t.persister.persist('a', () => gate.promise, {
        apply: add,
        written: () => () => false,
      });
      assert.equal(t.byId('a').parts.length, 3);
      t.subscription.setActive('b');
      assert.deepEqual(t.byId('a').parts, []);
      if (fails) {
        gate.reject(new Error('offline'));
        await assert.rejects(saving, /offline/);
      } else {
        gate.resolve('ok');
        assert.equal(await saving, 'ok');
      }
      assert.deepEqual(t.byId('a').parts, []);
      assert.equal(t.screen().novelStatus.a, 'released');
      // 다 불러온 뒤 시작한 작업의 다음 저장은 받되 화면 값은 만들지 않는다
      await t.persister.persist('a', async () => null, { apply: add });
      assert.deepEqual(t.byId('a').parts, []);
      t.subscription.setActive('a');
      t.load(novel('a'));
      assert.equal(t.byId('a').parts.length, 2); // 끝난 변경은 다시 얹지 않는다
    }
  });
});

describe('스토어 연결', () => {
  it('loads the selected v2 novel and lets its status gate saves', async () => {
    const t = setup();
    t.send('novels', t.metas());
    const save = () => t.persister.persist('a', async () => 1);
    await assert.rejects(save);
    t.select('a');
    assert.match(t.location.href, /step=scene/); // 복원(null → id)은 유지
    assert.ok(t.open.has('a/parts'));
    t.load(novel('a'));
    assert.equal(await save(), 1);
    t.select('b');
    assert.equal(t.location.href, 'http://localhost/?tab=manual');
    assert.ok(t.open.has('b/parts'));
    t.open.get('novels')?.[1](new Error('denied'));
    assert.equal(t.listErrors(), 1);
  });

  it('keeps accepting a multi-step save through A → B → A', async () => {
    const t = setup();
    t.send('novels', t.metas());
    t.select('a');
    t.load(novel('a'));
    let writes = 0;
    const save = () => t.persister.persist('a', async () => ++writes);
    await save();
    t.select('b');
    await save();
    t.select('a');
    assert.equal(t.screen().novelStatus.a, 'reloading');
    await save();
    t.select('b'); // 다시 읽기 전에 또 바꿔도 유지
    assert.equal(t.screen().novelStatus.a, 'released');
    t.select('a');
    await save();
    assert.equal(writes, 4);
    // 다시 읽기가 실패하면 거부하고, 사라진 화면 대신 알린다
    t.open.get('a/parts')?.[1](new Error('x'));
    assert.equal(t.screen().novelStatus.a, 'error');
    await assert.rejects(save, { message: NOT_READY_MESSAGE });
    assert.equal(t.lost.length, 1);
  });

  it('reports a failure only when its screen is gone', async () => {
    const t = setup();
    t.send('novels', t.metas());
    t.select('a');
    t.load(novel('a'));
    const failing = (gate: Promise<never>) =>
      t.persister.persist('a', () => gate);
    await assert.rejects(failing(Promise.reject(new Error('offline'))));
    assert.deepEqual(t.lost, []);
    const gate = Promise.withResolvers<never>();
    const saving = failing(gate.promise);
    t.select('b');
    gate.reject(new Error('offline'));
    await assert.rejects(saving);
    assert.equal(t.lost.length, 1);
  });

  it('keeps the selection when another novel is deleted', () => {
    const list = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    assert.equal(selectionAfterDelete(list, 'b', 'c'), 'b');
    assert.equal(selectionAfterDelete(list, 'a', 'a'), 'b');
    assert.equal(selectionAfterDelete([{ id: 'a' }], 'a', 'a'), null);
  });
});

describe('소설 목록 상태', () => {
  const list = (docs: object[], fromCache: boolean, changed = true) => ({
    docs: docs.map((d) => ({
      id: (d as { id: string }).id,
      data: d as Record<string, unknown>,
    })),
    fromCache,
    changed,
  });

  it('keeps cached novels and loading while the server is unreachable', () => {
    const t = setup();
    t.put([novel('a')]);
    t.open.get('novels')?.[0](list([], true));
    assert.equal(t.emits(), 0);
    assert.equal(t.listStatus(), 'loading');
    assert.equal(t.screen().novels.length, 1);
  });

  it('reaches ready with zero novels; later cache writes pass, metadata does not', () => {
    const t = setup();
    const send = t.open.get('novels')?.[0] as Callbacks[0];
    send(list([], false, false));
    assert.equal(t.listStatus(), 'ready');
    send(list([novel('a')], true)); // 로컬 쓰기 반영
    assert.equal(t.screen().novels.length, 1);
    const before = t.emits();
    send(list([novel('a')], false, false));
    assert.equal(t.emits(), before);
  });

  it('stays in error while details keep arriving', () => {
    const t = setup();
    t.send('novels', t.metas());
    t.select('a');
    t.open.get('novels')?.[1](new Error('denied'));
    t.load(novel('a'));
    assert.equal(t.screen().novelStatus.a, undefined);
    assert.equal(t.listStatus(), 'error');
  });
});

describe('사라진 화면의 실패 안내', () => {
  it('reports a job that started before A → B → A', () => {
    const t = setup();
    t.send('novels', t.metas());
    t.select('a');
    t.load(novel('a'));
    const report = t.persister.watch('a');
    report(new Error('x'));
    assert.equal(t.lost.length, 0);
    t.select('b');
    t.select('a');
    t.load(novel('a'));
    report(new Error('x'));
    assert.equal(t.lost.length, 1);
  });

  it('says nothing about a novel this screen is deleting', async () => {
    const t = setup();
    t.send('novels', t.metas());
    t.select('a');
    t.load(novel('a'));
    const report = t.persister.watch('a');
    const undo = t.persister.removing('a');
    t.select('b');
    report(new Error('x'));
    await assert.rejects(
      t.persister.persist('a', () => Promise.reject(new Error('gone')))
    );
    assert.equal(t.lost.length, 0);
    undo(); // 삭제 실패
    report(new Error('x'));
    assert.equal(t.lost.length, 1);
  });
});
