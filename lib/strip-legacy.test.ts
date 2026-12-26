import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { FakeStore } from './__fixtures__/fake-migrate-store.ts';
import { checkPartCounts, compareDumps } from './dump-compare.ts';
import { writeDump } from './dump-files.ts';
import { DUMP_FORMAT, type DumpData, toDumpDoc } from './dump-format.ts';
import { legacyView, novelDiff } from './migrate-assemble.ts';
import {
  type Deps,
  migrateNovel,
  type Options,
  reportStatus,
  rollbackNovel,
} from './migrate-run.ts';
import { readNovelV2, type V2Db } from './novel-v2.ts';
import { restoreTarget } from './restore.ts';
import { readReferencedScenePaths } from './scene-cleanup.ts';
import {
  readStripOptions,
  STRIP_NOT_BEFORE,
  type StripOptions,
  stripLegacy,
} from './strip-legacy.ts';

type Rec = Record<string, unknown>;

const novel = (id: string) => ({
  id,
  title: 't',
  summary: '',
  stylePrompt: '',
  createdAt: 'c',
  schemaVersion: 1,
  characters: [
    { id: 'c1', name: 'a', info: '', textPrompt: '', createdAt: 'c' },
  ],
  parts: [0, 1].map((i) => ({
    id: `p${i}`,
    label: 'l',
    content: 'SECRET-TEXT',
    discussionQuestions: [
      {
        id: `q${i}`,
        text: 'SECRET-TEXT',
        compositionPrompt: '',
        sceneImages: {
          main: { url: `/api/scene-image?path=novels/${id}/scenes/${i}.png` },
        },
      },
    ],
  })),
});

async function setup(ids = ['n1']) {
  const store = new FakeStore();
  let clock = STRIP_NOT_BEFORE;
  const controller = new AbortController();
  const logs: string[] = [];
  let runs = 0;
  const deps = (): Deps => ({
    runId: `run${++runs}`,
    now: () => clock,
    signal: controller.signal,
    log: (line) => logs.push(line),
    sleep: async (ms) => {
      clock += ms;
    },
  });
  const dump = (): NonNullable<Options['dump']> => {
    const all = [...store.docs].map(([path, d]) => ({
      path,
      doc: toDumpDoc('novels', path, d),
    }));
    const data: DumpData = {
      novels: all
        .filter((x) => x.path.split('/').length === 2)
        .map((x) => ({ ...x.doc, __id: x.path.split('/')[1] })),
      promptTemplates: [],
      grammarJobs: [],
      subdocs: all
        .filter((x) => x.path.split('/').length > 2)
        .map((x) => x.doc),
    };
    return {
      data,
      summary: {
        format: DUMP_FORMAT,
        complete: true,
        project: 'fake',
        exportedAt: new Date(clock).toISOString(),
      },
    };
  };
  const migrateOptions = (): Options => ({
    apply: true,
    waitMs: 360_000,
    noGenerationRunning: false,
    dump: dump(),
  });
  for (const id of ids) {
    store.docs.set(`novels/${id}`, novel(id));
    await migrateNovel(store, deps(), id, migrateOptions());
  }
  logs.length = 0;
  // 대기로 흐른 시간은 되돌리지 않는다(덤프는 늘 지금 시각으로 뜬다).
  const strip = (more: Partial<StripOptions> = {}) =>
    stripLegacy(store, deps(), {
      apply: true,
      ids: 'all',
      dump: dump(),
      ...more,
    });
  const doc = (id = 'n1') => store.docs.get(`novels/${id}`) as Rec;
  const stripped = (id = 'n1') =>
    !('characters' in doc(id)) && !('parts' in doc(id));
  const at = (path: string[]) => ['novels', ...path].join('/');
  const db: V2Db = {
    get: (path) => store.get(at(path)),
    list: (path) => store.list(path.length ? at(path) : 'novels'),
    transaction: async () => assert.fail('write'),
  };
  return {
    store,
    logs,
    controller,
    deps,
    dump,
    migrateOptions,
    strip,
    doc,
    stripped,
    db,
    setClock: (ms: number) => {
      clock = ms;
    },
  };
}

