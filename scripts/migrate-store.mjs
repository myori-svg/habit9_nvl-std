// migrate-novel · migrate-all이 함께 쓰는 MigrateStore의 쓰기 쪽 (SA-06 S2·S3). 모든
// 쓰기에 updatedAt 도장을 찍는다. 운영 DB 설정은 openStore를 부를 때 불러온다.
import { doc, runTransaction, terminate } from 'firebase/firestore';
import { stampNovelWrite } from '../lib/novel-stamp.ts';

export async function openStore() {
  const { db } = await import('../lib/firebase.ts');
  const { createMigrateReader } = await import('../lib/migrate-firestore.ts');
  const update = (path, decide) =>
    runTransaction(db, async (tx) => {
      const ref = doc(db, path);
      const snap = await tx.get(ref);
      const patch = decide(snap.exists() ? snap.data() : null);
      if (patch) tx.update(ref, stampNovelWrite(patch));
    });
  const writeSubdocs = (novelPath, check, ops) =>
    runTransaction(db, async (tx) => {
      const snap = await tx.get(doc(db, novelPath));
      check(snap.exists() ? snap.data() : null);
      for (const op of ops) {
        const ref = doc(db, op.path);
        if (op.data) tx.set(ref, stampNovelWrite(op.data));
        else tx.delete(ref);
      }
    });
  return {
    db,
    store: { ...createMigrateReader(db), update, writeSubdocs },
    close: () => terminate(db),
  };
}
