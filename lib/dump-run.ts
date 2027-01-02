// 서버에서 컬렉션을 읽어 덤프 모양으로 만든다 (SA-06 S1.5 · S2). 읽기만 한다.
// 하위 컬렉션은 클라이언트 SDK로 목록을 알 수 없으므로 읽을 이름을 여기에 적는다.
// 문서가 지워진 챕터 아래에 남은 질문, 지워진 소설의 하위 문서는 담기지 않는다.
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
  type DumpDoc,
  type DumpSummary,
  toDumpDoc,
} from './dump-format.ts';

const NOVEL_SUBCOLLECTIONS = [
  'characters',
  'parts',
  'sceneVersions',
  'feedbackBatches',
];

async function readCollection(db: Firestore, path: string) {
  // orderBy를 걸지 않는다 — 정렬 필드가 없는 문서가 빠지기 때문이다.
  const ref = collection(db, path);
  const snap = await getDocsFromServer(ref);
  const count = (await getCountFromServer(ref)).data().count;
  if (snap.metadata.fromCache || snap.size !== count) {
    throw new Error(
      `${path}: 일부만 읽었어요 (읽음 ${snap.size}, 서버 ${count}). 다시 실행해 주세요`
    );
  }
  return snap.docs;
}

async function readNovelSubdocs(
  db: Firestore,
  novelId: string
): Promise<DumpDoc[]> {
  const read = async (path: string) =>
    (await readCollection(db, path)).map((d) =>
      toDumpDoc(path, d.id, d.data())
    );
  const withPath = (path: string, docs: DumpDoc[]) =>
    docs.map((d) => ({ ...d, __id: `${path}/${d.__id}` }));
  const out: DumpDoc[] = [];
  for (const name of NOVEL_SUBCOLLECTIONS) {
    const path = `novels/${novelId}/${name}`;
    const docs = await read(path);
    out.push(...withPath(path, docs));
    if (name !== 'parts') continue;
    for (const part of docs) {
      const sub = `${path}/${part.__id}/questions`;
      out.push(...withPath(sub, await read(sub)));
    }
  }
  return out;
}

export async function readDumpFromServer(
  db: Firestore
): Promise<{ data: DumpData; summary: DumpSummary }> {
  // 나이 판정 기준이므로 읽기 시작 시각을 남긴다.
  const exportedAt = new Date().toISOString();
  const data = {} as DumpData;
  const counts: Record<string, number> = {};
  for (const name of DUMP_COLLECTIONS) {
    const docs = await readCollection(db, name);
    data[name] = docs.map((d) => toDumpDoc(name, d.id, d.data()));
    counts[name] = docs.length;
  }
  data.subdocs = (
    await Promise.all(data.novels.map((n) => readNovelSubdocs(db, n.__id)))
  ).flat();
  counts.subdocs = data.subdocs.length;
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
