// schemaVersion 필드가 없는 소설에만 schemaVersion: 1을 쓴다 (SA-06 S1.5).
// 기본은 dry-run(읽기만). 쓰려면 --apply와 30분 안에 만든 덤프 폴더가 필요하다.
// 사용: npx --yes yarn@1 -s db:backfill-schema-version [--only <novelId>]
//       npx --yes yarn@1 -s db:backfill-schema-version \
//         --apply --dump <덤프 폴더> [--only <novelId>]
// 소설 하나씩 트랜잭션으로 처리하므로 중간에 끊겨도 다시 실행하면 이어서 한다.
// 출력은 소설 id와 개수만.
import { parseArgs } from 'node:util';
import {
  collection,
  doc,
  getDocsFromServer,
  runTransaction,
  terminate,
} from 'firebase/firestore';
import { loadDump } from '../lib/dump-files.ts';
import { stampNovelWrite } from '../lib/novel-stamp.ts';
import {
  backfillInTx,
  checkDumpForApply,
  planBackfill,
} from '../lib/schema-backfill.ts';

const NOVELS = 'novels';

function readOptions() {
  const { values } = parseArgs({
    options: {
      apply: { type: 'boolean', default: false },
      dump: { type: 'string' },
      only: { type: 'string' },
    },
  });
  if (values.only === '') throw new Error('--only에 소설 id가 필요해요');
  if (values.apply && !values.dump) {
    throw new Error('--apply에는 --dump <덤프 폴더>가 필요해요');
  }
  const dump = values.dump ? loadDump(values.dump) : null;
  return { apply: values.apply, only: values.only, dump };
}

let options;
try {
  options = readOptions();
} catch (e) {
  console.error(e.message);
  process.exit(2);
}

const list = (label, ids) =>
  console.log(
    `${label} ${ids.length}${ids.length ? `: ${ids.join(', ')}` : ''}`
  );

// 시간 초과 때 어디까지 했는지 알리기 위한 진행 상황.
const progress = { targets: [], handled: 0, updated: [] };

setTimeout(() => {
  console.error('시간 초과(2분). 다시 dry-run으로 상태를 확인하세요');
  list('쓴 것이 확인된 소설', progress.updated);
  const rest = progress.targets.slice(progress.handled);
  list('결과를 모름(쓰였을 수 있음)', rest.slice(0, 1));
  list('쓰지 않은 소설', rest.slice(1));
  process.exit(1);
}, 120_000).unref();

// 인자를 확인한 뒤에만 운영 DB 설정을 불러온다.
const { db } = await import('../lib/firebase.ts');

async function readNovels() {
  const snap = await getDocsFromServer(collection(db, NOVELS));
  return snap.docs.map((d) => ({ id: d.id, data: d.data() }));
}

function backfill(novelId) {
  const ref = doc(db, NOVELS, novelId);
  return runTransaction(
    db,
    (tx) =>
      backfillInTx({
        read: async () => {
          const snap = await tx.get(ref);
          return snap.exists() ? snap.data() : null;
        },
        write: (update) => tx.update(ref, stampNovelWrite(update)),
      }),
    { maxAttempts: 10 }
  );
}

async function main() {
  const { apply, only, dump } = options;
  const novels = await readNovels();
  if (novels.length === 0) throw new Error('서버에서 소설을 읽지 못했어요');
  const plan = planBackfill(novels, only);
  console.log(`서버의 소설 ${novels.length}${only ? ` (대상 ${only})` : ''}`);
  list('필드 없음(쓸 대상)', plan.missing);
  list('이미 1', plan.v1);
  list('이미 2', plan.v2);
  list('예상 밖 값', plan.invalid);
  if (plan.invalid.length) {
    throw new Error('예상 밖 schemaVersion이 있어 아무것도 쓰지 않았어요');
  }

  if (dump) {
    const problems = checkDumpForApply(
      { summary: dump.summary, novels: dump.data.novels },
      { project: db.app.options.projectId, ids: novels.map((n) => n.id) },
      Date.now()
    );
    if (problems.length) {
      throw new Error(`덤프 확인 실패: ${problems.join(' / ')}`);
    }
    console.log('덤프 확인: 통과');
  }
  if (!apply) {
    console.log('dry-run: 아무것도 쓰지 않았어요');
    return;
  }

  progress.targets = plan.missing;
  const done = { updated: progress.updated, v1: [], v2: [], deleted: [] };
  for (const [index, id] of plan.missing.entries()) {
    try {
      done[await backfill(id)].push(id);
      progress.handled = index + 1;
    } catch (e) {
      list('쓴 소설', done.updated);
      list('결과를 모름(쓰였을 수 있음)', [id]);
      list('쓰지 않은 소설', plan.missing.slice(index + 1));
      throw new Error(`${id}에서 실패: ${e.code ?? ''} ${e.message}`);
    }
  }
  list('쓴 소설', done.updated);
  list('이미 값이 있음(이번 실행에서 쓰였을 수도 있음)', [
    ...done.v1,
    ...done.v2,
  ]);
  list('그 사이 삭제돼 건너뜀', done.deleted);

  const left = planBackfill(await readNovels(), undefined);
  const remaining = only
    ? left.missing.filter((id) => id === only)
    : left.missing;
  list('끝난 뒤에도 필드 없음', remaining);
  if (remaining.length || left.invalid.length) {
    throw new Error('확인 실패: dry-run으로 다시 확인하세요');
  }
  console.log('완료');
}

try {
  await main();
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
} finally {
  await terminate(db);
}
