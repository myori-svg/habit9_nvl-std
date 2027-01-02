// 여러 소설을 하나씩 버전 2로 옮긴다 (SA-06 S3-1). 기본은 dry-run.
// 사용: node scripts/migrate-all.mjs --all-v1
//       node scripts/migrate-all.mjs --all-v1 --apply --dump <방금 뜬 덤프>
//       node scripts/migrate-all.mjs <id> <id> … [--apply --dump <덤프>]
// --apply는 소설마다 옮기기 직전에 덤프를 새로 뜨고, 끝나면 마지막 덤프를 뜬다
// (--base 기본값: $NVL_BACKUP_BASE, 없으면 ~/Backups). 첫 실패에서 멈추며 다시 실행하면
// 이어진다. --wait-seconds, --assert-no-generation-running, Ctrl-C는 migrate-novel과 같다.
// 신호가 node에 바로 가도록 yarn을 거치지 않고 실행한다. 출력은 id·개수·필드 경로만.
import { fileURLToPath } from 'node:url';
import {
  assertBaseOutsideRepo,
  dumpFolderName,
  freeDumpName,
  loadDump,
  writeDump,
} from '../lib/dump-files.ts';
import { runBulkCli } from '../lib/migrate-cli.ts';
import { openStore } from './migrate-store.mjs';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));

let db;
await runBulkCli(
  process.argv.slice(2),
  async () => {
    const opened = await openStore();
    db = opened.db;
    return opened;
  },
  (base) => async () => {
    const root = assertBaseOutsideRepo(
      base || process.env.NVL_BACKUP_BASE || '~/Backups',
      REPO_ROOT
    );
    const { readDumpFromServer } = await import('../lib/dump-run.ts');
    const { data, summary } = await readDumpFromServer(db);
    const name = freeDumpName(root, dumpFolderName(new Date()));
    const dir = writeDump(root, name, data, summary);
    console.log(`덤프: ${dir}`);
    return { dir, dump: loadDump(dir) };
  }
);
