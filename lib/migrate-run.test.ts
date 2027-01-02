import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Novel } from '../types/index';
import { FakeStore } from './__fixtures__/fake-migrate-store.ts';
import { checkPartCounts, compareDumps } from './dump-compare.ts';
import { loadDump, writeDump } from './dump-files.ts';
import { DUMP_FORMAT, type DumpData, toDumpDoc } from './dump-format.ts';
import { legacyView, novelDiff, omitStamp } from './migrate-assemble.ts';
import { migrateAll, readBulkOptions } from './migrate-bulk.ts';
import {
  abortFreeze,
  type Deps,
  migrateNovel,
  type Options,
  reportStatus,
  rollbackNovel,
} from './migrate-run.ts';
import { planAddParts } from './novel-tx.ts';
import { runV2Write, type V2Db } from './novel-v2.ts';
import { restoreDiff, restoreInTx, restoreTarget } from './restore.ts';

const ID = 'n1';
const PATH = `novels/${ID}`;
const image = (p: string) => ({
  url: `/api/scene-image?path=novels/${ID}/scenes/${p}.png&v=1`,
  requestId: 'r',
});
const novel = (parts = 2) => ({
  id: ID,
  title: 't',
  summary: '',
  stylePrompt: '',
  createdAt: 'c',
  schemaVersion: 1,
  characters: [
    { id: 'c1', name: 'a', info: '', textPrompt: '', createdAt: 'c' },
  ],
  parts: Array.from({ length: parts }, (_, i) => ({
    id: `p${i}`,
    label: 'l',
    content: 'x'.repeat(10),
    discussionQuestions: [
      {
        id: `q${i}`,
        text: 'q',
        compositionPrompt: '',
        sceneImages: { main: image(`p${i}-0-main`) },
      },
    ],
  })),
});

function setup(data: object = novel()) {
  const store = new FakeStore();
  store.docs.set(PATH, structuredClone(data) as Record<string, unknown>);
  let clock = Date.now();
  const controller = new AbortController();
  const logs: string[] = [];
  const state = { during: () => {} };
  let runs = 0;
  const deps = (): Deps => ({
    runId: `run${++runs}`,
    now: () => clock,
    signal: controller.signal,
    log: (line) => logs.push(line),
    sleep: async (ms) => {
      clock += ms;
      state.during();
    },
  });
  // fs-dump가 만드는 것과 같은 모양.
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
  const options = (more: Partial<Options> = {}): Options => ({
    apply: true,
    waitMs: 360_000,
    noGenerationRunning: false,
    dump: dump(),
    ...more,
  });
  const migrate = (more?: Partial<Options>) =>
    migrateNovel(store, deps(), ID, options(more));
  const rollback = (more?: Partial<Options>) =>
    rollbackNovel(store, deps(), ID, options(more));
  const doc = () => store.docs.get(PATH)!;
  const subPaths = () =>
    [...store.docs.keys()].filter((p) => p.startsWith(`${PATH}/`)).sort();
  return {
    store,
    state,
    logs,
    controller,
    deps,
    options,
    dump,
    migrate,
    rollback,
    doc,
    subPaths,
  };
}

const untouched = (t: ReturnType<typeof setup>, source = novel()) => {
  assert.equal(t.doc().schemaVersion, 1);
  assert.notEqual(t.doc().migrating, true);
  assert.deepEqual(novelDiff(legacyView(t.doc()), legacyView(source)), []);
};

