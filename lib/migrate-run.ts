// v1 → v2 이행과 v2 → v1 롤백의 진행 (SA-06 S2). SDK를 직접 쓰지 않고 MigrateStore를
// 받는다(실제 구현은 lib/migrate-firestore.ts, 테스트는 메모리 가짜).
//
// 순서: 사전 점검 → 동결(migrating) → 대기 → 다시 읽기 → 복사 → 다시 읽어 대조 →
// 전환(쓰기 한 번). 실패하거나 중단 신호를 받으면 이 실행이 건 동결만 푼다. 이미
// 전환된 문서는 건드리지 않는다. 출력에는 id·개수·필드 경로만 담는다.
import type { AutoRun } from '../types/index';
import { isAutoRunInProgress } from './auto-run.ts';
import {
  DUMP_FORMAT,
  type DumpData,
  type DumpSummary,
  encodeValue,
} from './dump-format.ts';
import {
  assembleV2,
  convertChecked,
  legacyView,
  novelDiff,
  omitStamp,
  type SubDoc,
} from './migrate-assemble.ts';
import { diffPaths } from './novel-convert.ts';
import { checkDumpForApply, schemaStateOf } from './schema-backfill.ts';
import { withTimeout } from './withTimeout.ts';

export const DEFAULT_WAIT_MS = 6 * 60 * 1000;
export const MAX_PLANNED_WRITES = 450;
const MAX_TX_WRITES = 500;
const MAX_DOC_BYTES = 1_000_000;
const OP_TIMEOUT_MS = 60_000;
const UNFREEZE_TRIES = 5;

type Rec = Record<string, unknown>;

export interface MigrateStore {
  projectId: string | undefined;
  // 모든 읽기는 서버에서 한다.
  listNovels(): Promise<{ id: string; data: Rec }[]>;
  get(path: string): Promise<Rec | null>;
  list(path: string): Promise<{ id: string; data: Rec }[]>;
  // 트랜잭션: 다시 읽고 decide가 준 필드만 도장과 함께 update한다(null이면 안 씀).
  // decide는 다시 불릴 수 있고, 던지면 아무것도 쓰지 않는다.
  update(
    path: string,
    decide: (current: Rec | null) => Rec | null
  ): Promise<void>;
  // 트랜잭션: novelPath를 다시 읽어 check한 뒤 data가 있으면 set(도장), 없으면 delete.
  writeSubdocs(
    novelPath: string,
    check: (current: Rec | null) => void,
    ops: { path: string; data?: Rec }[]
  ): Promise<void>;
  now(): unknown; // serverTimestamp()
  remove(): unknown; // deleteField()
}

export interface Deps {
  runId: string;
  now(): number;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
  signal?: AbortSignal;
  log(line: string): void;
}

export interface Options {
  apply: boolean;
  waitMs: number;
  noGenerationRunning: boolean;
  dump?: { summary: DumpSummary; data: DumpData };
  acceptPartCount?: boolean; // 롤백: partCount가 챕터 문서 수와 달라도 진행
}

export type Outcome = 'dry-run' | 'already' | 'done';
export type Kind = 'migrate' | 'rollback';

export const io = <T>(promise: Promise<T>, label: string) =>
  withTimeout(
    promise,
    OP_TIMEOUT_MS,
    label,
    'node scripts/migrate-novel.mjs --status로 상태를 확인하세요'
  );

export const isFrozen = (doc: Rec) => doc.migrating === true;

// 버전이 바뀔 때마다 structureRev를 올린다. 지우지 않고 v1 문서에도 남겨 늘 커지게
// 해야, 롤백 전에 목록을 읽고 대기하던 v2 트랜잭션이 옛 목록으로 저장하지 못한다.
const nextRev = (doc: Rec) => (Number(doc.structureRev) || 0) + 1;

