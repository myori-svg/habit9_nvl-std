// 운영 Firestore를 읽어 저장소 밖에 덤프한다 (SA-06 S1.5). 읽기만 한다.
// 사용: npx --yes yarn@1 -s db:dump [--base <폴더>]
// --base 기본값: $NVL_BACKUP_BASE, 없으면 ~/Backups
// 출력은 폴더 경로와 개수만. 덤프에는 챕터 원문이 있으니 저장소로 옮기지 않는다.
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { terminate } from 'firebase/firestore';
import {
  assertBaseOutsideRepo,
  dumpFolderName,
  writeDump,
} from '../lib/dump-files.ts';
import { readDumpFromServer } from '../lib/dump-run.ts';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));

function readOptions() {
  const { values } = parseArgs({ options: { base: { type: 'string' } } });
  const base = values.base ?? process.env.NVL_BACKUP_BASE ?? '~/Backups';
  if (base === '') throw new Error('--base가 비어 있어요');
  return { base: assertBaseOutsideRepo(base, REPO_ROOT) };
}

let options;
try {
  options = readOptions();
} catch (e) {
  console.error(e.message);
  process.exit(2);
}

setTimeout(() => {
  console.error('시간 초과(2분)');
  process.exit(1);
}, 120_000).unref();

// 인자를 확인한 뒤에만 운영 DB 설정을 불러온다.
const { db } = await import('../lib/firebase.ts');
try {
  const { data, summary } = await readDumpFromServer(db);
  const dir = writeDump(
    options.base,
    dumpFolderName(new Date()),
    data,
    summary
  );
  console.log(`개수: ${JSON.stringify(summary.summary)}`);
  console.log(`덤프: ${dir}`);
} catch (e) {
  console.error(`덤프 실패: ${e.code ?? ''} ${e.message}`);
  process.exitCode = 1;
} finally {
  await terminate(db);
}
