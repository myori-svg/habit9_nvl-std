import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createNovel, type DocPath, type V2Db } from './novel-v2.ts';
import {
  CleanupStoppedError,
  ORPHAN_GRACE_MS,
  planSceneCleanup,
  readReferencedScenePaths,
  runSceneCleanup,
} from './scene-cleanup.ts';

type Rec = Record<string, unknown>;

const path = (n: string, p: string, i: number, slot = 'main') =>
  `novels/${n}/parts/${p}/scenes/${i}-${slot}.webp`;
const url = (p: string) => `/api/scene-image?path=${encodeURIComponent(p)}&v=1`;
const part = (id: string, urls: string[]) => ({
  id,
  label: id,
  content: '',
  discussionQuestions: urls.map((u, i) => ({
    id: `${id}-${i}`,
    text: 'q',
    compositionPrompt: '',
    sceneImages: { main: { url: u } },
  })),
});
const novel = (id: string, parts: object[]) => ({
  id,
  title: 't',
  summary: '',
  stylePrompt: '',
  createdAt: 'c',
  characters: [],
  parts,
});

function memoryDb(docs = new Map<string, Rec>()): V2Db {
  const key = (p: DocPath) => p.join('/');
  return {
    get: async (p) => docs.get(key(p)) ?? null,
    list: async (p) => {
      const prefix = p.length ? `${key(p)}/` : '';
      return [...docs]
        .filter(
          ([k]) => k.startsWith(prefix) && !k.slice(prefix.length).includes('/')
        )
        .map(([k, data]) => ({ id: k.slice(prefix.length), data }));
    },
    transaction: (run) =>
      run({
        get: async (p) => docs.get(key(p)) ?? null,
        create: (p, data) => docs.set(key(p), data),
        update: () => assert.fail('cleanup never writes'),
        delete: () => assert.fail('cleanup never writes'),
      }),
  };
}

// v1 하나(주소가 계산 경로와 다른 곳을 가리킨다) + v2 하나(옛 배열이 남아 있다)
async function seeded() {
  const docs = new Map<string, Rec>();
  docs.set('old', novel('old', [part('p', [url(path('old', 'p', 7))])]));
  const db = memoryDb(docs);
  await createNovel(
    db,
    novel('new', [part('q', [url(path('new', 'q', 0))])]) as never,
    2,
    async () => assert.fail('v1')
  );
  docs.set('new', {
    ...docs.get('new'),
    parts: [part('gone', [url(path('new', 'gone', 0))])],
  });
  return { docs, db };
}

describe('장면 이미지 참조 수집', () => {
  it('unions parsed and computed paths over v1 and v2', async () => {
    const { db } = await seeded();
    const { paths, novels } = await readReferencedScenePaths(db);
    assert.equal(novels, 2);
    assert.deepEqual(
      [...paths].sort(),
      [
        path('new', 'gone', 0),
        path('new', 'q', 0),
        path('old', 'p', 0),
        path('old', 'p', 7),
      ].sort()
    );
  });

  it('throws on anything unreadable, incomplete, frozen or deleting', async () => {
    const breakers: ((docs: Map<string, Rec>) => void)[] = [
      (d) => d.delete('new/parts/q'), // partCount보다 적다
      (d) => d.set('new', { ...d.get('new'), migrating: true }),
      (d) => d.set('old', { ...d.get('old'), deleting: true }),
      (d) => d.set('old', { ...d.get('old'), parts: undefined }),
      (d) => d.set('old', { ...d.get('old'), parts: [{ id: 'p' }] }),
    ];
    for (const breakIt of breakers) {
      const { docs, db } = await seeded();
      breakIt(docs);
      await assert.rejects(readReferencedScenePaths(db));
    }
    const { db } = await seeded();
    const list = db.list;
    db.list = async (p) => {
      if (p.at(-1) === 'questions') throw new Error('unavailable');
      return list(p);
    };
    await assert.rejects(readReferencedScenePaths(db));
  });
});

