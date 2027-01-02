// 덤프의 소설 하나로 서버 문서를 통째로 되돌린다 (SA-06 S1.5). 기본은 dry-run.
// 사용: npx --yes yarn@1 -s db:restore --dump <되돌릴 덤프> --only <novelId>
//       npx --yes yarn@1 -s db:restore --dump <되돌릴 덤프> --only <novelId> \
//         --apply --current-dump <방금 뜬 덤프> [--recreate]
// --recreate: 지워진 소설을 다시 만들 때만. 출력은 id·필드 경로·개수만.
// 이미지 파일은 되돌리지 않는다. 장면 이미지는 같은 경로를 다시 쓰므로, 되돌린 주소가
// 더 새로운 그림을 보여 줄 수 있다. 자동 생성이 진행 중이면 거부한다.
import { parseArgs } from 'node:util';
import {
  doc,
  getDocFromServer,
  runTransaction,
  terminate,
} from 'firebase/firestore';
import { isSameFolder, loadDump } from '../lib/dump-files.ts';
import { decodeValue, toDumpDoc } from '../lib/dump-format.ts';
import { stampNovelWrite } from '../lib/novel-stamp.ts';
import {
  liveBlocker,
  PATH_LIMIT,
  restoreDiff,
  restoreInTx,
  restoreTarget,
  sourceProblem,
} from '../lib/restore.ts';
import { checkDumpForApply } from '../lib/schema-backfill.ts';

const NOVELS = 'novels';

function readOptions() {
  const { values } = parseArgs({
    options: {
      dump: { type: 'string' },
      only: { type: 'string' },
      apply: { type: 'boolean', default: false },
      'current-dump': { type: 'string' },
      recreate: { type: 'boolean', default: false },
    },
  });
  const { only, apply, recreate } = values;
  const currentPath = values['current-dump'];
  if (!values.dump) throw new Error('--dump <덤프 폴더>가 필요해요');
  if (!only) throw new Error('--only <novelId>가 필요해요 (한 번에 소설 하나)');
  if (apply && !currentPath) {
    throw new Error('--apply에는 --current-dump <방금 뜬 덤프>가 필요해요');
  }
  if (currentPath && isSameFolder(currentPath, values.dump)) {
    throw new Error('--dump와 --current-dump가 같은 폴더예요');
  }
  const source = loadDump(values.dump);
  const problem = sourceProblem(source.summary, source.data.novels);
  if (problem) throw new Error(problem);
  const found = source.data.novels.find((n) => n.__id === only);
  if (!found) throw new Error(`덤프에 없는 소설이에요: ${only}`);
  return {
    only,
    apply,
    recreate,
    project: source.summary.project,
    // 버전 2 덤프는 하위 문서로 조립해 v1로 되살린다.
    target: restoreTarget(found, {
      ...source.summary,
      subdocs: source.data.subdocs,
    }),
    current: currentPath ? loadDump(currentPath) : null,
  };
}

let options;
try {
  options = readOptions();
} catch (e) {
  console.error(e.message);
  process.exit(2);
}

setTimeout(() => {
  console.error('시간 초과(2분). 쓰였는지 모르니 dry-run으로 확인하세요');
  process.exit(1);
}, 120_000).unref();

// 인자를 확인한 뒤에만 운영 DB 설정을 불러온다.
const { db } = await import('../lib/firebase.ts');

const toLive = (snap) =>
  snap.exists() ? toDumpDoc(NOVELS, snap.id, snap.data()) : null;

const size = (novel) =>
  novel
    ? `캐릭터 ${novel.characters?.length ?? 0}, 챕터 ${novel.parts?.length ?? 0}, 질문 ${(novel.parts ?? []).reduce((n, p) => n + (p.discussionQuestions?.length ?? 0), 0)}`
    : '문서 없음';

async function main() {
  const { only, apply, recreate, target, current } = options;
  const project = db.app.options.projectId;
  if (options.project !== undefined && options.project !== project) {
    throw new Error('덤프의 프로젝트가 달라요');
  }
  const ref = doc(db, NOVELS, only);
  const live = toLive(await getDocFromServer(ref));
  const paths = restoreDiff(live, target);
  console.log(`소설 ${only}`);
  console.log(`서버: ${size(live)}`);
  console.log(`덤프: ${size(target)}`);
  console.log(
    `다른 필드 ${paths.length}${paths.length >= PATH_LIMIT ? '+' : ''}${paths.length ? `: ${paths.join(', ')}` : ''}`
  );
  const blocker = liveBlocker(live);
  if (blocker) throw new Error(blocker);
  if (!apply) {
    console.log('dry-run: 아무것도 쓰지 않았어요');
    return;
  }
  if (paths.length === 0) {
    console.log('되돌릴 차이가 없어 쓰지 않았어요');
    return;
  }

  const problems = checkDumpForApply(
    { summary: current.summary, novels: current.data.novels },
    { project, ids: [] },
    Date.now()
  );
  if (problems.length) {
    throw new Error(`--current-dump 확인 실패: ${problems.join(' / ')}`);
  }
  const saved = current.data.novels.find((n) => n.__id === only) ?? null;

  // 쓰기를 보낸 뒤의 실패는 응답만 못 받았을 수 있다.
  let sent = false;
  const unsure = (e) =>
    sent
      ? new Error(`${e.message}\n이미 쓰였을 수 있어요. dry-run으로 확인하세요`)
      : e;
  const result = await runTransaction(db, (tx) =>
    restoreInTx(
      {
        read: async () => toLive(await tx.get(ref)),
        write: (fields) => {
          sent = true;
          tx.set(
            ref,
            stampNovelWrite(
              decodeValue(fields, (path) => doc(db, path), `${NOVELS}/${only}`)
            )
          );
        },
      },
      { target, current: saved, recreate }
    )
  ).catch((e) => {
    throw unsure(e);
  });
  console.log(result === 'recreated' ? '다시 만들었어요' : '되돌렸어요');

  const after = await getDocFromServer(ref).catch((e) => {
    throw unsure(e);
  });
  const left = restoreDiff(toLive(after), target);
  if (left.length) {
    throw new Error(`쓴 뒤 다시 읽으니 달라요: ${left.join(', ')}`);
  }
  console.log('확인: 덤프와 같아요(updatedAt 제외)');
  console.log(
    '이미지 파일은 되돌리지 않았어요. 장면 이미지는 같은 경로를 다시 쓰므로 더 새로운 그림이 보일 수 있어요'
  );
}

try {
  await main();
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
} finally {
  await terminate(db);
}
