// 버전 2 소설 문서의 옛 characters·parts를 지운다 (SA-06 S4). 기본은 dry-run.
// 사용: node scripts/strip-legacy.mjs <novelId> | --all
//       node scripts/strip-legacy.mjs <novelId>|--all --apply --dump <방금 뜬 덤프>
// --apply는 2027-01-09(한국 시간)부터 된다. 덤프 조건은 migrate-novel과 같다. 첫 실패에서
// 멈추며 다시 실행하면 이어진다. 신호가 node에 바로 가도록 yarn을 거치지 않고 실행한다.
// 출력은 id·개수·필드 경로만.
import { runStripCli } from '../lib/migrate-cli.ts';
import { openStore } from './migrate-store.mjs';

await runStripCli(process.argv.slice(2), openStore);
