// 소설 하나를 버전 1에서 2(하위 컬렉션)로 옮긴다 (SA-06 S2). 기본은 dry-run.
// 사용: node scripts/migrate-novel.mjs <novelId>
//       node scripts/migrate-novel.mjs <novelId> --apply --dump <방금 뜬 덤프>
//       node scripts/migrate-novel.mjs --status
//       node scripts/migrate-novel.mjs --abort <novelId>
// --wait-seconds <초>(기본 360), --assert-no-generation-running: 생성이 돌 수 없는
// 것이 확실할 때만. 실패하거나 Ctrl-C 하면 동결을 스스로 푼다. 신호가 node에 바로
// 가도록 yarn을 거치지 않고 실행한다. 출력은 id·개수·필드 경로만.
import { runCli } from '../lib/migrate-cli.ts';
import { openStore } from './migrate-store.mjs';

await runCli('migrate', process.argv.slice(2), openStore);