type Setup = Awaited<ReturnType<typeof setup>>;

const snapshot = (t: Setup) =>
  structuredClone([...t.store.docs].map(([k, v]) => [k, JSON.stringify(v)]));

describe('옛 필드 제거', () => {
  it('is dry-run unless applied, then removes only the two fields', async () => {
    const t = await setup(['n1', 'n2']);
    const before = snapshot(t);
    assert.deepEqual((await t.strip({ apply: false })).planned, ['n1', 'n2']);
    assert.deepEqual(snapshot(t), before);

    const meta = { ...t.doc() };
    const subdocs = snapshot(t).filter(([k]) => k.split('/').length > 2);
    const assembled = await readNovelV2(t.db, 'n1');
    assert.deepEqual((await t.strip()).stripped, ['n1', 'n2']);
    assert.ok(t.stripped('n1') && t.stripped('n2'));
    const { characters: _c, parts: _p, updatedAt: _u, ...expected } = meta;
    const { updatedAt, ...actual } = t.doc();
    assert.deepEqual(actual, expected);
    assert.ok(updatedAt);
    assert.deepEqual(
      snapshot(t).filter(([k]) => k.split('/').length > 2),
      subdocs
    );
    assert.deepEqual(await readNovelV2(t.db, 'n1'), assembled);
    assert.ok(!t.logs.join('\n').includes('SECRET-TEXT'));
  });

  it('runs --all on one dump, resumes after a failure, and is idempotent', async () => {
    const t = await setup(['n1', 'n2', 'n3']);
    const dump = t.dump();
    let fail = true;
    t.store.hook = (p, w, path) => {
      if (fail && p === 'update' && w === 'before' && path === 'novels/n2') {
        fail = false;
        throw new Error('offline');
      }
    };
    await assert.rejects(t.strip({ dump }), /offline/);
    assert.deepEqual(['n1', 'n2', 'n3'].map(t.stripped), [true, false, false]);
    assert.match(t.logs.at(-2)!, /n2.*지움 1, 남음 2/);
    const again = await t.strip({ dump });
    assert.deepEqual(again.already, ['n1']);
    assert.deepEqual(again.stripped, ['n2', 'n3']);
    const before = snapshot(t);
    assert.deepEqual((await t.strip({ dump })).already, ['n1', 'n2', 'n3']);
    assert.deepEqual(snapshot(t), before);
  });

  it('does not fail when users edited after migration', async () => {
    const t = await setup();
    t.store.docs.get('novels/n1/parts/p0/questions/q0')!.text = 'edited';
    t.store.docs.delete('novels/n1/parts/p1/questions/q1');
    t.store.docs.delete('novels/n1/parts/p1');
    Object.assign(t.doc(), { partCount: 1, structureRev: 3, title: 'renamed' });
    assert.deepEqual((await t.strip()).stripped, ['n1']);
    assert.match(t.logs.join('\n'), /장면 이미지 경로 [1-9]/);
  });

  it('refuses before the date, without writing', async () => {
    const t = await setup();
    t.setClock(STRIP_NOT_BEFORE - 1);
    await assert.rejects(t.strip(), /2027-01-09/);
    assert.ok(!t.stripped());
    assert.deepEqual((await t.strip({ apply: false })).planned, ['n1']);
    assert.equal(STRIP_NOT_BEFORE, Date.parse('2027-01-08T15:00:00.000Z'));
    assert.throws(
      () => readStripOptions(['--all', '--apply'], STRIP_NOT_BEFORE - 1),
      /2027-01-09/
    );
    assert.throws(
      () => readStripOptions(['--all', '--apply'], STRIP_NOT_BEFORE),
      /--dump/
    );
  });

  it('parses the target', () => {
    for (const argv of [[], ['--all', 'n1'], ['n1', 'n2'], ['a/b']]) {
      assert.throws(() => readStripOptions(argv, 0));
    }
    assert.deepEqual(readStripOptions(['--all'], 0), {
      apply: false,
      ids: 'all',
      dump: undefined,
    });
    assert.deepEqual(readStripOptions(['n1'], 0).ids, ['n1']);
  });

  it('refuses what it cannot safely strip', async () => {
    const cases: [(t: Setup) => void, RegExp][] = [
      [(t) => Object.assign(t.doc(), { schemaVersion: 1 }), /버전 2가 아닌/],
      [(t) => Object.assign(t.doc(), { migrating: true }), /동결/],
      [(t) => Object.assign(t.doc(), { deleting: true }), /지우는 중/],
      [(t) => Object.assign(t.doc(), { partCount: 3 }), /partCount/],
      [(t) => t.store.docs.delete('novels/n1/parts/p1'), /partCount|part/],
      [
        (t) => {
          t.store.docs.get('novels/n1/parts/p0')!.newThing = 1;
        },
        /newThing/,
      ],
    ];
    for (const [damage, why] of cases) {
      for (const ids of ['all', ['n1']] as const) {
        const t = await setup();
        damage(t);
        const before = snapshot(t);
        await assert.rejects(t.strip({ ids: ids as StripOptions['ids'] }), why);
        assert.deepEqual(snapshot(t), before);
      }
    }
  });

  it('refuses a dump that does not match the server', async () => {
    const cases: [(t: Setup) => void, RegExp][] = [
      [
        (t) => {
          t.doc().title = 'changed';
        },
        /소설이 바뀌었어요/,
      ],
      [
        (t) => {
          t.store.docs.get('novels/n1/parts/p0')!.label = 'changed';
        },
        /하위 문서가 바뀌었어요/,
      ],
      [(t) => t.setClock(STRIP_NOT_BEFORE + 86_400_000), /30분/],
    ];
    for (const [change, why] of cases) {
      const t = await setup();
      const dump = t.dump();
      change(t);
      await assert.rejects(t.strip({ dump }), why);
      assert.ok(!t.stripped());
    }
    const t = await setup();
    await assert.rejects(t.strip({ dump: undefined }), /--dump/);
    const old = t.dump();
    old.summary.format = 2;
    await assert.rejects(t.strip({ dump: old }), /덤프 확인 실패/);
    assert.ok(!t.stripped());
  });

  it('stops if the document changes before the write, or on a signal', async () => {
    const t = await setup();
    let armed = true;
    t.store.hook = (p, w) => {
      if (armed && p === 'update' && w === 'before') {
        armed = false;
        t.doc().title = 'late';
      }
    };
    await assert.rejects(t.strip(), /바뀌었어요: \.title/);
    assert.ok(!t.stripped());
    t.controller.abort();
    await assert.rejects(t.strip(), /중단/);
    assert.ok(!t.stripped());
  });

  it('treats a lost ack as success', async () => {
    const t = await setup();
    t.store.hook = (p, w) => {
      if (p === 'update' && w === 'after') throw new Error('lost');
    };
    assert.deepEqual((await t.strip()).stripped, ['n1']);
  });
});