// 앱이 v2 소설을 지우는 중에 남기는 표시. 옮기지도 되돌리지도 않는다.
export function assertNotDeleting(doc: Rec) {
  if (doc.deleting === true) {
    throw new Error('지우는 중인 소설이에요. 앱에서 삭제를 마저 끝내세요');
  }
}
export const encoded = (data: Rec) => encodeValue(data, 'doc');
export const stateOf = (doc: Rec | null) => {
  const s = schemaStateOf(doc);
  return s === 'missing' ? 'v1' : s;
};

export function checkpoint(deps: Deps) {
  if (deps.signal?.aborted) throw new Error('중단 신호를 받았어요');
}

export async function getNovel(
  store: MigrateStore,
  path: string
): Promise<Rec> {
  const doc = await io(store.get(path), '소설 읽기');
  if (!doc) throw new Error(`소설이 없어요: ${path}`);
  return doc;
}

// 하위 문서 전부. 지워진 챕터 문서 아래의 질문은 SDK로 목록을 알 수 없으므로, 알고
// 있는 챕터 id(extraPartIds)는 문서가 없어도 읽는다.
export async function readSubdocs(
  store: Pick<MigrateStore, 'list'>,
  novelId: string,
  extraPartIds: readonly string[] = []
): Promise<SubDoc[]> {
  const base = `novels/${novelId}`;
  const list = async (path: string) =>
    (await io(store.list(path), '하위 문서 읽기')).map((d) => ({
      path: `${path}/${d.id}`,
      data: d.data,
    }));
  const characters = await list(`${base}/characters`);
  const parts = await list(`${base}/parts`);
  const partIds = new Set([
    ...parts.map((p) => p.path.split('/')[3]),
    ...extraPartIds,
  ]);
  const questions: SubDoc[] = [];
  for (const id of partIds) {
    questions.push(...(await list(`${base}/parts/${id}/questions`)));
  }
  return [...characters, ...parts, ...questions];
}

function autoRunGuard(parts: readonly unknown[], deps: Deps, opts: Options) {
  if (opts.noGenerationRunning) return;
  const busy = parts.some((p) =>
    isAutoRunInProgress(
      (p as { autoRun?: AutoRun } | undefined)?.autoRun,
      deps.now()
    )
  );
  if (busy) {
    throw new Error(
      '자동 생성이 진행 중인 챕터가 있어요. 끝난 뒤에 다시 하세요'
    );
  }
}

async function assertNoOtherFrozen(store: MigrateStore, novelId: string) {
  const others = (await io(store.listNovels(), '소설 목록'))
    .filter((n) => n.id !== novelId && isFrozen(n.data))
    .map((n) => n.id);
  if (others.length) {
    throw new Error(
      `다른 소설이 동결돼 있어요: ${others.join(', ')}. --status로 확인하고 --abort 하세요`
    );
  }
}

// 방금 뜬 덤프에 지금 서버 내용이 그대로 있어야 한다.
export function assertDumpCovers(
  opts: Pick<Options, 'dump'>,
  store: MigrateStore,
  deps: Deps,
  novelId: string,
  doc: Rec,
  subdocs: readonly SubDoc[] | null
) {
  if (!opts.dump) throw new Error('--apply에는 --dump <덤프 폴더>가 필요해요');
  const { summary, data } = opts.dump;
  const problems = checkDumpForApply(
    { summary, novels: data.novels },
    { project: store.projectId, ids: [novelId] },
    deps.now()
  );
  const saved = data.novels.find((n) => n.__id === novelId);
  if (saved) {
    const { __id, ...fields } = saved;
    if (diffPaths(omitStamp(fields), omitStamp(encoded(doc) as Rec)).length) {
      problems.push('덤프를 뜬 뒤 소설이 바뀌었어요');
    }
  }
  if (subdocs) {
    if (summary.format !== DUMP_FORMAT || !data.subdocs) {
      problems.push('하위 컬렉션이 없는 덤프예요');
    } else {
      const byPath = (list: [string, Rec][]) => Object.fromEntries(list);
      const dumped = byPath(
        data.subdocs
          .filter((d) => d.__id.startsWith(`novels/${novelId}/`))
          .filter((d) => /\/(characters|parts|questions)\/[^/]+$/.test(d.__id))
          .map(({ __id, ...rest }) => [__id, omitStamp(rest)])
      );
      const live = byPath(
        subdocs.map((d) => [d.path, omitStamp(encoded(d.data) as Rec)])
      );
      if (diffPaths(dumped, live).length) {
        problems.push('덤프를 뜬 뒤 하위 문서가 바뀌었어요');
      }
    }
  }
  if (problems.length) {
    throw new Error(`덤프 확인 실패: ${problems.join(' / ')}. 다시 덤프하세요`);
  }
}

