// 두 덤프를 문서 id별로 비교한다 (SA-06 S1.5 · S3). 결과에는 id와 필드 경로만
// 담고 값은 담지 않는다. 배열 순서는 의미가 있다.
import {
  DUMP_COLLECTIONS,
  DUMP_FORMAT,
  type DumpData,
  type DumpSummary,
} from './dump-format.ts';
import { diffPaths } from './novel-convert.ts';

export const ALLOWABLE_FIELDS = ['schemaVersion', 'updatedAt'] as const;

export interface CompareOptions {
  // novels 문서에서 달라도 되는 최상위 필드. schemaVersion은 "없음 → 1"만 허용한다.
  allow?: readonly (typeof ALLOWABLE_FIELDS)[number][];
  // 지정하면 after의 모든 소설이 이 schemaVersion이어야 한다.
  expectSchemaVersion?: number;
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
    if (s.format !== undefined && s.format !== DUMP_FORMAT) {
      problems.push(`${side}: 모르는 덤프 형식`);
    }
  }
  if (before.project && after.project && before.project !== after.project) {
    problems.push('before와 after의 프로젝트가 다름');
  }
  return problems;
}

export function compareDumps(
  before: DumpData,
  after: DumpData,
  { allow = [], expectSchemaVersion }: CompareOptions = {}
): string[] {
  const problems: string[] = [];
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
  if (expectSchemaVersion !== undefined) {
    for (const doc of after.novels) {
      if (doc.schemaVersion !== expectSchemaVersion) {
        problems.push(
          `novels/${doc.__id}: after의 schemaVersion이 ${expectSchemaVersion}이 아님`
        );
      }
    }
  }
  return problems;
}