describe('옛 배열에만 있는 것', () => {
  it('counts them per novel and in total without refusing', async () => {
    for (const apply of [false, true]) {
      const t = await setup(['n1', 'n2']);
      for (const id of ['n1', 'n2']) {
        t.store.docs.delete(`novels/${id}/characters/c1`);
        t.store.docs.delete(`novels/${id}/parts/p1/questions/q1`);
        t.store.docs.delete(`novels/${id}/parts/p1`);
        Object.assign(t.doc(id), { partCount: 1 });
      }
      const result = await t.strip({ apply });
      assert.deepEqual(result.legacyOnly, {
        characters: 2,
        chapters: 2,
        questions: 2,
      });
      assert.equal(
        t.logs.filter(
          (l) => l === '옛 배열에만 있는 것: 캐릭터 1, 챕터 1, 질문 1'
        ).length,
        2
      );
      assert.match(t.logs.at(-1)!, /합\): 캐릭터 2, 챕터 2, 질문 2$/);
      assert.equal(t.stripped('n2'), apply);
    }
  });

  it('counts a lost question inside a kept chapter', async () => {
    const t = await setup();
    t.store.docs.delete('novels/n1/parts/p0/questions/q0');
    assert.deepEqual((await t.strip({ apply: false })).legacyOnly, {
      characters: 0,
      chapters: 0,
      questions: 1,
    });
  });

  it('says it cannot count malformed legacy arrays', async () => {
    for (const bad of [
      { parts: 'x' },
      { parts: [null] },
      { parts: [{ id: 'p0' }] },
      { characters: [{}] },
    ]) {
      const t = await setup();
      Object.assign(t.doc(), bad);
      const result = await t.strip({ apply: false });
      assert.deepEqual(result.legacyUnknown, ['n1'], JSON.stringify(bad));
      assert.ok(t.logs.includes('옛 배열에만 있는 것: 확인 불가'));
      assert.match(t.logs.at(-1)!, /확인 불가 1 \(n1\)/);
    }
  });
});

