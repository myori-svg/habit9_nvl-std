// 옛 구조(소설 문서 1개) ↔ v2 구조(서브컬렉션) 변환. 순수 함수만 둔다.
// Firestore SDK는 런타임에 import하지 않는다(`import type`만). node --test와
// 스크립트가 그대로 불러 쓸 수 있게 `@/` 별칭 대신 상대 경로를 쓴다.
import type {
  AutoRun,
  Character,
  DiscussionQuestion,
  Novel,
  NovelPart,
  SceneSlot,
} from '../types/index';
import type {
  CharacterDocV2,
  NovelMetaV2,
  NovelV2Docs,
  PartDocV2,
  PersistedSceneImage,
  QuestionDocV2,
  V2Doc,
  V2QuestionDoc,
} from '../types/v2';

export const SCHEMA_VERSION = 2;
export const ORDER_STEP = 1000;
const MAX_ID_BYTES = 1500;
export const SCENE_SLOTS: readonly SceneSlot[] = ['main', 'optionA', 'optionB'];

// 변환 중 잃거나 의심스러운 것을 알리는 경고. 값은 담지 않고 위치(ID)와 필드명만 담는다.
export interface ConvertWarning {
  code: 'legacy-scene-image-url' | 'unknown-field' | 'invalid-value';
  path: string;
  field?: string;
}

export type ToV2Result = NovelV2Docs & { warnings: ConvertWarning[] };

type Rec = Record<string, unknown>;

// ── 순서 ─────────────────────────────────────────────────────────