describe('삭제 후보 판단', () => {
  const now = Date.now();
  const old = new Date(now - ORPHAN_GRACE_MS - 1000);
  const file = (pathname: string, uploadedAt = old) => ({
    pathname,
    uploadedAt,
  });
  const used = [path('n', 'p', 0), path('n', 'p', 1)];

  it('only offers old unreferenced scene files', () => {
    const orphan = file(path('n', 'p', 2));
    const plan = planSceneCleanup(
      [
        ...used.map((p) => file(p)),
        orphan,
        file(path('n', 'p', 3), new Date(now)),
        file('novels/n/characters/c.webp'),
        file('novels/n/characters/scenes/c.webp'),
        file('novels/n/cover.png'),
      ],
      new Set(used),
      now
    );
    assert.deepEqual(plan.candidates, [orphan]);
    assert.equal(plan.sceneFiles, 4);
    assert.equal(plan.refused, null);
  });

  it('refuses with no references, or when parts are missing', () => {
    const files = [0, 1, 2, 3].map((i) => file(path('n', 'p', i)));
    assert.equal(
      planSceneCleanup(files, new Set(), now).refused,
      'no-references'
    );
    // 참조를 절반 넘게 놓친 경우
    assert.equal(
      planSceneCleanup(files, new Set([path('n', 'p', 0)]), now).refused,
      'too-many-candidates'
    );
    assert.equal(planSceneCleanup(files, new Set(used), now).refused, null);
  });
});

describe('삭제 실행', () => {
  const now = Date.now();
  const old = new Date(now - ORPHAN_GRACE_MS - 1000);
  const blob = (i: number) => ({
    pathname: path('n', 'p', i),
    url: `u${i}`,
    etag: `e${i}`,
    uploadedAt: old,
  });

  it('reads references before listing and skips changed files', async () => {
    const calls: string[] = [];
    const changed = new Error('precondition');
    const io = {
      references: async () => {
        calls.push('references');
        return {
          paths: new Set([0, 1, 2, 3, 4].map((i) => path('n', 'p', i))),
          novels: 1,
        };
      },
      list: async () => {
        calls.push('list');
        return [0, 1, 2, 3, 4, 5, 6, 7, 8].map(blob);
      },
      head: async (u: string) => ({
        etag: u === 'u5' ? 'new' : u.replace('u', 'e'),
        uploadedAt: u === 'u6' ? new Date(now) : old,
      }),
      del: async (u: string, { ifMatch }: { ifMatch: string }) => {
        assert.equal(ifMatch, u.replace('u', 'e'));
        if (u === 'u7') throw changed;
        calls.push(u);
      },
      isChanged: (e: unknown) => e === changed,
      now: () => now,
    };
    const dry = await runSceneCleanup(io, false);
    assert.deepEqual(calls, ['references', 'list']);
    assert.equal(dry.candidates, 4);
    assert.equal(dry.deletedCount, 0);
    const result = await runSceneCleanup(io, true);
    assert.deepEqual(calls.slice(2), ['references', 'list', 'u8']);
    assert.equal(result.deletedCount, 1);
    assert.equal(result.skippedCount, 3);
  });

  it('skips a file without etag and reports counts when stopped', async () => {
    const files = [0, 1, 2, 3, 4, 5].map(blob);
    files[3].etag = '';
    const io = {
      references: async () => ({
        paths: new Set([0, 1, 2].map((i) => path('n', 'p', i))),
        novels: 1,
      }),
      list: async () => files,
      head: async (u: string) => ({
        etag: files.find((f) => f.url === u)?.etag as string,
        uploadedAt: old,
      }),
      del: async (u: string) => {
        if (u === 'u5') throw new Error('rate limited');
      },
      isChanged: () => false,
      now: () => now,
    };
    await assert.rejects(runSceneCleanup(io, true), (e) => {
      assert.ok(e instanceof CleanupStoppedError);
      assert.deepEqual([e.deletedCount, e.skippedCount], [1, 1]);
      return true;
    });
  });
});
