// lib/novel-v2.ts의 V2Db를 Firestore Web SDK로 구현한다(화면·서버 라우트 공용).
// 모든 생성·수정은 stampNovelWrite를 거친다. 문서 전체 쓰기(create)는 v2 하위 문서를
// 새로 만들 때만 쓴다.
import {
  collection,
  deleteField,
  doc,
  getDocFromServer,
  getDocsFromServer,
  runTransaction,
} from 'firebase/firestore';
import { db } from './firebase';
import { stampNovelWrite } from './novel-stamp';
import type { DocPath, V2Db } from './novel-v2';

const NOVELS = 'novels';
// 장면 결과가 거의 동시에 끝나며 같은 챕터 문서를 고치므로 기본값(5)보다 넉넉하게 둔다.
const TRANSACTION_MAX_ATTEMPTS = 10;

function refOf(path: DocPath) {
  return doc(db, NOVELS, ...path);
}

export const v2Db: V2Db = {
  async get(path) {
    const snap = await getDocFromServer(refOf(path));
    return snap.exists() ? snap.data() : null;
  },

  async list(path) {
    const snap = await getDocsFromServer(collection(db, NOVELS, ...path));
    return snap.docs.map((d) => ({ id: d.id, data: d.data() }));
  },

  transaction(run) {
    return runTransaction(
      db,
      (tx) =>
        run({
          get: async (path) => {
            const snap = await tx.get(refOf(path));
            return snap.exists() ? snap.data() : null;
          },
          create: (path, data) => {
            tx.set(refOf(path), stampNovelWrite(data));
          },
          update: (path, data, remove) => {
            const fields = { ...data };
            for (const key of remove) fields[key] = deleteField();
            tx.update(refOf(path), stampNovelWrite(fields));
          },
          delete: (path) => {
            tx.delete(refOf(path));
          },
        }),
      { maxAttempts: TRANSACTION_MAX_ATTEMPTS }
    );
  },
};