// order가 작은 쪽이 앞, 같으면 id 순. 화면·서버·cleanup이 같은 함수를 쓴다.
export function compareByOrder(
  a: { id: string; order: number },
  b: { id: string; order: number }
): number {
  if (a.order !== b.order) return a.order - b.order;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

export function sortByOrder<T extends { id: string; order: number }>(
  items: readonly T[]
): T[] {
  return [...items].sort(compareByOrder);
}

// `{ id, data: { order } }` 모양의 문서 목록용.
export function sortDocsByOrder<
  T extends { id: string; data: { order: number } },
>(docs: readonly T[]): T[] {
  return [...docs].sort((a, b) =>
    compareByOrder(
      { id: a.id, order: a.data.order },
      {
        id: b.id,
        order: b.data.order,
      }
    )
  );
}

export function orderForIndex(index: number): number {
  return (index + 1) * ORDER_STEP;
}

// ── Blob 경로 ────────────────────────────────────────────────────

// `/api/scene-image?path=...&v=...` 주소에서 Blob 경로를 꺼낸다. 없으면 null.
export function parseScenePathFromUrl(url: string): string | null {
  if (typeof url !== 'string' || url === '') return null;
  try {
    const path = new URL(url, 'http://localhost').searchParams.get('path');
    return path ? path : null;
  } catch {
    return null;
  }
}

// ── 검증 도우미 ──────────────────────────────────────────────────

// Firestore 문서 ID로 쓸 수 없는 값(빈 문자열, '.', '..', '/', __x__)을 막는다.
export function assertValidId(kind: string, id: unknown): asserts id is string {
  if (
    typeof id !== 'string' ||
    id === '' ||
    id === '.' ||
    id === '..' ||
    id.includes('/') ||
    /^__.*__$/.test(id) ||
    new TextEncoder().encode(id).length > MAX_ID_BYTES // Firestore 한도
  ) {
    throw new Error(`invalid ${kind} id: ${JSON.stringify(id)}`);
  }
}

function claimId(seen: Set<string>, kind: string, id: unknown): string {
  assertValidId(kind, id);
  if (seen.has(id)) throw new Error(`duplicate ${kind} id: ${id}`);
  seen.add(id);
  return id;
}

function asArray<T>(value: unknown, path: string): T[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(`not an array: ${path}`);
  return value as T[];
}

function isRecord(value: unknown): value is Rec {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// 허용 목록 키만 옮긴다. undefined는 건너뛰고, "" · false · null은 그대로 둔다.
// 허용·무시 목록에 없는 키는 경고로 남긴다(값은 남기지 않는다).
function pick(
  src: Rec,
  allowed: readonly string[],
  ignored: readonly string[],
  path: string,
  warnings: ConvertWarning[]
): Rec {
  const out: Rec = {};
  for (const [key, value] of Object.entries(src)) {
    if (allowed.includes(key)) {
      if (value !== undefined) out[key] = value;
    } else if (!ignored.includes(key) && value !== undefined) {
      warnings.push({ code: 'unknown-field', path, field: key });
    }
  }
  return out;
}

const NOVEL_KEYS = ['id', 'title', 'summary', 'stylePrompt', 'createdAt'];
// 메모리 전용(styleRefImages)·백업 덤프의 __id·배열은 meta로 가지 않는다.
// schemaVersion: v1 문서의 정당한 메타 필드(1 또는 없음). v2 meta에는 항상 2를 새로
// 쓰므로 여기서는 옮기지 않는다(경고도 아님). 1이 아닌 값은 toV2에서 따로 경고한다.
// updatedAt: 쓰기 시각 도장(관리용 필드). 쓸 때마다 새로 찍으므로 옮기지 않는다.
const NOVEL_IGNORED = [
  '__id',
  'styleRefImages',
  'characters',
  'parts',
  'schemaVersion',
  'updatedAt',
  'structureRev',
];
const CHARACTER_KEYS = [
  'id',
  'name',
  'info',
  'textPrompt',
  'imageUrl',
  'imageGenerated',
  'createdAt',
];
const CHARACTER_IGNORED = ['imageBase64', 'imageMime'];
const PART_KEYS = [
  'id',
  'label',
  'content',
  'sourceFileId',
  'sourceFileName',
  'autoRun',
];
const PART_IGNORED = ['discussionQuestions'];
const AUTORUN_KEYS = [
  'id',
  'status',
  'stage',
  'startedAt',
  'updatedAt',
  'error',
];
const QUESTION_KEYS = [
  'id',
  'text',
  'compositionPrompt',
  'sceneImages',
  'sceneVersions',
  'sceneImageUrl',
];
const QUESTION_IGNORED = ['sceneImage', 'sceneMime'];
const SLOT_KEYS = ['url', 'error', 'requestId'];
const SLOT_IGNORED = ['base64', 'mime'];

// ── toV2 ─────────────────────────────────────────────────────────

function convertSceneImages(
  raw: unknown,
  path: string,
  warnings: ConvertWarning[]
): QuestionDocV2['sceneImages'] {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) {
    // null·문자열 등은 저장하지 않고 경고한다(값은 담지 않는다).
    warnings.push({ code: 'invalid-value', path, field: 'sceneImages' });
    return undefined;
  }
  const out: Partial<Record<SceneSlot, PersistedSceneImage>> = {};
  for (const key of Object.keys(raw)) {
    if (!SCENE_SLOTS.includes(key as SceneSlot)) {
      warnings.push({
        code: 'unknown-field',
        path,
        field: `sceneImages.${key}`,
      });
    }
  }
  for (const slot of SCENE_SLOTS) {
    const img = raw[slot];
    if (img === undefined) continue;
    if (!isRecord(img)) {
      warnings.push({
        code: 'invalid-value',
        path,
        field: `sceneImages.${slot}`,
      });
      continue;
    }
    const picked = pick(
      img,
      SLOT_KEYS,
      SLOT_IGNORED,
      `${path}/sceneImages.${slot}`,
      warnings
    );
    // 메모리 전용 필드만 있던 빈 슬롯은 저장하지 않는다.
    if (Object.keys(picked).length > 0) {
      out[slot] = picked as PersistedSceneImage;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function toV2(novel: Novel): ToV2Result {
  const warnings: ConvertWarning[] = [];
  const src = novel as unknown as Rec;
  assertValidId('novel', src.id);
  const novelId = src.id as string;
  const novelPath = `novels/${novelId}`;

  if (src.schemaVersion !== undefined && src.schemaVersion !== 1) {
    warnings.push({
      code: 'invalid-value',
      path: novelPath,
      field: 'schemaVersion',
    });
  }

  const characterSrc = asArray<Rec>(src.characters, `${novelPath}/characters`);
  const partSrc = asArray<Rec>(src.parts, `${novelPath}/parts`);

  const meta: V2Doc<NovelMetaV2> = {
    id: novelId,
    data: {
      ...(pick(src, NOVEL_KEYS, NOVEL_IGNORED, novelPath, warnings) as Omit<
        NovelMetaV2,
        'partCount' | 'schemaVersion'
      >),
      partCount: partSrc.length,
      schemaVersion: SCHEMA_VERSION,
    },
  };

  const charIds = new Set<string>();
  const characters = characterSrc.map((c, index) => {
    const id = claimId(charIds, 'character', c.id);
    const data = {
      ...pick(
        c,
        CHARACTER_KEYS,
        CHARACTER_IGNORED,
        `${novelPath}/characters/${id}`,
        warnings
      ),
      order: orderForIndex(index),
    } as unknown as CharacterDocV2;
    return { id, data } satisfies V2Doc<CharacterDocV2>;
  });

  const partIds = new Set<string>();
  const questionIds = new Set<string>();
  const parts: V2Doc<PartDocV2>[] = [];
  const questions: V2QuestionDoc[] = [];

  partSrc.forEach((p, partIndex) => {
    const partId = claimId(partIds, 'part', p.id);
    const partPath = `${novelPath}/parts/${partId}`;
    const partData = pick(p, PART_KEYS, PART_IGNORED, partPath, warnings);
    if (isRecord(partData.autoRun)) {
      partData.autoRun = pick(
        partData.autoRun,
        AUTORUN_KEYS,
        [],
        `${partPath}/autoRun`,
        warnings
      ) as unknown as AutoRun;
    }
    parts.push({
      id: partId,
      data: {
        ...partData,
        order: orderForIndex(partIndex),
      } as unknown as PartDocV2,
    });

    asArray<Rec>(p.discussionQuestions, `${partPath}/questions`).forEach(
      (q, qIndex) => {
        const qId = claimId(questionIds, 'question', q.id);
        const qPath = `${partPath}/questions/${qId}`;
        const data = pick(q, QUESTION_KEYS, QUESTION_IGNORED, qPath, warnings);
        const sceneImages = convertSceneImages(q.sceneImages, qPath, warnings);
        if (sceneImages) data.sceneImages = sceneImages;
        else delete data.sceneImages;
        if (data.sceneImageUrl !== undefined) {
          warnings.push({ code: 'legacy-scene-image-url', path: qPath });
        }
        questions.push({
          id: qId,
          partId,
          data: {
            ...data,
            order: orderForIndex(qIndex),
          } as unknown as QuestionDocV2,
        });
      }
    );
  });

  return { meta, characters, parts, questions, warnings };
}

// ── fromV2 ───────────────────────────────────────────────────────

function copyDefined(src: object, keys: readonly string[]): Rec {
  const out: Rec = {};
  for (const key of keys) {
    const value = (src as Rec)[key];
    if (value !== undefined) out[key] = value;
  }
  return out;
}

function checkOrder(kind: string, id: string, order: unknown) {
  if (typeof order !== 'number' || !Number.isFinite(order)) {
    throw new Error(`invalid order on ${kind} ${id}`);
  }
}

function checkDataId(kind: string, docId: string, data: { id?: string }) {
  if (data.id !== undefined && data.id !== docId) {
    throw new Error(`${kind} doc id ${docId} != data.id ${data.id}`);
  }
}

// v2 문서들을 옛 Novel 모양으로 조립한다. 문서가 들어온 순서는 상관없다.
// order·partCount·schemaVersion·migrating·meta의 updatedAt은 결과에
// 넣지 않는다.
export function fromV2(docs: NovelV2Docs): Novel {
  const { meta } = docs;
  assertValidId('novel', meta.id);
  checkDataId('novel', meta.id, meta.data);
  if (meta.data.partCount !== docs.parts.length) {
    throw new Error(
      `partCount ${meta.data.partCount} != parts ${docs.parts.length} (novel ${meta.id})`
    );
  }

  const charIds = new Set<string>();
  for (const c of docs.characters) {
    claimId(charIds, 'character', c.id);
    checkDataId('character', c.id, c.data);
    checkOrder('character', c.id, c.data.order);
  }
  const partIds = new Set<string>();
  for (const p of docs.parts) {
    claimId(partIds, 'part', p.id);
    checkDataId('part', p.id, p.data);
    checkOrder('part', p.id, p.data.order);
  }
  const questionIds = new Set<string>();
  const byPart = new Map<string, V2QuestionDoc[]>();
  for (const q of docs.questions) {
    claimId(questionIds, 'question', q.id);
    checkDataId('question', q.id, q.data);
    checkOrder('question', q.id, q.data.order);
    if (!partIds.has(q.partId)) {
      throw new Error(`question ${q.id} has unknown part ${q.partId}`);
    }
    const list = byPart.get(q.partId) ?? [];
    list.push(q);
    byPart.set(q.partId, list);
  }

  const characters = sortDocsByOrder(docs.characters).map(
    (c) =>
      ({
        ...copyDefined(c.data, CHARACTER_KEYS),
        id: c.id,
      }) as unknown as Character
  );

  const parts = sortDocsByOrder(docs.parts).map((p) => {
    const part: Rec = { ...copyDefined(p.data, PART_KEYS), id: p.id };
    if (isRecord(part.autoRun)) {
      part.autoRun = copyDefined(part.autoRun, AUTORUN_KEYS);
    }
    part.discussionQuestions = sortDocsByOrder(byPart.get(p.id) ?? []).map(
      (q) => {
        const dq: Rec = { ...copyDefined(q.data, QUESTION_KEYS), id: q.id };
        if (isRecord(dq.sceneImages)) {
          const images: Rec = {};
          for (const slot of SCENE_SLOTS) {
            const img = (dq.sceneImages as Rec)[slot];
            if (isRecord(img)) images[slot] = copyDefined(img, SLOT_KEYS);
          }
          dq.sceneImages = images;
        }
        return dq as unknown as DiscussionQuestion;
      }
    );
    return part as unknown as NovelPart;
  });

  return {
    ...copyDefined(meta.data, NOVEL_KEYS),
    id: meta.id,
    characters,
    parts,
  } as unknown as Novel;
}

// ── normalize / diff ─────────────────────────────────────────────

// 소설 최상위의 관리용 필드. 쓸 때마다 바뀌므로 "같다" 비교에서 뺀다(autoRun의
// updatedAt 같은 안쪽 필드는 데이터이므로 비교한다).
// structureRev는 롤백한 v1 문서에 남는 저장 구조 번호다.
const BOOKKEEPING = ['updatedAt', 'structureRev'];

const MEMORY_ONLY = {
  novel: ['__id', 'styleRefImages'],
  character: ['imageBase64', 'imageMime'],
  question: ['sceneImage', 'sceneMime'],
  slot: ['base64', 'mime'],
};

function omit(src: Rec, keys: readonly string[]): Rec {
  const out: Rec = {};
  for (const [key, value] of Object.entries(src)) {
    if (!keys.includes(key)) out[key] = value;
  }
  return out;
}

// 키 순서 무시·undefined 제거를 위해 키를 정렬한 순수 JSON 값으로 만든다.
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (isRecord(value)) {
    const out: Rec = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] !== undefined) out[key] = canonical(value[key]);
    }
    return out;
  }
  return value;
}

