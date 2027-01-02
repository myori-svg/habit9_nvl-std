// 버전 2 소설 문서에 남은 옛 characters·parts 배열을 지운다 (SA-06 S4). 기본은 dry-run.
// SDK를 직접 쓰지 않고 migrate-run의 MigrateStore를 받는다.
//
// 소설 하나씩: 문서·하위 문서 읽기 → 조립 확인 → 덤프 확인 → 트랜잭션에서 문서를 다시
// 읽어 그대로면 두 필드만 deleteField()로 제거(도장 포함) → 다시 읽어 대조. 첫 실패에서
// 멈추고, 다시 실행하면 이미 지운 소설은 건너뛴다. 옛 배열은 이전 뒤의 수정이 없는 낡은
// 값이라 하위 문서와 다른 것은 실패가 아니다. 출력에는 id·개수·필드 경로만 담는다.
import { parseArgs } from 'node:util';
import { loadDump } from './dump-files.ts';
import { assembleV2, LEGACY_FIELDS, novelDiff } from './migrate-assemble.ts';
import {
  assertDumpCovers,
  assertNotDeleting,
  checkpoint,
  type Deps,
  encoded,
  getNovel,
  io,
  isFrozen,
  type MigrateStore,
  type Options,
  readSubdocs,
  stateOf,
} from './migrate-run.ts';
import { diffPaths } from './novel-convert.ts';
import { addScenePaths } from './scene-cleanup.ts';

// 옛 필드 보존 기간(이전 뒤 최소 2주). 이 시각 전에는 --apply를 거부한다.
export const STRIP_NOT_BEFORE = Date.parse('2027-01-09T00:00:00+09:00');

export interface StripOptions {
  apply: boolean;
  ids: string[] | 'all';
  dump?: Options['dump'];
}

// 옛 배열에만 있는 id 수. 앱에서 정상으로 지워도 생기므로 거부하지 않고 알리기만 한다.
export interface LegacyOnly {
  characters: number;
  chapters: number;
  questions: number;
}

export interface StripSummary {
  stripped: string[];
  already: string[];
  planned: string[]; // dry-run
  // 이 실행에서 살펴본 소설의 합. 이미 지운 소설은 셀 수 없다.
  legacyOnly: LegacyOnly;
  legacyUnknown: string[]; // 옛 배열의 모양이 달라 셀 수 없는 소설
}

// 지우는 쓰기를 보낸 뒤의 실패. removed가 false면 지워졌는지 알 수 없다.
class AfterWriteError extends Error {
  removed: boolean;
  constructor(removed: boolean, cause: unknown) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    super(
      removed
        ? `옛 필드는 이미 지워졌어요. 다시 실행하면 다음 소설부터 이어져요. 확인 실패: ${reason}`
        : `옛 필드가 지워졌는지 확인하지 못했어요. 다시 실행하면 상태를 확인하고 이어져요. ${reason}`
    );
    this.removed = removed;
  }
}

type Rec = Record<string, unknown>;

const hasLegacy = (doc: Rec) => LEGACY_FIELDS.some((key) => key in doc);

function assertApplyAllowed(apply: boolean, now: number) {
  if (apply && !(now >= STRIP_NOT_BEFORE)) {
    throw new Error(
      '옛 필드 보존 기간이에요. --apply는 2027-01-09(한국 시간)부터 할 수 있어요. 지금은 --apply 없이 dry-run만 하세요'
    );
  }
}

export function readStripOptions(argv: string[], now: number): StripOptions {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      apply: { type: 'boolean', default: false },
      all: { type: 'boolean', default: false },
      dump: { type: 'string' },
    },
  });
  const { apply, all } = values;
  const [id] = positionals;
  if (all ? positionals.length > 0 : positionals.length !== 1) {
    throw new Error('<novelId> 하나나 --all 중 하나가 필요해요');
  }
  if (!all && (!id || id.includes('/'))) {
    throw new Error('novelId가 잘못됐어요');
  }
  assertApplyAllowed(apply, now);
  if (apply && !values.dump) {
    throw new Error('--apply에는 --dump <덤프 폴더>가 필요해요');
  }
  return {
    apply,
    ids: all ? 'all' : positionals,
    dump: values.dump ? loadDump(values.dump) : undefined,
  };
}

function assemble(
  novelId: string,
  meta: Rec,
  subdocs: Parameters<typeof assembleV2>[2]
) {
  const { novel, lossPaths } = assembleV2(novelId, meta, subdocs);
  if (lossPaths.length) {
    throw new Error(`조립에서 빠지는 값이 있어요: ${lossPaths.join(', ')}`);
  }
  return novel;
}