describe('이행', () => {
  it('copies, keeps legacy arrays, and is a no-op the second time', async () => {
    const t = setup();
    assert.equal(await t.migrate({ apply: false }), 'dry-run');
    assert.equal(t.subPaths().length, 0);
    assert.equal(await t.migrate(), 'done');
    const doc = t.doc();
    assert.equal(doc.schemaVersion, 2);
    assert.equal(doc.partCount, 2);
    assert.ok(!('migrating' in doc) && !('migratingAt' in doc));
    assert.deepEqual(doc.parts, novel().parts);
    assert.equal(t.subPaths().length, 5);
    assert.ok(t.store.docs.get(`${PATH}/parts/p0/questions/q0`)?.updatedAt);
    const before = structuredClone([...t.store.docs.keys()]);
    assert.equal(await t.migrate(), 'already');
    assert.deepEqual([...t.store.docs.keys()], before);
  });

  it('handles a novel with no chapters', async () => {
    const t = setup(novel(0));
    await t.migrate();
    assert.equal(t.doc().partCount, 0);
    await t.rollback();
    untouched(t, novel(0));
  });

  it('deletes strays from an earlier attempt, including orphan chapters', async () => {
    const t = setup();
    for (const p of [
      `${PATH}/characters/old`,
      `${PATH}/parts/gone`,
      `${PATH}/parts/gone/questions/q`,
      `${PATH}/parts/p0/questions/old`,
    ]) {
      t.store.docs.set(p, { id: 'x' });
    }
    await t.migrate();
    assert.equal(t.subPaths().length, 5);
  });

  for (const [label, point, when, match] of [
    ['after the freeze', 'update', 'after', null],
    ['before the copy', 'writeSubdocs', 'before', null],
    ['after the copy', 'writeSubdocs', 'after', null],
    ['while reading back', 'list', 'before', 'questions'],
  ] as const) {
    it(`unfreezes on failure ${label}, and a rerun finishes`, async () => {
      const t = setup();
      let armed = true;
      t.store.hook = (p, w, path) => {
        if (!armed || p !== point || w !== when) return;
        if (match && !(path.endsWith(match) && t.subPaths().length)) return;
        armed = false;
        throw new Error('boom');
      };
      await assert.rejects(t.migrate(), /boom/);
      untouched(t);
      assert.equal(await t.migrate(), 'done');
    });
  }

  it('unfreezes when interrupted during the wait or before the switch', async () => {
    for (const at of ['wait', 'copy'] as const) {
      const t = setup();
      if (at === 'wait') t.state.during = () => t.controller.abort();
      else {
        t.store.hook = (p, w) => {
          if (p === 'writeSubdocs' && w === 'after') t.controller.abort();
        };
      }
      await assert.rejects(t.migrate(), /중단/);
      untouched(t);
    }
  });

  it('does not switch when the switch write fails', async () => {
    const t = setup();
    let failed = false;
    t.store.hook = (p, w) => {
      const copied = t.subPaths().length > 0;
      if (p === 'update' && w === 'before' && copied && !failed) {
        failed = true;
        throw new Error('offline');
      }
    };
    await assert.rejects(t.migrate(), /offline/);
    untouched(t);
  });

  it('treats a lost ack on the switch as success', async () => {
    const t = setup();
    t.store.hook = (p, w) => {
      if (p === 'update' && w === 'after' && t.doc().schemaVersion === 2) {
        throw new Error('lost');
      }
    };
    assert.equal(await t.migrate(), 'done');
    assert.equal(t.doc().schemaVersion, 2);
  });

  it('copies a legacy write made during the wait', async () => {
    const t = setup();
    t.state.during = () => {
      t.doc().title = 'late';
    };
    await t.migrate();
    assert.equal(t.doc().schemaVersion, 2);
    assert.ok(t.logs.some((l) => l.includes('대기 중에')));
  });

  it('refuses to switch over a legacy write made after the copy', async () => {
    const t = setup();
    t.store.hook = (p, w) => {
      if (p === 'writeSubdocs' && w === 'after') t.doc().title = 'late';
    };
    await assert.rejects(t.migrate(), /바뀌었어요: \.title/);
    assert.equal(t.doc().schemaVersion, 1);
    assert.equal(t.doc().migrating, false);
    assert.equal(t.doc().title, 'late');
  });

  it('recovers a killed run through status and abort', async () => {
    const t = setup();
    // 강제 종료: 동결만 남는다.
    Object.assign(t.doc(), { migrating: true, migratingRun: 'dead' });
    await assert.rejects(t.migrate(), /--abort/);
    await reportStatus(t.store, t.deps());
    assert.ok(t.logs.some((l) => l.includes('동결 중')));
    await abortFreeze(t.store, t.deps(), ID);
    untouched(t);
    assert.equal(await t.migrate(), 'done');
  });

  it('stops if someone aborts it mid-run and writes nothing', async () => {
    const t = setup();
    t.state.during = () => Object.assign(t.doc(), { migrating: false });
    await assert.rejects(t.migrate(), /풀렸어요/);
    assert.equal(t.subPaths().length, 0);
  });

  it('refuses before freezing', async () => {
    const running = novel();
    Object.assign(running.parts[0], {
      autoRun: {
        id: 'a',
        status: 'running',
        stage: 'images',
        startedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    });
    const other = setup();
    other.store.docs.set('novels/n2', { migrating: true });
    const stale = setup();
    const old = stale.dump();
    stale.doc().title = 'changed after dump';
    for (const [t, more, why] of [
      [setup(running), {}, /자동 생성/],
      [setup({ ...novel(), extra: 1 }), {}, /\.extra/],
      [other, {}, /n2/],
      [stale, { dump: old }, /바뀌었어요/],
      [setup(), { dump: undefined }, /--dump/],
      [setup({ ...novel(), deleting: true }), {}, /지우는 중/],
    ] as const) {
      await assert.rejects(t.migrate(more), why);
      assert.equal(t.doc().migrating, undefined);
      assert.equal(t.subPaths().length, 0);
    }
  });
});

describe('롤백', () => {
  it('keeps edits made after migration and allows migrating again', async () => {
    const t = setup();
    await t.migrate();
    const q = t.store.docs.get(`${PATH}/parts/p0/questions/q0`)!;
    q.text = 'edited';
    t.doc().title = 'renamed';
    t.store.docs.delete(`${PATH}/parts/p1/questions/q1`);
    t.store.docs.delete(`${PATH}/parts/p1`);
    Object.assign(t.doc(), { partCount: 1, structureRev: 3 });
    assert.equal(await t.rollback(), 'done');
    const doc = t.doc() as unknown as Novel & Record<string, unknown>;
    assert.equal(doc.schemaVersion, 1);
    assert.equal(doc.migrating, false);
    assert.ok(!('partCount' in doc));
    assert.equal(doc.structureRev, 4);
    assert.equal(doc.title, 'renamed');
    assert.equal(doc.parts.length, 1);
    assert.equal(doc.parts[0].discussionQuestions?.[0].text, 'edited');
    assert.equal(await t.migrate(), 'done');
    assert.equal(t.doc().partCount, 1);
    assert.equal(t.doc().structureRev, 5);
    assert.equal(t.subPaths().length, 3);
  });

  it('makes a v2 addParts that straddles rollback and re-migration relist', async () => {
    const t = setup();
    await t.migrate();
    const at = (path: string[]) => ['novels', ...path].join('/');
    let between: (() => Promise<void>) | null = async () => {
      await t.rollback();
      const parts = t.doc().parts as object[];
      parts.push({
        id: 'p-v1',
        label: 'l',
        content: 'c',
        discussionQuestions: [],
      });
      await t.migrate();
    };
    let transactions = 0;
    const db: V2Db = {
      get: (path) => t.store.get(at(path)),
      list: (path) => t.store.list(at(path)),
      transaction: async (run) => {
        const first = between;
        between = null;
        await first?.();
        transactions++;
        const writes: (() => void)[] = [];
        const result = await run({
          get: (path) => t.store.get(at(path)),
          create: (path, data) =>
            writes.push(() => t.store.docs.set(at(path), data)),
          update: (path, data) =>
            writes.push(() => Object.assign(t.store.docs.get(at(path))!, data)),
          delete: (path) => writes.push(() => t.store.docs.delete(at(path))),
        });
        for (const write of writes) write();
        return result;
      },
    };
    await runV2Write(db, ID, { parts: 'all' }, (n) =>
      planAddParts(n, [
        { id: 'p-late', label: 'l', content: 'c', discussionQuestions: [] },
      ])
    );
    assert.equal(transactions, 2);
    const chapters = await t.store.list(`${PATH}/parts`);
    assert.equal(t.doc().partCount, 4);
    assert.equal(chapters.length, 4);
    assert.equal(new Set(chapters.map((c) => c.data.order)).size, 4);
  });

  it('ignores structureRev left on a v1 novel when comparing dumps', async () => {
    const t = setup();
    const before = t.dump().data;
    await t.migrate();
    await t.rollback();
    assert.deepEqual(
      compareDumps(before, t.dump().data, { allow: ['updatedAt'] }),
      []
    );
  });

  it('restores a v2 dump as v1, also for a deleted novel', async () => {
    const t = setup();
    await t.migrate();
    const { data, summary } = t.dump();
    const source = data.novels[0];
    const dump = { ...summary, subdocs: data.subdocs };
    const target = restoreTarget(source, dump);
    assert.equal(target.schemaVersion, 1);
    assert.ok(!('partCount' in target));
    assert.deepEqual(novelDiff(legacyView(target), legacyView(novel())), []);
    for (const bad of [
      { ...dump, format: 2 },
      { ...dump, subdocs: undefined },
      {
        ...dump,
        subdocs: data.subdocs!.filter((d) => d.__id !== `${PATH}/parts/p1`),
      },
    ]) {
      assert.throws(() => restoreTarget(source, bad));
    }
    let written: Record<string, unknown> = {};
    await restoreInTx(
      {
        read: async () => null,
        write: (fields) => {
          written = fields;
        },
      },
      { target, current: null, recreate: true }
    );
    assert.ok(
      (written.structureRev as number) > (source.structureRev as number)
    );
    assert.deepEqual(restoreDiff({ __id: ID, ...written }, target), []);
  });

  it('stays v2 when interrupted, and survives a lost ack', async () => {
    const t = setup();
    await t.migrate();
    t.state.during = () => t.controller.abort();
    await assert.rejects(t.rollback(), /중단/);
    assert.equal(t.doc().schemaVersion, 2);
    assert.equal(t.doc().migrating, false);

    const u = setup();
    await u.migrate();
    u.store.hook = (p, w) => {
      if (p === 'update' && w === 'after' && u.doc().schemaVersion === 1) {
        throw new Error('lost');
      }
    };
    assert.equal(await u.rollback(), 'done');
    untouched(u);
  });

  it('refuses values it cannot put back', async () => {
    const t = setup();
    await t.migrate();
    t.store.docs.get(`${PATH}/parts/p0`)!.newThing = 1;
    await assert.rejects(t.rollback(), /newThing/);
    assert.equal(t.doc().migrating, undefined);
  });
});

describe('덤프 비교 (버전이 바뀐 소설)', () => {
  it('assembles v2 and checks the legacy arrays', async () => {
    const t = setup();
    const before = t.dump().data;
    await t.migrate();
    const after = t.dump().data;
    assert.deepEqual(compareDumps(before, after), []);
    // 덤프 파일을 거쳐도 같고, 옛 형식(subdocs 없음)의 before도 읽는다.
    const dir = mkdtempSync(join(tmpdir(), 'nvl-dump-'));
    const { subdocs: _none, ...old } = before;
    const saved = loadDump(
      writeDump(dir, 'a', old, { format: 2, complete: true })
    );
    assert.equal(saved.data.subdocs, undefined);
    assert.deepEqual(compareDumps(saved.data, after), []);
    rmSync(dir, { recursive: true });

    await t.rollback();
    assert.deepEqual(compareDumps(after, t.dump().data), []);

    const bad = structuredClone(after);
    for (const d of bad.subdocs ?? []) {
      if (d.__id.endsWith('/q0')) d.text = 'other';
    }
    (bad.novels[0].parts as { label: string }[])[0].label = 'changed';
    const problems = compareDumps(before, bad);
    assert.ok(problems.some((p) => p.includes('조립하면 다름')));
    assert.ok(problems.some((p) => p.includes('옛 필드가 바뀜')));
  });
});

describe('신호를 받은 진짜 프로세스', () => {
  const child = fileURLToPath(
    new URL('./__fixtures__/migrate-child.ts', import.meta.url)
  );

  // 동결 로그를 보고 나서 신호를 보낸다.
  async function runAndKill(signal: NodeJS.Signals) {
    const t = setup();
    const dir = mkdtempSync(join(tmpdir(), 'nvl-kill-'));
    const { data, summary } = t.dump();
    const dumpDir = writeDump(dir, 'dump', data, summary);
    const file = join(dir, 'state.json');
    writeFileSync(file, JSON.stringify([[PATH, t.doc()]]));
    const proc = spawn(process.execPath, [
      child,
      file,
      ID,
      '--apply',
      '--dump',
      dumpDir,
    ]);
    let out = '';
    proc.stdout.on('data', (chunk) => {
      out += chunk;
      if (out.includes('동결:')) proc.kill(signal);
    });
    proc.stderr.on('data', (chunk) => {
      out += chunk;
    });
    const exit = await new Promise((resolve) =>
      proc.on('close', (code, by) => resolve(by ?? code))
    );
    const [[, doc]] = JSON.parse(readFileSync(file, 'utf8'));
    rmSync(dir, { recursive: true });
    return { exit, doc: omitStamp(doc), out };
  }

  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    it(`unfreezes on ${signal}`, { timeout: 20_000 }, async () => {
      const { exit, doc, out } = await runAndKill(signal);
      assert.equal(exit, 1, out);
      assert.equal(doc.migrating, false);
      assert.equal(doc.schemaVersion, 1);
      assert.ok(!('migratingRun' in doc));
    });
  }

  it('leaves the freeze visible after SIGKILL', {
    timeout: 20_000,
  }, async () => {
    const { exit, doc } = await runAndKill('SIGKILL');
    assert.equal(exit, 'SIGKILL');
    assert.equal(doc.migrating, true);
    assert.ok(doc.migratingAt);
    assert.equal(doc.schemaVersion, 1);
  });
});

