// v1 문서 ↔ v2 문서들의 대조 (SA-06 S2). 순수 함수만 둔다. 이행·롤백 스크립트와
// verify-dump가 함께 쓴다. 결과에는 id와 필드 경로만 담는다(값은 담지 않는다).
import type { Novel } from '../types/index';
import type { NovelV2Docs } from '../types/v2';
import {
  diffPaths,
  findUndefinedPaths,
  fromV2,
  normalizeNovel,
  parseScenePathFromUrl,
  SCENE_SLOTS,
  sortByOrder,
  toV2,
} from './novel-convert.ts';

type Rec = Record<string, unknown>;

// path는 `novels/{id}/parts/{partId}`처럼 저장소 전체 경로.
export interface SubDoc {
  path: string;
  data: Rec;
}

// 이행 도구가 소설 문서에 붙였다 떼는 필드. 소설 내용이 아니다.
export const FREEZE_FIELDS = ['migrating', 'migratingAt', 'migratingRun'];

// 저장 구조 관리용 필드. partCount는 v2 meta에만 있고, structureRev는 앱의 v2
// 저장소와 이행·롤백이 올리며 롤백한 v1 문서에도 남는다.
export const V2_META_FIELDS = ['partCount', 'structureRev'];

// 버전 2 소설 문서에 남는 옛 배열. S4(lib/strip-legacy.ts)가 지운다.
export const LEGACY_FIELDS = ['characters', 'parts'] as const;

// 소설 문서에서 v1의 내용만 남긴다.
export function legacyView(doc: object): Rec {
  const out: Rec = { ...(doc as Rec) };
  for (const key of [
    ...FREEZE_FIELDS,
    ...V2_META_FIELDS,
    'updatedAt',
    '__id',
  ]) {
    delete out[key];
  }
  return out;
}

export function omitStamp(data: Rec): Rec {
  const { updatedAt: _updatedAt, ...rest } = data;
  return rest;
}

export function plannedSubdocs(novelId: string, docs: NovelV2Docs): SubDoc[] {
  const base = `novels/${novelId}`;
  return [
    ...docs.characters.map((c) => ({
      path: `${base}/characters/${c.id}`,
      data: c.data as unknown as Rec,
    })),
    ...docs.parts.map((p) => ({
      path: `${base}/parts/${p.id}`,
      data: p.data as unknown as Rec,
    })),
    ...docs.questions.map((q) => ({
      path: `${base}/parts/${q.partId}/questions/${q.id}`,
      data: q.data as unknown as Rec,
    })),
  ];
}

// 경로로 나눠 fromV2의 입력 모양으로. sceneVersions 같은 다른 컬렉션은 건너뛴다.
export function toV2Docs(
  novelId: string,
  meta: object,
  subdocs: readonly SubDoc[]
): NovelV2Docs {
  const docs = {
    meta: { id: novelId, data: meta },
    characters: [] as unknown[],
    parts: [] as unknown[],
    questions: [] as unknown[],
  };
  for (const { path, data } of subdocs) {
    const s = path.split('/');
    if (s[0] !== 'novels' || s[1] !== novelId) continue;
    if (s.length === 4 && s[2] === 'characters') {
      docs.characters.push({ id: s[3], data });
    } else if (s.length === 4 && s[2] === 'parts') {
      docs.parts.push({ id: s[3], data });
    } else if (s.length === 6 && s[2] === 'parts' && s[4] === 'questions') {
      docs.questions.push({ id: s[5], partId: s[3], data });
    }
  }
  return docs as unknown as NovelV2Docs;
}

// 질문 순서와 주소에서 꺼낸 Blob 경로.
function scenePaths(novel: Rec): string[] {
  const parts = (novel.parts ?? []) as Rec[];
  return parts.flatMap((p) =>
    ((p.discussionQuestions ?? []) as Rec[]).flatMap((q, i) =>
      SCENE_SLOTS.map((slot) => {
        const url = (q.sceneImages as Record<string, Rec> | undefined)?.[slot]
          ?.url as string | undefined;
        return url
          ? `${p.id}/${i}/${slot}:${parseScenePathFromUrl(url)}`
          : null;
      }).filter((x): x is string => x !== null)
    )
  );
}

// 두 v1 모양의 차이 경로(ids·개수·순서·장면 이미지 경로 포함).
export function novelDiff(a: object, b: object): string[] {
  const x = normalizeNovel(a) as Rec;
  const y = normalizeNovel(b) as Rec;
  const paths = diffPaths(x, y);
  if (diffPaths(scenePaths(x), scenePaths(y)).length) {
    paths.push('(scene blob paths)');
  }
  return paths;
}

// v1 문서를 v2로 바꿨다가 되돌려도 같은지. 다르거나 바꿀 수 없으면 던진다.
export function convertChecked(novelId: string, doc: object) {
  const source = legacyView(doc);
  if (source.id !== novelId) {
    throw new Error(`문서의 id 필드가 문서 id와 달라요: ${novelId}`);
  }
  const docs = toV2(source as unknown as Novel);
  const paths = novelDiff(source, fromV2(docs));
  if (paths.length) {
    throw new Error(`변환하면 달라지는 곳이 있어요: ${paths.join(', ')}`);
  }
  const subdocs = plannedSubdocs(novelId, docs);
  const undef = subdocs.flatMap((d) =>
    findUndefinedPaths(d.data).map((p) => `${d.path}${p}`)
  );
  if (undef.length) throw new Error(`undefined 값: ${undef.join(', ')}`);
  return { docs, subdocs };
}

// v2 문서들을 v1 모양으로 조립한다. lossPaths는 조립에서 빠지는 것(허용 목록 밖의
// 필드 등)의 경로.
export function assembleV2(
  novelId: string,
  meta: object,
  subdocs: readonly SubDoc[]
): { novel: Novel; lossPaths: string[] } {
  const docs = toV2Docs(novelId, meta, subdocs);
  const novel = fromV2(docs);
  const plain = (d: { id: string; data: object }) => {
    const { order: _order, updatedAt: _stamp, ...rest } = d.data as Rec;
    return { ...rest, id: d.id } as Rec;
  };
  const ordered = <T extends { id: string; data: { order: number } }>(
    list: readonly T[]
  ) =>
    sortByOrder(list.map((d) => ({ id: d.id, order: d.data.order, d }))).map(
      (x) => x.d
    );
  const raw = {
    ...(Object.fromEntries(
      ['id', 'title', 'summary', 'stylePrompt', 'createdAt']
        .filter((k) => (meta as Rec)[k] !== undefined)
        .map((k) => [k, (meta as Rec)[k]])
    ) as Rec),
    id: novelId,
    characters: ordered(docs.characters).map(plain),
    parts: ordered(docs.parts).map((p) => ({
      ...plain(p),
      discussionQuestions: ordered(
        docs.questions.filter((q) => q.partId === p.id)
      ).map(plain),
    })),
  };
  return { novel, lossPaths: novelDiff(raw, novel) };
}
