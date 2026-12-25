// 서버에서 컬렉션을 읽어 덤프 모양으로 만든다 (SA-06 S1.5, S2에서 다시 쓴다).
// 읽기만 한다. 하위 컬렉션은 클라이언트 SDK로 목록을 알 수 없으므로, S2에서 읽을
// 경로를 여기에 추가한다(novels.json 모양은 그대로 두고 파일을 더한다).
import {
  collection,
  type Firestore,
  getCountFromServer,
  getDocsFromServer,
} from 'firebase/firestore';
import {
  DUMP_COLLECTIONS,
  DUMP_FORMAT,
  type DumpData,
  type DumpSummary,
  toDumpDoc,
} from './dump-format.ts';

export async function readDumpFromServer(
  db: Firestore
): Promise<{ data: DumpData; summary: DumpSummary }> {
  // 나이 판정 기준이므로 읽기 시작 시각을 남긴다.
  const exportedAt = new Date().toISOString();
  const data = {} as DumpData;
  const counts: Record<string, number> = {};
  for (const name of DUMP_COLLECTIONS) {
    // orderBy를 걸지 않는다 — 정렬 필드가 없는 문서가 빠지기 때문이다.
    const ref = collection(db, name);
    const snap = await getDocsFromServer(ref);
    const count = (await getCountFromServer(ref)).data().count;
    if (snap.metadata.fromCache || snap.size !== count) {
      throw new Error(
        `${name}: 일부만 읽었어요 (읽음 ${snap.size}, 서버 ${count}). 다시 실행해 주세요`
      );
    }
    data[name] = snap.docs.map((d) => toDumpDoc(name, d.id, d.data()));
    counts[name] = snap.size;
  }
  return {
    data,
    summary: {
      format: DUMP_FORMAT,
      complete: true,
      exportedAt,
      project: db.app.options.projectId,
      summary: counts,
    },
  };
}
