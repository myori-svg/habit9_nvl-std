// MigrateStore의 Firestore 읽기 쪽 (SA-06 S2). 쓰기(update, writeSubdocs)는 쓰기
// 가드가 파일 단위로 확인하는 scripts/migrate-store.mjs · rollback-novel.mjs에 둔다.
import {
  collection,
  deleteField,
  doc,
  type Firestore,
  getDocFromServer,
  getDocsFromServer,
  serverTimestamp,
} from 'firebase/firestore';
import type { MigrateStore } from './migrate-run.ts';

export function createMigrateReader(
  db: Firestore
): Omit<MigrateStore, 'update' | 'writeSubdocs'> {
  const list = async (path: string) => {
    const snap = await getDocsFromServer(collection(db, path));
    return snap.docs.map((d) => ({ id: d.id, data: d.data() }));
  };
  return {
    projectId: db.app.options.projectId,
    listNovels: () => list('novels'),
    list,
    get: async (path) => {
      const snap = await getDocFromServer(doc(db, path));
      return snap.exists() ? snap.data() : null;
    },
    now: () => serverTimestamp(),
    remove: () => deleteField(),
  };
}
