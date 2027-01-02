// 두 덤프를 문서 id별로 비교한다 (SA-06 S1.5 · S3). 결과에는 id와 필드 경로만
// 담고 값은 담지 않는다. 배열 순서는 의미가 있다.
import {
  DUMP_COLLECTIONS,
  type DumpData,
  type DumpDoc,
  type DumpSummary,
  READABLE_DUMP_FORMATS,
} from './dump-format.ts';
import {
  assembleV2,
  FREEZE_FIELDS,
  LEGACY_FIELDS,
  legacyView,
  novelDiff,
  V2_META_FIELDS,
} from './migrate-assemble.ts';
import { diffPaths } from './novel-convert.ts';

export const ALLOWABLE_FIELDS = ['schemaVersion', 'updatedAt'] as const;

export interface CompareOptions {
  // novels 문서에서 달라도 되는 최상위 필드. schemaVersion은 "없음 → 1"만 허용한다.
  allow?: readonly (typeof ALLOWABLE_FIELDS)[number][];
  // 지정하면 after의 모든 소설이 이 schemaVersion이어야 한다.
  expectSchemaVersion?: number;
  // S4 전후 비교: 버전 2 소설의 옛 characters·parts가 통째로 제거된 것과 그 쓰기의
  // updatedAt은 허용하고, after에 옛 필드가 남은 소설이 없어야 한다.
  expectStripped?: boolean;
}

const PATH_LIMIT = 100;

// 값이 있는 항목만 본다(옛 백업에는 format·complete가 없다).
export function summaryProblems(
  before: DumpSummary,
  after: DumpSummary
): string[] {
  const problems: string[] = [];
  for (const [side, s] of [
    ['before', before],
    ['after', after],
  ] as const) {
    if (s.complete !== undefined && s.complete !== true) {
      problems.push(`${side}: 끝까지 만든 덤프가 아님`);
    }
    if (s.format !== undefined && !READABLE_DUMP_FORMATS.includes(s.format)) {
      problems.push(`${side}: 모르는 덤프 형식`);
    }
  }
  if (before.project && after.project && before.project !== after.project) {
    problems.push('before와 after의 프로젝트가 다름');
  }
  return problems;
}

const subdocsOf = (data: DumpData, novelId: string) =>
  data.subdocs?.filter((d) => d.__id.startsWith(`novels/${novelId}/`));

const without = (doc: DumpDoc, keys: readonly string[]) =>
  Object.fromEntries(Object.entries(doc).filter(([k]) => !keys.includes(k)));

// 이행(1 → 2)이나 롤백(2 → 1)이 사이에 있던 소설은 v2 쪽을 조립해 내용을 비교한다.
// 이행이면 문서에 남은 옛 characters·parts와 나머지 필드가 그대로인지도 본다.
function compareAcrossVersions(
  before: DumpDoc,
  after: DumpDoc,
  subdocs: DumpDoc[] | undefined
): string[] {
  const migrated = after.schemaVersion === 2;
  const [v2, v1] = migrated ? [after, before] : [before, after];
  if (!subdocs) return ['v2 쪽 덤프에 하위 컬렉션이 없음'];
  let assembled: ReturnType<typeof assembleV2>;
  try {
    assembled = assembleV2(
      v2.__id,
      v2,
      subdocs.map(({ __id, ...data }) => ({ path: __id, data }))
    );
  } catch (e) {
    return [`조립 실패 ${(e as Error).message}`];
  }
  const out: string[] = [];
  const paths = [
    ...assembled.lossPaths,
    ...novelDiff(legacyView(v1), assembled.novel),
  ];
  if (paths.length) out.push(`조립하면 다름 ${paths.join(', ')}`);
  if (migrated) {
    const ignored = [
      'schemaVersion',
      'updatedAt',
      ...FREEZE_FIELDS,
      ...V2_META_FIELDS,
    ];
    const legacy = diffPaths(
      without(before, ignored),
      without(after, ignored),
      PATH_LIMIT
    );
    if (legacy.length) out.push(`옛 필드가 바뀜 ${legacy.join(', ')}`);
  }
  return out;
}

// 버전 2 소설의 partCount가 챕터 문서 수와 같은지 (SA-06 S3-8). 문제는 id와 수만 담는다.
export function checkPartCounts(data: DumpData): {
  checked: number;
  problems: string[];
} {
  const problems: string[] = [];
  const v2 = data.novels.filter((n) => n.schemaVersion === 2);
  for (const novel of v2) {
    const prefix = `novels/${novel.__id}/parts/`;
    const parts = data.subdocs?.filter(
      (d) =>
        d.__id.startsWith(prefix) && !d.__id.slice(prefix.length).includes('/')
    ).length;
    if (parts !== novel.partCount) {
      problems.push(
        `${novel.__id}: partCount ${novel.partCount}, 챕터 문서 ${parts ?? '없음'}`
      );
    }
  }
  return { checked: v2.length, problems };
}

// before에는 옛 characters·parts가 있었고 after에는 둘 다 없는 버전 2 소설.
export function strippedNovels(before: DumpData, after: DumpData): string[] {
  const next = new Map(after.novels.map((n) => [n.__id, n]));
  return before.novels
    .filter((doc) => {
      const other = next.get(doc.__id);
      return (
        doc.schemaVersion === 2 &&
        other?.schemaVersion === 2 &&
        LEGACY_FIELDS.some((k) => k in doc) &&
        !LEGACY_FIELDS.some((k) => k in other)
      );
    })
    .map((n) => n.__id);
}

