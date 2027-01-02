// 여러 소설을 하나씩 옮긴다 (SA-06 S3-1). 소설 하나의 이전은 migrate-run의 migrateNovel
// 그대로이고, 여기서는 대상 고르기·순서·덤프·요약만 한다.
//
// - 한 번에 하나만 동결한다. 첫 실패에서 멈춘다(그 소설은 v1로 남는다).
// - 덤프는 30분만 유효한데 소설마다 6분을 기다리므로, 소설마다 옮기기 직전에 새로 뜬다.
//   덤프 검사는 완화하지 않는다.
// - 다시 실행하면 이미 옮긴 소설은 건너뛴다.
import { parseArgs } from 'node:util';
import { loadDump } from './dump-files.ts';
import { DUMP_FORMAT } from './dump-format.ts';
import {
  DEFAULT_WAIT_MS,
  type Deps,
  type MigrateStore,
  migrateNovel,
  type Options,
} from './migrate-run.ts';
import { checkDumpForApply, schemaStateOf } from './schema-backfill.ts';

export const DUMP_TIMEOUT_MS = 5 * 60 * 1000;

type Dump = NonNullable<Options['dump']>;
export interface TakenDump {
  dir: string;
  dump: Dump;
}

export interface BulkOptions {
  apply: boolean;
  ids: string[] | 'all-v1';
  waitMs: number;
  noGenerationRunning: boolean;
  baseline?: Dump; // --apply: 실행 전에 뜬 덤프(마지막 전체 비교의 기준)
  takeDump(): Promise<TakenDump>;
  dumpTimeoutMs?: number;
}

// 덤프 읽기는 취소할 수 없어서, 시간 초과나 중단 신호가 오면 기다리기를 그만둔다.
function withLimit<T>(
  work: Promise<T>,
  signal: AbortSignal | undefined,
  ms: number
): Promise<T> {
  return new Promise((resolve, reject) => {
    const fail = (text: string) => () => {
      done();
      reject(new Error(text));
    };
    const onAbort = fail('덤프 중에 중단 신호를 받았어요');
    const timer = setTimeout(
      fail(`덤프가 ${Math.round(ms / 1000)}초 안에 끝나지 않았어요`),
      ms
    );
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    signal?.addEventListener('abort', onAbort);
    if (signal?.aborted) onAbort();
    work.then(
      (value) => {
        done();
        resolve(value);
      },
      (e) => {
        done();
        reject(e);
      }
    );
  });
}

export interface BulkSummary {
  done: string[];
  already: string[];
  planned: string[]; // dry-run
  failed: string[];
  remaining: string[];
}

