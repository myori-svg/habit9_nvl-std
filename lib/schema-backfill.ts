// schemaVersion 백필의 판단 (SA-06 S1.5). SDK 없이 node --test로 검사한다.
// 실제 읽기·쓰기는 scripts/backfill-schema-version.mjs가 한다.
import { DUMP_FORMAT, type DumpDoc, type DumpSummary } from './dump-format.ts';

export const DUMP_MAX_AGE_MS = 30 * 60 * 1000;
const CLOCK_SKEW_MS = 60 * 1000;

export type SchemaState = 'deleted' | 'missing' | 'v1' | 'v2' | 'invalid';

// data가 null이면 문서가 없다. 필드가 "있는데 값이 이상함"(null, "1", 3 …)은 invalid.
export function schemaStateOf(data: object | null): SchemaState {
  if (data === null) return 'deleted';
  if (!('schemaVersion' in data)) return 'missing';
  if (data.schemaVersion === 1) return 'v1';
  if (data.schemaVersion === 2) return 'v2';
  return 'invalid';
}

export type BackfillOutcome = 'updated' | 'deleted' | 'v1' | 'v2';

export interface BackfillTx {
  read(): Promise<object | null>;
  write(update: { schemaVersion: 1 }): void;
}

// 트랜잭션 안에서 문서를 다시 읽고, 필드가 없을 때만 쓴다. 지워진 문서는 만들지
// 않고(update만 쓴다), 이미 값이 있으면 건드리지 않는다. 이상한 값이면 멈춘다.
export async function backfillInTx(tx: BackfillTx): Promise<BackfillOutcome> {
  const state = schemaStateOf(await tx.read());
  if (state === 'invalid') throw new Error('schemaVersion 값이 예상 밖이에요');
  if (state !== 'missing') return state;
  tx.write({ schemaVersion: 1 });
  return 'updated';
}

export function planBackfill(
  novels: readonly { id: string; data: object }[],
  only?: string
): Record<'missing' | 'v1' | 'v2' | 'invalid', string[]> {
  if (only !== undefined && !novels.some((n) => n.id === only)) {
    throw new Error(`--only 소설이 서버에 없어요: ${only}`);
  }
  const plan = {
    missing: [] as string[],
    v1: [] as string[],
    v2: [] as string[],
    invalid: [] as string[],
  };
  for (const { id, data } of novels) {
    const state = schemaStateOf(data) as keyof typeof plan;
    // 이상한 값은 --only와 상관없이 전부 알린다(하나라도 있으면 쓰지 않는다).
    if (only === undefined || id === only || state === 'invalid') {
      plan[state].push(id);
    }
  }
  return plan;
}

// --apply 전에 덤프가 되돌릴 근거가 되는지 확인한다. 문제 목록(없으면 빈 배열).
export function checkDumpForApply(
  dump: { summary: DumpSummary; novels: readonly DumpDoc[] },
  live: { project: string | undefined; ids: readonly string[] },
  nowMs: number
): string[] {
  const { summary, novels } = dump;
  const problems: string[] = [];
  if (summary.format !== DUMP_FORMAT) {
    problems.push('덤프 형식이 옛것이거나 알 수 없어요. 새로 덤프하세요');
  } else if (summary.complete !== true) {
    problems.push('fs-dump가 끝까지 만든 덤프가 아니에요');
  }
  if (summary.project !== live.project) {
    problems.push('덤프의 프로젝트가 달라요');
  }
  const age = nowMs - Date.parse(summary.exportedAt ?? '');
  if (!(age >= -CLOCK_SKEW_MS && age <= DUMP_MAX_AGE_MS)) {
    problems.push('덤프가 30분보다 오래됐거나 시각을 알 수 없어요');
  }
  const dumped = new Set(novels.map((n) => n.__id));
  const uncovered = live.ids.filter((id) => !dumped.has(id));
  if (uncovered.length) {
    problems.push(`덤프에 없는 소설: ${uncovered.join(', ')}`);
  }
  return problems;
}