describe('쓴 뒤 확인과 중단', () => {
  // n1의 쓰기 직후에 한 번 끼어든다.
  async function afterWrite(damage: (t: Setup) => void) {
    const t = await setup(['n1', 'n2']);
    let armed = true;
    t.store.hook = (p, w) => {
      if (armed && p === 'update' && w === 'after') {
        armed = false;
        damage(t);
      }
    };
    return t;
  }

  it('fails when a legacy field is still there', async () => {
    const t = await afterWrite((x) => {
      x.doc().parts = [];
    });
    await assert.rejects(t.strip(), /옛 필드가 남아 있어요/);
    assert.match(t.logs.at(-2)!, /지움 0, 남음 2/);
    assert.ok(!t.stripped('n2'));
  });

  for (const [label, damage, why] of [
    [
      'another meta field changed',
      (t: Setup) => {
        t.doc().title = 'late';
      },
      /다른 필드가 달라요: \.title/,
    ],
    [
      'the assembled novel changed',
      (t: Setup) => {
        t.store.docs.get('novels/n1/parts/p0/questions/q0')!.text = 'late';
      },
      /조립하니 달라요/,
    ],
  ] as const) {
    it(`says the fields are already gone when ${label}`, async () => {
      const t = await afterWrite(damage);
      await assert.rejects(t.strip(), (e: Error) => {
        assert.match(e.message, /이미 지워졌어요.*다시 실행하면/);
        assert.match(e.message, why);
        return true;
      });
      assert.match(t.logs.at(-2)!, /지움 1\(이 소설 포함, 확인 실패\), 남음 1/);
      assert.ok(t.stripped('n1') && !t.stripped('n2'));
      assert.deepEqual((await t.strip()).stripped, ['n2']);
    });
  }

  it('does not count a novel as unstripped when the re-read fails', async () => {
    const t = await afterWrite((x) => {
      x.store.hook = (p) => {
        if (p === 'get') throw new Error('offline');
      };
    });
    await assert.rejects(t.strip(), /확인하지 못했어요.*다시 실행하면/);
    assert.match(t.logs.at(-2)!, /지움 0, 확인 못함 1, 남음 1/);
  });

  it('stops before the next novel on a signal', async () => {
    const t = await afterWrite((x) => x.controller.abort());
    await assert.rejects(t.strip(), /중단/);
    assert.ok(t.stripped('n1') && !t.stripped('n2'));
    assert.ok(!t.logs.includes('[2/2] n2'));
  });

  it('logs why the check failed when a signal also arrived', async () => {
    const t = await afterWrite((x) => {
      x.doc().title = 'late';
      x.controller.abort();
    });
    await assert.rejects(t.strip());
    assert.ok(t.logs.some((l) => /이미 지워졌어요.*\.title/.test(l)));
  });

  it('does not treat a doc with one legacy field left as done', async () => {
    for (const key of ['characters', 'parts']) {
      const t = await setup();
      delete t.doc()[key];
      assert.deepEqual((await t.strip()).stripped, ['n1'], key);
      assert.ok(t.stripped());
    }
  });

  it('writes nothing with --all when a later novel is v1', async () => {
    const t = await setup(['n1']);
    t.store.docs.set('novels/n2', novel('n2'));
    const before = snapshot(t);
    await assert.rejects(t.strip(), /버전 2가 아닌 소설이 있어요: n2/);
    assert.deepEqual(snapshot(t), before);
  });
});