export function readBulkOptions(argv: string[]) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      apply: { type: 'boolean', default: false },
      'all-v1': { type: 'boolean', default: false },
      dump: { type: 'string' },
      base: { type: 'string' },
      'wait-seconds': { type: 'string' },
      'assert-no-generation-running': { type: 'boolean', default: false },
    },
  });
  const { apply } = values;
  const all = values['all-v1'];
  if (all === positionals.length > 0) {
    throw new Error('<novelId> 목록이나 --all-v1 중 하나가 필요해요');
  }
  if (
    positionals.some((id) => !id || id.includes('/')) ||
    new Set(positionals).size !== positionals.length
  ) {
    throw new Error('novelId가 잘못됐거나 두 번 적혔어요');
  }
  const seconds = values['wait-seconds'];
  const waitMs =
    seconds === undefined ? DEFAULT_WAIT_MS : Number(seconds) * 1000;
  if (!Number.isFinite(waitMs) || waitMs < 0) {
    throw new Error('--wait-seconds는 0 이상의 수예요');
  }
  const noGenerationRunning = values['assert-no-generation-running'];
  if (apply && waitMs < DEFAULT_WAIT_MS && !noGenerationRunning) {
    throw new Error(
      '--apply의 대기는 360초 이상이어야 해요. 생성이 돌 수 없는 것이 확실할 때만 --assert-no-generation-running을 붙이세요'
    );
  }
  if (apply && !values.dump) {
    throw new Error('--apply에는 --dump <덤프 폴더>가 필요해요');
  }
  return {
    base: values.base,
    options: {
      apply,
      ids: all ? ('all-v1' as const) : positionals,
      waitMs,
      noGenerationRunning,
      baseline: values.dump ? loadDump(values.dump) : undefined,
    },
  };
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export async function migrateAll(
  store: MigrateStore,
  newDeps: () => Deps,
  opts: BulkOptions
): Promise<BulkSummary> {
  const deps = newDeps();
  const takeDump = () =>
    withLimit(
      opts.takeDump(),
      deps.signal,
      opts.dumpTimeoutMs ?? DUMP_TIMEOUT_MS
    );
  const novels = await store.listNovels();
  const frozen = novels.filter((n) => n.data.migrating === true);
  if (frozen.length) {
    throw new Error(
      `동결된 소설이 있어요: ${frozen.map((n) => n.id).join(', ')}. --status로 확인하고 --abort 하세요`
    );
  }
  const byId = new Map(novels.map((n) => [n.id, n.data]));
  let ids: string[];
  if (opts.ids === 'all-v1') {
    const v1 = novels.filter(
      (n) => schemaStateOf(n.data) !== 'v2' && n.data.deleting !== true
    );
    ids = v1.map((n) => n.id).sort();
    const skipped = novels.filter((n) => n.data.deleting === true);
    if (skipped.length) {
      deps.log(
        `지우다 만 소설은 건너뛰어요: ${skipped.map((n) => n.id).join(', ')}`
      );
    }
  } else {
    ids = opts.ids;
    const unknown = ids.filter((id) => !byId.has(id));
    if (unknown.length) throw new Error(`없는 소설: ${unknown.join(', ')}`);
  }
  if (opts.apply) {
    if (!opts.baseline) throw new Error('--apply에는 --dump가 필요해요');
    const { summary, data } = opts.baseline;
    const problems = checkDumpForApply(
      { summary, novels: data.novels },
      { project: store.projectId, ids },
      deps.now()
    );
    if (summary.format !== DUMP_FORMAT || !data.subdocs) {
      problems.push('하위 컬렉션이 없는 덤프예요');
    }
    if (problems.length) {
      throw new Error(
        `덤프 확인 실패: ${problems.join(' / ')}. 다시 덤프하세요`
      );
    }
  }
  deps.log(`대상 ${ids.length}개${opts.apply ? '' : ' (dry-run)'}`);

  const result: BulkSummary = {
    done: [],
    already: [],
    planned: [],
    failed: [],
    remaining: [...ids],
  };
  for (const [index, id] of ids.entries()) {
    if (deps.signal?.aborted) break;
    deps.log(`[${index + 1}/${ids.length}] ${id}`);
    try {
      const dump =
        opts.apply && schemaStateOf(byId.get(id) ?? null) !== 'v2'
          ? (await takeDump()).dump
          : undefined;
      const outcome = await migrateNovel(store, newDeps(), id, {
        apply: opts.apply,
        waitMs: opts.waitMs,
        noGenerationRunning: opts.noGenerationRunning,
        dump,
      });
      result[outcome === 'dry-run' ? 'planned' : outcome].push(id);
    } catch (e) {
      result.failed.push(id);
      deps.log(`실패: ${id}: ${deps.signal?.aborted ? '중단' : message(e)}`);
      // 옮길 때는 첫 실패에서 멈춘다. dry-run은 문제를 모두 알려 준다.
      if (opts.apply) {
        result.remaining = result.remaining.filter((x) => x !== id);
        break;
      }
    }
    result.remaining = result.remaining.filter((x) => x !== id);
  }

  const list = (label: string, of: string[]) =>
    of.length ? `, ${label} ${of.length} (${of.join(', ')})` : '';
  deps.log(
    `요약: 옮김 ${result.done.length}, 이미 v2 ${result.already.length}, 계획 ${result.planned.length}${list('실패', result.failed)}${list('남음', result.remaining)}`
  );
  if (result.failed.length || result.remaining.length) {
    throw new Error('끝나지 않았어요. 원인을 고친 뒤 다시 실행하세요');
  }
  if (opts.apply) {
    let dir: string;
    try {
      ({ dir } = await takeDump());
    } catch (e) {
      throw new Error(
        `소설은 모두 옮겼어요. 마지막 덤프만 실패했어요(${message(e)}). db:dump로 덤프를 뜨고 --dump로 준 덤프와 비교하세요`
      );
    }
    deps.log(
      `마지막 덤프: ${dir}. --dump로 준 덤프와 verify:dump로 비교하세요`
    );
  }
  return result;
}