// "같다"의 정의. 키 순서·undefined/필드 없음·`__id`·메모리 전용 필드·빈 sceneImages·
// 소설 최상위 updatedAt은 무시하고,
// ""는 필드 없음과 구분한다. 허용 목록이 아니라 일반 순회라서, 변환이 잃은 필드는 차이로 드러난다.
export function normalizeNovel(novel: unknown): unknown {
  if (!isRecord(novel)) return novel;
  const out = omit(novel, [...MEMORY_ONLY.novel, ...BOOKKEEPING]);
  // v1 문서의 schemaVersion: 1은 없음과 같다. 다른 값(2 등)은 남겨서 차이로 드러낸다.
  if (out.schemaVersion === 1) delete out.schemaVersion;
  out.characters = asArray<Rec>(novel.characters, 'characters').map((c) =>
    omit(c, MEMORY_ONLY.character)
  );
  out.parts = asArray<Rec>(novel.parts, 'parts').map((p) => ({
    ...p,
    discussionQuestions: asArray<Rec>(p.discussionQuestions, 'questions').map(
      (q) => {
        const dq = omit(q, MEMORY_ONLY.question);
        if (isRecord(q.sceneImages)) {
          const images: Rec = {};
          for (const [slot, img] of Object.entries(q.sceneImages)) {
            if (img === undefined) continue;
            // 객체가 아닌 슬롯 값(null 등)은 그대로 둬서 변환이 잃으면 차이로 드러나게 한다.
            if (!isRecord(img)) {
              images[slot] = img;
              continue;
            }
            const slimmed = omit(img, MEMORY_ONLY.slot);
            const hasValue = Object.values(slimmed).some(
              (v) => v !== undefined
            );
            if (hasValue) images[slot] = slimmed;
          }
          if (Object.keys(images).length > 0) dq.sceneImages = images;
          else delete dq.sceneImages;
        }
        return dq;
      }
    ),
  }));
  return canonical(out);
}

