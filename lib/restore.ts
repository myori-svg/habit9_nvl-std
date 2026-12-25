// 덤프에서 소설 하나를 되살리는 판단 (SA-06 S1.5). 값은 덤프 표현(encodeValue 결과)
// 으로 비교하고, 결과에는 필드 경로만 담는다. 쓰기는 scripts/fs-restore.mjs가 한다.
import type { AutoRun } from '../types/index';
import { isAutoRunInProgress } from './auto-run.ts';
import { DUMP_FORMAT, type DumpDoc, type DumpSummary } from './dump-format.ts';
import { diffPaths } from './novel-convert.ts';
import { schemaStateOf } from './schema-backfill.ts';

export const PATH_LIMIT = 100;

// id와 쓸 때마다 새로 찍는 도장을 뺀 필드.
function content(doc: DumpDoc): Record<string, unknown> {
  const { __id, updatedAt: _updatedAt, ...rest } = doc;
  return rest;
}

function isMigrating(doc: object): boolean {
  return 'migrating' in doc && doc.migrating !== false;
}

// 덤프의 소설을 쓸 모양으로. 옛 백업처럼 schemaVersion이 없으면 1을 넣는다.
export function restoreTarget(source: DumpDoc): Record<string, unknown> {
  const state = schemaStateOf(source);
  if (state !== 'missing' && state !== 'v1') {
    throw new Error('덤프의 소설이 버전 1이 아니라 되살릴 수 없어요');
  }
  if (isMigrating(source)) {
    throw new Error('덤프의 소설이 이전 중(migrating)이라 되살릴 수 없어요');
  }
  return { ...content(source), schemaVersion: 1 };
}

// 되돌릴 원본 덤프를 믿을 수 없는 이유. 없으면 null. 옛 백업에는 format·complete가 없다.
export function sourceProblem(
  summary: DumpSummary,
  novels: readonly DumpDoc[]
): string | null {
  if (summary.format !== undefined && summary.format !== DUMP_FORMAT) {
    return '모르는 덤프 형식이에요';
  }
  if (summary.complete !== undefined && summary.complete !== true) {
    return '끝까지 만든 덤프가 아니에요';
  }
  if (new Set(novels.map((n) => n.__id)).size !== novels.length) {
    return '덤프에 소설 id가 중복돼 있어요';
  }
  return null;
}

// 지금 서버 문서를 덮어쓰면 안 되는 이유. 없으면 null.
export function liveBlocker(
  live: DumpDoc | null,
  nowMs = Date.now()
): string | null {
  if (live === null) return null;
  const state = schemaStateOf(live);
  if (state === 'v2') {
    return '서버의 소설이 버전 2예요. S2의 되돌리기 스크립트를 쓰세요';
  }
  if (state === 'invalid') return '서버의 schemaVersion 값이 예상 밖이에요';
  if (isMigrating(live)) return '서버의 소설이 이전 중(migrating)이에요';
  const parts = Array.isArray(live.parts) ? live.parts : [];
  if (
    parts.some((p: { autoRun?: AutoRun }) =>
      isAutoRunInProgress(p?.autoRun, nowMs)
    )
  ) {
    return '자동 생성이 진행 중인 챕터가 있어요. 끝난 뒤에 다시 하세요';
  }
  return null;
}

export function restoreDiff(
  live: DumpDoc | null,
  target: Record<string, unknown>
): string[] {
  return diffPaths(live ? content(live) : {}, target, PATH_LIMIT);
}

export interface RestoreTx {
  read(): Promise<DumpDoc | null>;
  write(target: Record<string, unknown>): void;
}

// 문서를 통째로 바꾸므로, 트랜잭션에서 다시 읽은 서버 값이 방금 뜬 덤프(current)와
// 도장까지 똑같을 때만 쓴다. current가 null이면 덤프에 그 소설이 없었다는 뜻이다.
export async function restoreInTx(
  tx: RestoreTx,
  {
    target,
    current,
    recreate,
  }: {
    target: Record<string, unknown>;
    current: DumpDoc | null;
    recreate: boolean;
  }
): Promise<'restored' | 'recreated'> {
  const live = await tx.read();
  const blocker = liveBlocker(live);
  if (blocker) throw new Error(blocker);
  const changed =
    live && current
      ? diffPaths(live, current, PATH_LIMIT)
      : live === current
        ? []
        : ['(문서 유무)'];
  if (changed.length) {
    throw new Error(
      `--current-dump 뒤에 서버가 바뀌었어요(${changed.join(', ')}). 다시 덤프하세요`
    );
  }
  if (live === null && !recreate) {
    throw new Error('삭제된 소설이에요. 다시 만들려면 --recreate를 붙이세요');
  }
  tx.write(target);
  return live ? 'restored' : 'recreated';
}