async function freeze(
  store: MigrateStore,
  deps: Deps,
  novelId: string,
  from: 'v1' | 'v2'
) {
  const path = `novels/${novelId}`;
  await io(
    store.update(path, (cur) => {
      if (!cur) throw new Error('소설이 없어요');
      if (isFrozen(cur)) {
        if (cur.migratingRun === deps.runId) return null;
        throw new Error('이미 동결된 소설이에요');
      }
      if (stateOf(cur) !== from) throw new Error('그 사이 버전이 바뀌었어요');
      assertNotDeleting(cur);
      return {
        migrating: true,
        migratingAt: store.now(),
        migratingRun: deps.runId,
      };
    }),
    '동결'
  );
  // 동시에 시작한 다른 실행이 있으면 여기서 둘 중 하나 이상이 멈춘다.
  await assertNoOtherFrozen(store, novelId);
}

export type UnfreezeResult = 'unfrozen' | 'untouched' | 'switched' | 'failed';

// 이 실행(runId)이 건 동결만 푼다. 전환이 끝난 문서는 건드리지 않는다.
async function unfreeze(
  store: MigrateStore,
  deps: Deps,
  novelId: string,
  from: 'v1' | 'v2'
): Promise<UnfreezeResult> {
  for (let attempt = 1; attempt <= UNFREEZE_TRIES; attempt++) {
    let result: UnfreezeResult = 'untouched';
    try {
      await io(
        store.update(`novels/${novelId}`, (cur) => {
          result = 'untouched';
          if (!cur) return null;
          if (stateOf(cur) !== from) {
            result = 'switched';
            return null;
          }
          if (!isFrozen(cur) || cur.migratingRun !== deps.runId) return null;
          result = 'unfrozen';
          return {
            migrating: false,
            migratingAt: store.remove(),
            migratingRun: store.remove(),
          };
        }),
        '동결 해제'
      );
      return result;
    } catch (e) {
      // 응답만 못 받았으면 다음 시도가 'untouched'가 된다.
      deps.log(`동결 해제 실패(${attempt}/${UNFREEZE_TRIES}): ${message(e)}`);
      if (attempt < UNFREEZE_TRIES) await deps.sleep(attempt * 1000);
    }
  }
  return 'failed';
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

// 동결부터 전환까지. 실패하면 동결을 풀고 던진다. body가 전환까지 끝낸다.
async function whileFrozen(
  store: MigrateStore,
  deps: Deps,
  opts: Options,
  novelId: string,
  from: 'v1' | 'v2',
  body: () => Promise<void>
) {
  try {
    checkpoint(deps);
    await freeze(store, deps, novelId, from);
    deps.log(`동결: ${novelId}. ${Math.round(opts.waitMs / 1000)}초 기다려요`);
    checkpoint(deps);
    await deps.sleep(opts.waitMs, deps.signal);
    checkpoint(deps);
    await body();
  } catch (e) {
    const result = await unfreeze(store, deps, novelId, from);
    deps.log(
      {
        unfrozen: '동결을 풀었어요. 버전은 바뀌지 않았어요',
        untouched: '이 실행이 건 동결은 남아 있지 않아요',
        switched: '전환은 이미 반영돼 있어요. --status로 확인하세요',
        failed: `동결을 풀지 못했어요. --abort ${novelId}를 실행하세요`,
      }[result]
    );
    throw e;
  }
}

// 전환 쓰기. 응답을 못 받았으면 다시 읽어 실제 상태로 판단한다.
async function switchVersion(
  store: MigrateStore,
  deps: Deps,
  path: string,
  snapshot: Rec,
  to: 'v1' | 'v2',
  patch: () => Rec
) {
  checkpoint(deps);
  try {
    await io(
      store.update(path, (cur) => {
        if (!cur) throw new Error('소설이 삭제됐어요');
        if (stateOf(cur) === to) return null;
        const changed = diffPaths(encoded(snapshot), encoded(cur));
        if (changed.length) {
          throw new Error(`동결 중에 문서가 바뀌었어요: ${changed.join(', ')}`);
        }
        return patch();
      }),
      '전환'
    );
  } catch (e) {
    const now = await getNovel(store, path).catch(() => null);
    if (!now || stateOf(now) !== to || isFrozen(now)) throw e;
    deps.log('전환 응답을 받지 못했지만 반영된 것을 확인했어요');
  }
}

export async function migrateNovel(
  store: MigrateStore,
  deps: Deps,
  novelId: string,
  opts: Options
): Promise<Outcome> {
  const path = `novels/${novelId}`;
  const doc = await getNovel(store, path);
  assertNotDeleting(doc);
  if (isFrozen(doc)) {
    throw new Error(`동결된 소설이에요. --abort ${novelId} 뒤에 다시 하세요`);
  }
  if (stateOf(doc) === 'v2') {
    deps.log('이미 버전 2예요. 할 일이 없어요');
    return 'already';
  }
  if (stateOf(doc) !== 'v1')
    throw new Error('schemaVersion 값이 예상 밖이에요');
  await assertNoOtherFrozen(store, novelId);
  autoRunGuard((doc.parts ?? []) as unknown[], deps, opts);
  const { docs } = convertChecked(novelId, doc);
  const writes =
    1 + docs.characters.length + docs.parts.length + docs.questions.length;
  deps.log(
    `계획: 쓰기 ${writes} (소설 1, 캐릭터 ${docs.characters.length}, 챕터 ${docs.parts.length}, 질문 ${docs.questions.length})`
  );
  if (writes > MAX_PLANNED_WRITES) {
    throw new Error(`쓰기가 ${MAX_PLANNED_WRITES}개를 넘어요`);
  }
  if (!opts.apply) {
    deps.log('dry-run: 아무것도 쓰지 않았어요');
    return 'dry-run';
  }
  assertDumpCovers(opts, store, deps, novelId, doc, null);

  await whileFrozen(store, deps, opts, novelId, 'v1', async () => {
    const frozen = await getNovel(store, path);
    const mine = (cur: Rec | null) => {
      if (
        !cur ||
        stateOf(cur) !== 'v1' ||
        !isFrozen(cur) ||
        cur.migratingRun !== deps.runId
      ) {
        throw new Error('이 실행의 동결이 풀렸어요');
      }
    };
    mine(frozen);
    autoRunGuard((frozen.parts ?? []) as unknown[], deps, opts);
    if (
      diffPaths(
        legacyView(encoded(doc) as Rec),
        legacyView(encoded(frozen) as Rec)
      ).length
    ) {
      deps.log('참고: 대기 중에 소설이 바뀌었어요. 바뀐 내용을 옮겨요');
    }
    const { docs, subdocs } = convertChecked(novelId, frozen);
    const partIds = docs.parts.map((p) => p.id);
    const wanted = new Set(subdocs.map((d) => d.path));
    const stray = (await readSubdocs(store, novelId, partIds)).filter(
      (d) => !wanted.has(d.path)
    );
    const ops = [
      ...subdocs.map((d) => ({ path: d.path, data: d.data })),
      ...stray.map((d) => ({ path: d.path })),
    ];
    if (ops.length > MAX_TX_WRITES) {
      throw new Error(`쓰기와 삭제가 ${MAX_TX_WRITES}개를 넘어요`);
    }
    checkpoint(deps);
    if (ops.length) {
      await io(store.writeSubdocs(path, mine, ops), '하위 문서 쓰기');
    }
    deps.log(`복사: ${subdocs.length}개, 남은 문서 삭제 ${stray.length}개`);
    checkpoint(deps);

    const back = await readSubdocs(store, novelId, partIds);
    const byPath = (list: readonly SubDoc[]) =>
      Object.fromEntries(list.map((d) => [d.path, encoded(omitStamp(d.data))]));
    const copied = diffPaths(byPath(subdocs), byPath(back));
    if (copied.length) {
      throw new Error(`다시 읽은 하위 문서가 달라요: ${copied.join(', ')}`);
    }
    const meta = { ...docs.meta.data };
    const { novel, lossPaths } = assembleV2(novelId, meta, back);
    const diff = [...lossPaths, ...novelDiff(legacyView(frozen), novel)];
    if (diff.length) {
      throw new Error(`조립하니 원본과 달라요: ${diff.join(', ')}`);
    }
    deps.log('대조: 차이 0');

    await switchVersion(store, deps, path, frozen, 'v2', () => ({
      schemaVersion: 2,
      partCount: docs.parts.length,
      structureRev: nextRev(frozen),
      migrating: store.remove(),
      migratingAt: store.remove(),
      migratingRun: store.remove(),
    }));
    deps.log(`완료: ${novelId}는 버전 2예요`);
  });
  return 'done';
}

export async function rollbackNovel(
  store: MigrateStore,
  deps: Deps,
  novelId: string,
  opts: Options
): Promise<Outcome> {
  const path = `novels/${novelId}`;
  const doc = await getNovel(store, path);
  assertNotDeleting(doc);
  if (isFrozen(doc)) {
    throw new Error(`동결된 소설이에요. --abort ${novelId} 뒤에 다시 하세요`);
  }
  if (stateOf(doc) === 'v1') {
    deps.log('이미 버전 1이에요. 할 일이 없어요');
    return 'already';
  }
  if (stateOf(doc) !== 'v2')
    throw new Error('schemaVersion 값이 예상 밖이에요');
  await assertNoOtherFrozen(store, novelId);

  const assemble = (meta: Rec, subdocs: SubDoc[]) => {
    const chapters = subdocs.filter(
      (d) => d.path.split('/').length === 4 && d.path.split('/')[2] === 'parts'
    );
    autoRunGuard(
      chapters.map((d) => d.data),
      deps,
      opts
    );
    if (meta.partCount !== chapters.length) {
      const note = `partCount ${meta.partCount}, 챕터 문서 ${chapters.length}`;
      if (!opts.acceptPartCount) {
        throw new Error(`${note}. 확인한 뒤 --accept-part-count를 붙이세요`);
      }
      deps.log(`참고: ${note} (챕터 문서를 기준으로 해요)`);
    }
    const { novel, lossPaths } = assembleV2(
      novelId,
      { ...meta, partCount: chapters.length },
      subdocs
    );
    if (lossPaths.length) {
      throw new Error(
        `버전 1로 옮길 수 없는 값이 있어요: ${lossPaths.join(', ')}`
      );
    }
    const bytes = new TextEncoder().encode(
      JSON.stringify({ ...(encoded(meta) as Rec), ...novel })
    ).length;
    if (bytes > MAX_DOC_BYTES) {
      throw new Error(`문서 하나에 담기에 너무 커요(${bytes}바이트)`);
    }
    deps.log(
      `조립: 캐릭터 ${novel.characters.length}, 챕터 ${novel.parts.length}, 질문 ${novel.parts.reduce((n, p) => n + (p.discussionQuestions?.length ?? 0), 0)}`
    );
    return novel;
  };

  const before = await readSubdocs(store, novelId);
  assemble(doc, before);
  if (!opts.apply) {
    deps.log('dry-run: 아무것도 쓰지 않았어요');
    return 'dry-run';
  }
  assertDumpCovers(opts, store, deps, novelId, doc, before);

  await whileFrozen(store, deps, opts, novelId, 'v2', async () => {
    const frozen = await getNovel(store, path);
    if (!isFrozen(frozen) || frozen.migratingRun !== deps.runId) {
      throw new Error('이 실행의 동결이 풀렸어요');
    }
    const subdocs = await readSubdocs(store, novelId);
    const novel = assemble(frozen, subdocs);
    const again = await readSubdocs(store, novelId);
    const byPath = (list: SubDoc[]) =>
      Object.fromEntries(list.map((d) => [d.path, encoded(d.data)]));
    if (diffPaths(byPath(subdocs), byPath(again)).length) {
      throw new Error('동결 중에 하위 문서가 바뀌었어요');
    }
    await switchVersion(store, deps, path, frozen, 'v1', () => ({
      characters: novel.characters,
      parts: novel.parts,
      schemaVersion: 1,
      // 규칙이 롤백 쓰기를 알아보는 표시라서 지우지 않고 false로 둔다.
      migrating: false,
      migratingAt: store.remove(),
      migratingRun: store.remove(),
      partCount: store.remove(),
      structureRev: nextRev(frozen),
    }));
    const after = await getNovel(store, path);
    const diff = novelDiff(legacyView(after), {
      ...legacyView(after),
      characters: novel.characters,
      parts: novel.parts,
    });
    if (diff.length) {
      throw new Error(`쓴 뒤 다시 읽으니 달라요: ${diff.join(', ')}`);
    }
    deps.log(`완료: ${novelId}는 버전 1이에요(하위 문서는 남아 있어요)`);
  });
  return 'done';
}

export async function abortFreeze(
  store: MigrateStore,
  deps: Deps,
  novelId: string
): Promise<void> {
  let wasFrozen = false;
  await io(
    store.update(`novels/${novelId}`, (cur) => {
      if (!cur) throw new Error('소설이 없어요');
      wasFrozen = isFrozen(cur);
      return wasFrozen
        ? {
            migrating: false,
            migratingAt: store.remove(),
            migratingRun: store.remove(),
          }
        : null;
    }),
    '동결 해제'
  );
  deps.log(
    wasFrozen
      ? `${novelId}: 동결을 풀었어요(버전은 그대로)`
      : `${novelId}: 동결돼 있지 않아요`
  );
}

export async function reportStatus(
  store: MigrateStore,
  deps: Deps
): Promise<void> {
  const novels = await io(store.listNovels(), '소설 목록');
  for (const { id, data } of novels) {
    const subdocs = await readSubdocs(
      store,
      id,
      stateOf(data) === 'v1'
        ? ((data.parts ?? []) as { id: string }[]).map((p) => p.id)
        : []
    );
    const count = (name: string) =>
      subdocs.filter((d) => d.path.split('/').at(-2) === name).length;
    const at = data.migratingAt as { toDate?: () => Date } | undefined;
    const notes = [
      isFrozen(data)
        ? `동결 중(${at?.toDate?.().toISOString() ?? '시각 모름'}부터)`
        : '',
      stateOf(data) === 'v1' && subdocs.length ? '남은 하위 문서 있음' : '',
      data.deleting === true ? '지우다 만 소설' : '',
      stateOf(data) === 'v2' && data.partCount !== count('parts')
        ? `partCount ${data.partCount} 불일치`
        : '',
    ].filter(Boolean);
    deps.log(
      `${id} ${stateOf(data)} 하위(캐릭터 ${count('characters')}, 챕터 ${count('parts')}, 질문 ${count('questions')})${notes.length ? ` — ${notes.join(', ')}` : ''}`
    );
  }
  deps.log(
    `소설 ${novels.length}, 버전 2 ${novels.filter((n) => stateOf(n.data) === 'v2').length}, 동결 ${novels.filter((n) => isFrozen(n.data)).length}`
  );
}
