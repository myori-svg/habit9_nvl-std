// migrate-novel · rollback-novel · migrate-all · strip-legacy 스크립트의 공통 실행부
// (SA-06 S2·S3·S4).
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { loadDump } from './dump-files.ts';
import { migrateAll, readBulkOptions, type TakenDump } from './migrate-bulk.ts';
import {
  abortFreeze,
  DEFAULT_WAIT_MS,
  type Deps,
  type Kind,
  type MigrateStore,
  migrateNovel,
  reportStatus,
  rollbackNovel,
} from './migrate-run.ts';
import { readStripOptions, stripLegacy } from './strip-legacy.ts';

function readOptions(kind: Kind, argv: string[]) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      apply: { type: 'boolean', default: false },
      dump: { type: 'string' },
      'wait-seconds': { type: 'string' },
      'assert-no-generation-running': { type: 'boolean', default: false },
      'accept-part-count': { type: 'boolean', default: false },
      status: { type: 'boolean', default: false },
      abort: { type: 'string' },
    },
  });
  const { status, abort, apply } = values;
  const novelId = positionals[0];
  if (status || abort !== undefined) {
    if (positionals.length || apply || (status && abort !== undefined)) {
      throw new Error('--status나 --abort <novelId>는 혼자 써요');
    }
    if (abort === '') throw new Error('--abort에 소설 id가 필요해요');
  } else if (positionals.length !== 1 || !novelId || novelId.includes('/')) {
    throw new Error('<novelId> 하나가 필요해요 (또는 --status, --abort)');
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
  if (values['accept-part-count'] && kind !== 'rollback') {
    throw new Error('--accept-part-count는 롤백에서만 써요');
  }
  return {
    status,
    abort,
    novelId,
    options: {
      apply,
      waitMs,
      noGenerationRunning,
      acceptPartCount: values['accept-part-count'],
      dump: values.dump ? loadDump(values.dump) : undefined,
    },
  };
}

export async function runCli(
  kind: Kind,
  argv: string[],
  // 인자를 확인한 뒤에만 부른다(운영 DB 설정은 여기서 불러온다).
  open: () => Promise<{ store: MigrateStore; close(): Promise<void> }>
): Promise<void> {
  let parsed: ReturnType<typeof readOptions>;
  try {
    parsed = readOptions(kind, argv);
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 2;
    return;
  }

  await withStore(open, async (store, newDeps) => {
    const deps = newDeps();
    if (parsed.status) await reportStatus(store, deps);
    else if (parsed.abort !== undefined) {
      await abortFreeze(store, deps, parsed.abort);
    } else {
      const run = kind === 'migrate' ? migrateNovel : rollbackNovel;
      await run(store, deps, parsed.novelId as string, parsed.options);
    }
  });
}

type Open = () => Promise<{ store: MigrateStore; close(): Promise<void> }>;

// 종료 신호를 동결 정리로 바꾸고, 저장소를 열어 work를 실행한 뒤 프로세스를 끝낸다.
// newDeps는 실행 id가 새로운 Deps를 만든다(소설마다 하나).
async function withStore(
  open: Open,
  work: (store: MigrateStore, newDeps: () => Deps) => Promise<void>,
  onSignal = '멈추고 동결을 정리해요. 잠시 기다려 주세요'
): Promise<void> {
  // 터미널이 닫혀(SIGHUP) 출력이 실패해도 동결 해제는 끝까지 한다.
  process.stdout.on('error', () => {});
  process.stderr.on('error', () => {});
  const controller = new AbortController();
  for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    // 여러 번 받아도 정리가 끝날 때까지 종료하지 않는다(강제 종료는 SIGKILL).
    process.on(name, () => {
      console.error(`${name}: ${onSignal}`);
      controller.abort();
    });
  }
  const newDeps = (): Deps => ({
    runId: randomUUID(),
    now: Date.now,
    sleep: (ms, signal) => delay(ms, undefined, { signal }),
    signal: controller.signal,
    log: (line) => console.log(line),
  });

  let close = async () => {};
  try {
    const opened = await open();
    close = opened.close;
    await work(opened.store, newDeps);
    process.exitCode = 0;
  } catch (e) {
    console.error(
      controller.signal.aborted ? '중단했어요' : (e as Error).message
    );
    process.exitCode = 1;
  } finally {
    // 응답 없는 연결 때문에 프로세스가 남지 않게 잠깐만 기다리고 끝낸다.
    await Promise.race([close().catch(() => {}), delay(5000)]);
    process.exit();
  }
}

export async function runBulkCli(
  argv: string[],
  open: Open,
  // 새 덤프를 떠서 읽어 온다. 저장소를 연 뒤에만 부른다.
  dumper: (base: string | undefined) => () => Promise<TakenDump>
): Promise<void> {
  let parsed: ReturnType<typeof readBulkOptions>;
  try {
    parsed = readBulkOptions(argv);
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 2;
    return;
  }
  await withStore(open, async (store, newDeps) => {
    await migrateAll(store, newDeps, {
      ...parsed.options,
      takeDump: dumper(parsed.base),
    });
  });
}

export async function runStripCli(argv: string[], open: Open): Promise<void> {
  let options: ReturnType<typeof readStripOptions>;
  try {
    // 보존 기간 전의 --apply는 운영 DB에 접속하기 전에 거부한다.
    options = readStripOptions(argv, Date.now());
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 2;
    return;
  }
  await withStore(
    open,
    async (store, newDeps) => {
      await stripLegacy(store, newDeps(), options);
    },
    '안전한 곳에서 멈춰요. 잠시 기다려 주세요'
  );
}