export function compareDumps(
  before: DumpData,
  after: DumpData,
  { allow = [], expectSchemaVersion, expectStripped }: CompareOptions = {}
): string[] {
  const problems: string[] = [];
  const crossed = new Set<string>();
  const stripped = new Set(expectStripped ? strippedNovels(before, after) : []);
  for (const name of DUMP_COLLECTIONS) {
    const allowed: readonly string[] = name === 'novels' ? allow : [];
    const index = (side: string, docs: DumpData[typeof name]) => {
      const map = new Map<string, Record<string, unknown>>();
      for (const doc of docs) {
        if (map.has(doc.__id)) {
          problems.push(`${name}/${doc.__id}: ${side}에 중복`);
        }
        map.set(doc.__id, { ...doc });
      }
      return map;
    };
    const a = index('before', before[name]);
    const b = index('after', after[name]);
    for (const [id, doc] of a) {
      const other = b.get(id);
      if (!other) {
        problems.push(`${name}/${id}: after에 없음`);
        continue;
      }
      if (
        name === 'novels' &&
        (doc.schemaVersion === 2) !== (other.schemaVersion === 2)
      ) {
        crossed.add(id);
        const side = other.schemaVersion === 2 ? after : before;
        for (const p of compareAcrossVersions(
          doc as DumpDoc,
          other as DumpDoc,
          subdocsOf(side, id)
        )) {
          problems.push(`novels/${id}: ${p}`);
        }
        continue;
      }
      if (
        name === 'novels' &&
        doc.schemaVersion === 2 &&
        !(before.subdocs && after.subdocs)
      ) {
        problems.push(`novels/${id}: 하위 컬렉션이 없는 덤프라 비교할 수 없음`);
      }
      if (name === 'novels' && stripped.has(id)) {
        for (const key of [...LEGACY_FIELDS, 'updatedAt']) {
          delete doc[key];
          delete other[key];
        }
      }
      // 동결을 풀면 남는 migrating: false는 없는 것과 같다.
      if (name === 'novels') {
        if (doc.migrating === false) delete doc.migrating;
        if (other.migrating === false) delete other.migrating;
      }
      // 버전 1 문서의 structureRev는 롤백·되살리기가 남기는 번호라 내용이 아니다.
      if (name === 'novels' && doc.schemaVersion !== 2) {
        delete doc.structureRev;
        delete other.structureRev;
      }
      if (allowed.includes('updatedAt')) {
        delete doc.updatedAt;
        delete other.updatedAt;
      }
      if (
        allowed.includes('schemaVersion') &&
        !('schemaVersion' in doc) &&
        other.schemaVersion === 1
      ) {
        delete other.schemaVersion;
      }
      const paths = diffPaths(doc, other, PATH_LIMIT);
      if (paths.length) {
        problems.push(`${name}/${id}: 다름 ${paths.join(', ')}`);
      }
    }
    for (const id of b.keys()) {
      if (!a.has(id)) problems.push(`${name}/${id}: before에 없음(새 문서)`);
    }
  }
  // 버전이 바뀐 소설의 하위 문서는 위에서 조립해 비교했다. 옛 덤프에는 없다.
  if (before.subdocs && after.subdocs) {
    const index = (docs: DumpDoc[]) =>
      new Map(
        docs
          .filter((d) => !crossed.has(d.__id.split('/')[1]))
          .map((d) => [
            d.__id,
            allow.includes('updatedAt') ? without(d, ['updatedAt']) : d,
          ])
      );
    const a = index(before.subdocs);
    const b = index(after.subdocs);
    for (const [path, doc] of a) {
      const other = b.get(path);
      if (!other) problems.push(`${path}: after에 없음`);
      else {
        const paths = diffPaths(doc, other, PATH_LIMIT);
        if (paths.length) problems.push(`${path}: 다름 ${paths.join(', ')}`);
      }
    }
    // 버전 1 소설에 남은 하위 문서(롤백·중단된 이행)는 앱이 읽지 않는다.
    const v2 = new Set(
      after.novels.filter((n) => n.schemaVersion === 2).map((n) => n.__id)
    );
    for (const path of b.keys()) {
      if (!a.has(path) && v2.has(path.split('/')[1])) {
        problems.push(`${path}: before에 없음(새 문서)`);
      }
    }
  }
  if (expectSchemaVersion !== undefined) {
    for (const doc of after.novels) {
      if (doc.schemaVersion !== expectSchemaVersion) {
        problems.push(
          `novels/${doc.__id}: after의 schemaVersion이 ${expectSchemaVersion}이 아님`
        );
      }
    }
  }
  if (expectStripped) {
    // 같은 상태의 덤프 둘을 비교하고 PASS로 읽지 않게 한다.
    if (stripped.size === 0) problems.push('옛 필드를 지운 소설이 없음');
    for (const doc of after.novels) {
      if (LEGACY_FIELDS.some((k) => k in doc)) {
        problems.push(`novels/${doc.__id}: after에 옛 필드가 남아 있음`);
      }
    }
  }
  return problems;
}