// 두 값이 다른 경로 목록(값은 담지 않는다). 같으면 빈 배열.
export function diffPaths(a: unknown, b: unknown, limit = 50): string[] {
  const out: string[] = [];
  const walk = (x: unknown, y: unknown, path: string) => {
    if (out.length >= limit) return;
    if (Array.isArray(x) && Array.isArray(y)) {
      if (x.length !== y.length) out.push(`${path}.length`);
      const n = Math.min(x.length, y.length);
      for (let i = 0; i < n; i++) walk(x[i], y[i], `${path}[${i}]`);
    } else if (isRecord(x) && isRecord(y)) {
      for (const key of new Set([...Object.keys(x), ...Object.keys(y)])) {
        if (!(key in x) || !(key in y)) out.push(`${path}.${key}`);
        else walk(x[key], y[key], `${path}.${key}`);
      }
    } else if (!Object.is(x, y)) {
      out.push(path || '(root)');
    }
  };
  walk(a, b, '');
  return out.slice(0, limit);
}

// 재귀 검사용: 값이 undefined인 경로. Firestore가 거부하는 값이다.
export function findUndefinedPaths(value: unknown, limit = 50): string[] {
  const out: string[] = [];
  const walk = (v: unknown, path: string) => {
    if (out.length >= limit) return;
    if (v === undefined) out.push(path || '(root)');
    else if (Array.isArray(v))
      for (let i = 0; i < v.length; i++) walk(v[i], `${path}[${i}]`);
    else if (isRecord(v)) {
      for (const [k, x] of Object.entries(v)) walk(x, `${path}.${k}`);
    }
  };
  walk(value, '');
  return out;
}

// 재귀 검사용: 주어진 키 이름이 나타나는 경로(메모리 전용 필드 검사).
export function findKeyPaths(
  value: unknown,
  keys: readonly string[],
  limit = 50
): string[] {
  const out: string[] = [];
  const walk = (v: unknown, path: string) => {
    if (out.length >= limit) return;
    if (Array.isArray(v))
      for (let i = 0; i < v.length; i++) walk(v[i], `${path}[${i}]`);
    else if (isRecord(v)) {
      for (const [k, x] of Object.entries(v)) {
        if (keys.includes(k)) out.push(`${path}.${k}`);
        walk(x, `${path}.${k}`);
      }
    }
  };
  walk(value, '');
  return out;
}