// 옛 배열만 가리키는 장면 이미지 경로 수. 지우고 나면 cleanup의 참조에서 빠진다.
function legacyOnlyScenePaths(
  novelId: string,
  legacy: unknown,
  parts: unknown
): number | null {
  if (legacy === undefined) return 0;
  try {
    const before = new Set<string>();
    const kept = new Set<string>();
    addScenePaths(before, novelId, legacy);
    addScenePaths(kept, novelId, parts);
    return [...before].filter((p) => !kept.has(p)).length;
  } catch {
    return null;
  }
}

function idsOf(list: unknown): string[] {
  if (list === undefined) return [];
  if (!Array.isArray(list)) throw new Error('not an array');
  return list.map((item) => {
    const id = (item as { id?: unknown } | null)?.id;
    if (typeof id !== 'string' || !id) throw new Error('no id');
    return id;
  });
}

const questionIds = (parts: unknown): string[] =>
  Array.isArray(parts)
    ? parts.flatMap((p: { discussionQuestions?: unknown }) => {
        if (p.discussionQuestions === undefined) throw new Error('no list');
        return idsOf(p.discussionQuestions);
      })
    : [];

function countLegacyOnly(
  doc: Rec,
  novel: ReturnType<typeof assemble>
): LegacyOnly | null {
  try {
    const missing = (old: string[], now: string[]) => {
      const kept = new Set(now);
      return old.filter((id) => !kept.has(id)).length;
    };
    return {
      characters: missing(idsOf(doc.characters), idsOf(novel.characters)),
      chapters: missing(idsOf(doc.parts), idsOf(novel.parts)),
      questions: missing(questionIds(doc.parts), questionIds(novel.parts)),
    };
  } catch {
    return null;
  }
}

const describe = (n: LegacyOnly) =>
  `캐릭터 ${n.characters}, 챕터 ${n.chapters}, 질문 ${n.questions}`;

async function stripNovel(
  store: MigrateStore,
  deps: Deps,
  novelId: string,
  opts: StripOptions,
  totals: StripSummary
): Promise<'stripped' | 'already' | 'planned'> {
  const path = `novels/${novelId}`;
  // 문서를 하위 문서 목록보다 먼저 읽는다. 그 뒤에 챕터가 늘거나 줄면 structureRev가
  // 올라 트랜잭션의 비교에서 걸린다.
  const doc = await getNovel(store, path);
  if (stateOf(doc) !== 'v2') {
    throw new Error(
      `버전 2가 아닌 소설은 지우지 않아요(${stateOf(doc)}). 옛 필드가 유일한 원본이에요`
    );
  }
  if (!hasLegacy(doc)) {
    deps.log('옛 필드가 이미 없어요');
    return 'already';
  }
  assertNotDeleting(doc);
  if (isFrozen(doc)) {
    throw new Error(
      '동결된 소설이에요. node scripts/migrate-novel.mjs --status로 확인하세요'
    );
  }
  const subdocs = await readSubdocs(store, novelId);
  const novel = assemble(novelId, doc, subdocs);
  const only = legacyOnlyScenePaths(novelId, doc.parts, novel.parts);
  deps.log(
    `조립: 캐릭터 ${novel.characters.length}, 챕터 ${novel.parts.length}. 지울 필드 ${LEGACY_FIELDS.filter((k) => k in doc).join(', ')}. 옛 배열에만 있는 장면 이미지 경로 ${only ?? '확인 불가'}`
  );
  const lost = countLegacyOnly(doc, novel);
  deps.log(`옛 배열에만 있는 것: ${lost ? describe(lost) : '확인 불가'}`);
  if (lost) {
    totals.legacyOnly.characters += lost.characters;
    totals.legacyOnly.chapters += lost.chapters;
    totals.legacyOnly.questions += lost.questions;
  } else totals.legacyUnknown.push(novelId);
  if (!opts.apply) return 'planned';
  assertDumpCovers(opts, store, deps, novelId, doc, subdocs);

  checkpoint(deps);
  try {
    await io(
      store.update(path, (cur) => {
        if (!cur) throw new Error('소설이 삭제됐어요');
        if (stateOf(cur) === 'v2' && !hasLegacy(cur)) return null;
        const changed = diffPaths(encoded(doc), encoded(cur));
        if (changed.length) {
          throw new Error(
            `그 사이 문서가 바뀌었어요: ${changed.join(', ')}. 다시 실행하세요`
          );
        }
        return { characters: store.remove(), parts: store.remove() };
      }),
      '옛 필드 제거'
    );
  } catch (e) {
    // 응답만 못 받았으면 다시 읽어 실제 상태로 판단한다.
    const now = await getNovel(store, path).catch(() => null);
    if (!now) throw new AfterWriteError(false, e);
    if (hasLegacy(now)) throw e;
    deps.log('응답을 받지 못했지만 반영된 것을 확인했어요');
  }

  const after = await getNovel(store, path).catch((e) => {
    throw new AfterWriteError(false, e);
  });
  if (hasLegacy(after)) {
    throw new Error('쓴 뒤에도 옛 필드가 남아 있어요. 원인을 확인하세요');
  }
  try {
    await verifyStripped(store, novelId, doc, after, novel);
  } catch (e) {
    throw new AfterWriteError(true, e);
  }
  deps.log('대조: 옛 필드 없음, 나머지 차이 0');
  return 'stripped';
}