describe('verify:dump --expect-stripped', () => {
  const check = (before: DumpData, after: DumpData) =>
    compareDumps(before, after, { expectStripped: true });

  it('fails when nothing was removed', async () => {
    const t = await setup();
    await t.strip();
    const after = t.dump().data;
    assert.deepEqual(check(after, after), ['옛 필드를 지운 소설이 없음']);
  });

  it('still compares updatedAt of novels that had no legacy fields', async () => {
    const t = await setup(['n1', 'n2']);
    delete t.doc('n2').characters;
    delete t.doc('n2').parts;
    const before = t.dump().data;
    await t.strip();
    const after = t.dump().data;
    assert.deepEqual(check(before, after), []);
    after.novels[1].updatedAt = 0;
    assert.deepEqual(check(before, after), ['novels/n2: 다름 .updatedAt']);
  });

  it('prints how many novels had the fields removed', async () => {
    const t = await setup(['n1', 'n2']);
    const before = t.dump();
    await t.strip();
    const after = t.dump();
    const dir = mkdtempSync(join(tmpdir(), 'nvl-strip-'));
    const a = writeDump(dir, 'a', before.data, before.summary);
    const b = writeDump(dir, 'b', after.data, after.summary);
    const run = spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL('../scripts/verify-dump.mjs', import.meta.url)),
        a,
        b,
        '--expect-stripped',
      ],
      { encoding: 'utf8', timeout: 20_000 }
    );
    rmSync(dir, { recursive: true });
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.match(run.stdout, /옛 필드를 지운 소설: 2\n/);
  });
});

describe('옛 필드가 없는 소설의 다른 도구', () => {
  it('rolls back to v1 with the current content and migrates again', async () => {
    const t = await setup();
    await t.strip();
    const stripped = t.dump().data;
    const assembled = await readNovelV2(t.db, 'n1');
    await rollbackNovel(t.store, t.deps(), 'n1', t.migrateOptions());
    assert.equal(t.doc().schemaVersion, 1);
    assert.deepEqual(novelDiff(legacyView(t.doc()), assembled!), []);
    assert.deepEqual(compareDumps(stripped, t.dump().data), []);
    await migrateNovel(t.store, t.deps(), 'n1', t.migrateOptions());
    assert.equal(t.doc().schemaVersion, 2);
  });

  it('restores from a stripped dump', async () => {
    const t = await setup();
    await t.strip();
    const { data, summary } = t.dump();
    const target = restoreTarget(data.novels[0], {
      ...summary,
      subdocs: data.subdocs,
    });
    assert.deepEqual(
      novelDiff(legacyView(target), legacyView(novel('n1'))),
      []
    );
  });

  it('reports status, part count and cleanup references', async () => {
    const t = await setup();
    await t.strip();
    await reportStatus(t.store, t.deps());
    assert.match(t.logs.at(-2)!, /n1 v2 하위\(캐릭터 1, 챕터 2, 질문 2\)$/);
    assert.deepEqual(checkPartCounts(t.dump().data).problems, []);
    const refs = await readReferencedScenePaths(t.db);
    assert.ok(refs.paths.has('novels/n1/scenes/0.png'));
  });

  it('passes verify:dump only for a clean removal', async () => {
    const t = await setup(['n1', 'n2']);
    const before = t.dump().data;
    const compare = (after: DumpData) =>
      compareDumps(before, after, {
        expectSchemaVersion: 2,
        expectStripped: true,
      });
    await t.strip({ ids: ['n1'] });
    assert.deepEqual(compare(t.dump().data), [
      'novels/n2: after에 옛 필드가 남아 있음',
    ]);
    await t.strip();
    const after = t.dump().data;
    assert.deepEqual(compare(after), []);
    // 옵션 없이는 제거가 차이로 나온다.
    assert.ok(compareDumps(before, after).length > 0);

    for (const damage of [
      (d: DumpData) => {
        d.novels[0].title = 'other';
      },
      (d: DumpData) => {
        d.subdocs![0].updatedAt = 0;
      },
      (d: DumpData) => {
        d.novels[0].parts = [];
      },
    ]) {
      const bad = structuredClone(after);
      damage(bad);
      assert.ok(compare(bad).length > 0);
    }
  });
});