describe('여러 소설 이전', () => {
  function bulk(ids = ['n1', 'n2', 'n3']) {
    const t = setup();
    t.store.docs.clear();
    for (const id of ids) t.store.docs.set(`novels/${id}`, { ...novel(), id });
    const dumps: number[] = [];
    const run = (more: { apply?: boolean; ids?: string[] | 'all-v1' } = {}) =>
      migrateAll(t.store, t.deps, {
        apply: true,
        ids: 'all-v1',
        waitMs: 360_000,
        noGenerationRunning: false,
        baseline: t.options().dump,
        takeDump: async () => {
          dumps.push(Date.now());
          return { dir: 'd', dump: t.options().dump! };
        },
        ...more,
      });
    const version = (id: string) =>
      t.store.docs.get(`novels/${id}`)?.schemaVersion;
    const frozen = () =>
      [...t.store.docs.values()].filter((d) => d.migrating === true).length;
    return { ...t, run, version, frozen, dumps };
  }

  it('is dry-run unless applied, and then freezes one novel at a time', async () => {
    const t = bulk();
    assert.deepEqual((await t.run({ apply: false })).planned, [
      'n1',
      'n2',
      'n3',
    ]);
    assert.equal(t.version('n1'), 1);
    let most = 0;
    t.state.during = () => {
      most = Math.max(most, t.frozen());
    };
    // 소설마다 6분을 기다려도 덤프를 새로 떠서 통과한다
    const result = await t.run();
    assert.deepEqual(result.done, ['n1', 'n2', 'n3']);
    assert.equal(most, 1);
    assert.equal(t.dumps.length, 4);
    assert.deepEqual(checkPartCounts(t.options().dump!.data), {
      checked: 3,
      problems: [],
    });
    assert.deepEqual((await t.run({ ids: ['n1'] })).already, ['n1']);
  });

  it('stops on interruption with nothing frozen and resumes', async () => {
    const t = bulk();
    let waits = 0;
    t.state.during = () => {
      if (++waits === 2) t.controller.abort();
    };
    await assert.rejects(t.run(), /끝나지 않았어요/);
    assert.deepEqual(['n1', 'n2', 'n3'].map(t.version), [2, 1, 1]);
    assert.equal(t.frozen(), 0);
    assert.match(t.logs.at(-1)!, /옮김 1.*실패 1 \(n2\).*남음 1 \(n3\)/);
  });

  it('passes verify:dump only when every novel moved', async () => {
    const t = bulk();
    const before = t.options().dump!.data;
    const compare = () =>
      compareDumps(before, t.options().dump!.data, { expectSchemaVersion: 2 });
    await t.run({ ids: ['n1', 'n2'] });
    assert.deepEqual(compare(), [
      'novels/n3: after의 schemaVersion이 2이 아님',
    ]);
    await t.run();
    assert.deepEqual(compare(), []);
  });

  it('gives up on a hung dump, on timeout or signal, with nothing frozen', async () => {
    for (const abort of [false, true]) {
      const t = bulk();
      const run = migrateAll(t.store, t.deps, {
        apply: true,
        ids: ['n1'],
        waitMs: 360_000,
        noGenerationRunning: false,
        baseline: t.options().dump,
        takeDump: () => new Promise(() => {}),
        dumpTimeoutMs: abort ? 60_000 : 10,
      });
      if (abort) setTimeout(() => t.controller.abort(), 10);
      await assert.rejects(run, /끝나지 않았어요/);
      assert.equal(t.version('n1'), 1);
      assert.equal(t.frozen(), 0);
    }
  });

  it('says everything moved when only the final dump fails', async () => {
    const t = bulk(['n1']);
    let calls = 0;
    await assert.rejects(
      migrateAll(t.store, t.deps, {
        apply: true,
        ids: 'all-v1',
        waitMs: 360_000,
        noGenerationRunning: false,
        baseline: t.options().dump,
        takeDump: async () => {
          if (++calls > 1) throw new Error('x');
          return { dir: 'd', dump: t.options().dump! };
        },
      }),
      /모두 옮겼어요/
    );
    assert.equal(t.version('n1'), 2);
  });

  it('refuses without a fresh baseline and requires an explicit target', async () => {
    const t = bulk();
    await assert.rejects(
      migrateAll(t.store, t.deps, {
        apply: true,
        ids: ['n1'],
        waitMs: 360_000,
        noGenerationRunning: false,
        takeDump: async () => assert.fail('dumped'),
      }),
      /--dump/
    );
    assert.throws(() => readBulkOptions([]), /--all-v1/);
    assert.throws(() => readBulkOptions(['--all-v1', 'n1']), /--all-v1/);
    assert.throws(() => readBulkOptions(['--all-v1', '--apply']), /--dump/);
    assert.equal(readBulkOptions(['n1']).options.apply, false);
  });
});
