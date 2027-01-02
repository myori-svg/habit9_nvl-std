// 버전 2 소설 하나를 1로 되돌린다 (SA-06 S2). 하위 컬렉션을 조립해 characters·parts와
// schemaVersion: 1을 한 번에 쓴다. 하위 문서는 남긴다. 기본은 dry-run.
// 사용: node scripts/rollback-novel.mjs <novelId>
//       node scripts/rollback-novel.mjs <novelId> --apply --dump <방금 뜬 덤프>
//       node scripts/rollback-novel.mjs --status
//       node scripts/rollback-novel.mjs --abort <novelId>
// --wait-seconds <초>(기본 360), --assert-no-generation-running, --accept-part-count.
// 출력은 id·개수·필드 경로만.
import { doc, runTransaction, terminate } from 'firebase/firestore';
import { runCli } from '../lib/migrate-cli.ts';
import { stampNovelWrite } from '../lib/novel-stamp.ts';

await runCli('rollback', process.argv.slice(2), async () => {
  const { db } = await import('../lib/firebase.ts');
  const { createMigrateReader } = await import('../lib/migrate-firestore.ts');
  // 롤백 쓰기(배열 복원 + schemaVersion 1)와 동결·해제가 이 하나를 거친다.
  const update = (path, decide) =>
    runTransaction(db, async (tx) => {
      const ref = doc(db, path);
      const snap = await tx.get(ref);
      const patch = decide(snap.exists() ? snap.data() : null);
      if (patch) tx.update(ref, stampNovelWrite(patch));
    });
  const writeSubdocs = async () => {
    throw new Error('롤백은 하위 문서를 쓰지 않아요');
  };
  return {
    store: { ...createMigrateReader(db), update, writeSubdocs },
    close: () => terminate(db),
  };
});