// 지운 뒤의 문서와 하위 문서가 지우기 전과 같은지.
async function verifyStripped(
  store: MigrateStore,
  novelId: string,
  doc: Rec,
  after: Rec,
  novel: ReturnType<typeof assemble>
) {
  const meta = (data: Rec) => {
    const {
      characters: _characters,
      parts: _parts,
      updatedAt: _updatedAt,
      ...rest
    } = encoded(data) as Rec;
    return rest;
  };
  const changed = diffPaths(meta(doc), meta(after));
  if (changed.length) {
    throw new Error(`쓴 뒤 다른 필드가 달라요: ${changed.join(', ')}`);
  }
  const back = assemble(novelId, after, await readSubdocs(store, novelId));
  const diff = novelDiff(novel, back);
  if (diff.length) {
    throw new Error(`쓴 뒤 조립하니 달라요: ${diff.join(', ')}`);
  }
}

export async function stripLegacy(
  store: MigrateStore,
  deps: Deps,
  opts: StripOptions
): Promise<StripSummary> {
  assertApplyAllowed(opts.apply, deps.now());
  let ids: string[];
  if (opts.ids === 'all') {
    const novels = await io(store.listNovels(), '소설 목록');
    // 하나라도 v1이면 S4를 시작할 때가 아니므로 아무것도 지우기 전에 멈춘다.
    const old = novels.filter((n) => stateOf(n.data) !== 'v2').map((n) => n.id);
    if (old.length) {
      throw new Error(`버전 2가 아닌 소설이 있어요: ${old.join(', ')}`);
    }
    ids = novels.map((n) => n.id).sort();
  } else {
    ids = opts.ids;
  }
  deps.log(`대상 ${ids.length}개${opts.apply ? '' : ' (dry-run)'}`);

  const result: StripSummary = {
    stripped: [],
    already: [],
    planned: [],
    legacyOnly: { characters: 0, chapters: 0, questions: 0 },
    legacyUnknown: [],
  };
  const legacyTotal = () =>
    `옛 배열에만 있는 것(이번에 살펴본 소설의 합): ${describe(result.legacyOnly)}${result.legacyUnknown.length ? `, 확인 불가 ${result.legacyUnknown.length} (${result.legacyUnknown.join(', ')})` : ''}`;
  for (const [index, id] of ids.entries()) {
    try {
      checkpoint(deps);
      deps.log(`[${index + 1}/${ids.length}] ${id}`);
      result[await stripNovel(store, deps, id, opts, result)].push(id);
    } catch (e) {
      // 쓰기를 보낸 소설은 남은 것으로 세지 않는다.
      const sent = e instanceof AfterWriteError;
      const removed = sent && e.removed;
      const done = result.stripped.length + (removed ? 1 : 0);
      // 신호를 받은 뒤에는 CLI가 '중단했어요'만 출력하므로 이유를 여기서 남긴다.
      if (sent && deps.signal?.aborted) deps.log(e.message);
      deps.log(
        `멈춤: ${id}. 지움 ${done}${removed ? '(이 소설 포함, 확인 실패)' : ''}${sent && !removed ? ', 확인 못함 1' : ''}, 남음 ${ids.length - index - (sent ? 1 : 0)}. 원인을 확인한 뒤 다시 실행하세요`
      );
      deps.log(legacyTotal());
      throw e;
    }
  }
  deps.log(
    `요약: 지움 ${result.stripped.length}, 이미 없음 ${result.already.length}, 계획 ${result.planned.length}${opts.apply ? '' : '. dry-run: 아무것도 쓰지 않았어요'}`
  );
  deps.log(legacyTotal());
  return result;
}
