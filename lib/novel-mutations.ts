// 소설 문서 변경을 "최신 문서 → 새 값" 순수 함수로 만든 모음 (SA-06 S1).
// Firestore SDK를 import하지 않는다 — node --test가 그대로 불러 쓴다.
//
// 원칙
// - 입력(서버에서 방금 읽은 배열)은 고치지 않고 새 배열을 돌려준다.
// - 건드리지 않은 챕터·질문·슬롯은 같은 객체를 그대로 돌려준다 → 서버가 쓴
//   scene 이미지 requestId/url/error, autoRun은 화면 쓰기를 거쳐도 유지된다.
// - 화면이 새로 만든 값(새 캐릭터·새 챕터 등)만 허용 목록으로 걸러 쓴다
//   (imageBase64/imageMime/sceneImage/sceneMime 같은 메모리 전용 필드 제거).
// - Firestore는 undefined를 거부한다. 배열 안 객체는 키를 생략하고, 최상위
//   필드를 지울 때는 호출한 쪽이 deleteField() 센티널을 넘긴다.
import type {
  AutoRun,
  Character,
  DiscussionQuestion,
  Novel,
  NovelPart,
  SceneImage,
  SceneSlot,
  SceneVersion,
} from '../types/index';
import { characterNameKey } from './character-table.ts';
import { addSceneVersion } from './scene-versions.ts';

type Rec = Record<string, unknown>;

// 서버·화면이 저장하는 슬롯 필드. base64/mime은 메모리 전용이라 저장하지 않는다.
const PERSISTED_SLOT_KEYS = ['url', 'error', 'requestId'] as const;

// 메모리에만 두는 필드.
const CHARACTER_MEMORY_ONLY = ['imageBase64', 'imageMime'] as const;
const QUESTION_MEMORY_ONLY = ['sceneImage', 'sceneMime'] as const;

// ── 공용 ─────────────────────────────────────────────────────────

// undefined 값을 재귀적으로 제거한다(Firestore는 undefined를 받지 않는다).
export function stripUndefined<T>(value: T): T {
  if (Array.isArray(value)) {
    return value
      .filter((v) => v !== undefined)
      .map((v) => stripUndefined(v)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Rec)
        .filter(([, v]) => v !== undefined)
        .map(([k, v]) => [k, stripUndefined(v)])
    ) as T;
  }
  return value;
}

function omit(obj: object, keys: readonly string[]): Rec {
  return Object.fromEntries(
    Object.entries(obj).filter(([k]) => !keys.includes(k))
  );
}

// ── 메모리 전용 필드 제거 (화면이 새로 만든 값에만 쓴다) ──────────────

export function persistedSceneImages(
  sceneImages: DiscussionQuestion['sceneImages']
): DiscussionQuestion['sceneImages'] {
  if (!sceneImages || typeof sceneImages !== 'object') return undefined;
  const out: Partial<Record<SceneSlot, SceneImage>> = {};
  for (const [slot, img] of Object.entries(sceneImages)) {
    if (!img) continue;
    const kept: Rec = {};
    for (const key of PERSISTED_SLOT_KEYS) {
      if (img[key] !== undefined) kept[key] = img[key];
    }
    // url도 error도 없는 슬롯(base64만 있던 슬롯)은 저장하지 않는다.
    if (kept.url || kept.error) out[slot as SceneSlot] = kept as SceneImage;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function persistedCharacter(c: Character): Character {
  return stripUndefined(omit(c, CHARACTER_MEMORY_ONLY)) as unknown as Character;
}

export function persistedQuestion(dq: DiscussionQuestion): DiscussionQuestion {
  const base = omit(dq, [...QUESTION_MEMORY_ONLY, 'sceneImages']);
  const sceneImages = persistedSceneImages(dq.sceneImages);
  return stripUndefined({
    ...base,
    ...(sceneImages ? { sceneImages } : {}),
  }) as unknown as DiscussionQuestion;
}

export function persistedPart(p: NovelPart): NovelPart {
  return stripUndefined({
    ...p,
    discussionQuestions: (p.discussionQuestions ?? []).map(persistedQuestion),
  });
}

// 새 소설 문서(addNovel) — 화면이 가진 값 전부가 새 값이므로 통째로 거른다.
export function persistedNewNovel(novel: Novel): Novel {
  // updatedAt은 읽어 온 값을 다시 쓰지 않는다(쓸 때 stampNovelWrite가 새로 넣는다).
  const {
    styleRefImages: _styleRefImages,
    updatedAt: _updatedAt,
    ...rest
  } = novel;
  return stripUndefined({
    ...rest,
    // 새 소설은 항상 v1(문서 1개 + 배열)로 만든다. 값을 명시해 두어야 이후 규칙이
    // "schemaVersion 필드가 사라지는 쓰기"를 막을 수 있다.
    schemaVersion: 1,
    characters: rest.characters.map(persistedCharacter),
    parts: rest.parts.map(persistedPart),
  });
}

// 구독 스냅샷에는 없는 화면 전용 styleRefImages를 지금 화면 값에서 이어 붙인다.
export function carryStyleRefImages(
  incoming: readonly Novel[],
  current: readonly Novel[]
): Novel[] {
  const images = new Map(current.map((n) => [n.id, n.styleRefImages]));
  return incoming.map((n) => {
    const styleRefImages = images.get(n.id);
    return styleRefImages ? { ...n, styleRefImages } : n;
  });
}

// ── 소설 최상위 필드 ───────────────────────────────────────────────

// 화면이 필드 단위로 바꿀 수 있는 소설 최상위 필드. id·createdAt·배열은 제외.
export const NOVEL_META_KEYS = ['title', 'summary', 'stylePrompt'] as const;
export type NovelMetaPatch = Partial<
  Pick<Novel, (typeof NOVEL_META_KEYS)[number]>
>;

// ── 캐릭터 ───────────────────────────────────────────────────────

export type CharacterPatch = Partial<Character>;

export interface CharacterChanges {
  // 캐릭터 id → 바꿀 필드. 서버 문서에 없는 id가 있으면 "대상 없음"이다.
  patches?: Record<string, CharacterPatch>;
  // 새로 추가할 캐릭터. 같은 id가 이미 있거나 같은 이름의 캐릭터가 이미 있으면
  // 건너뛴다(트랜잭션 재시도·구독 지연으로 인한 중복 클릭 방지).
  additions?: Character[];
}

// 같은 이름인지. 화면의 중복 판정(characterNameKey: 대소문자·따옴표·이모지 무시)과
// 같은 기준이다. 키가 빈 이름(기호만 있는 이름)은 정확히 같을 때만 같다고 본다.
export function isSameName(a: string, b: string): boolean {
  if (a === b) return true;
  const ka = characterNameKey(a);
  return ka !== '' && ka === characterNameKey(b);
}

// 저장할 patch: id와 메모리 전용 필드는 쓰지 않는다. 값이 undefined인 키는 그
// 필드를 지우는 뜻이다(배열 안 객체라 키를 생략).
function persistedCharacterPatch(patch: CharacterPatch): {
  set: Rec;
  remove: string[];
} {
  const set: Rec = {};
  const remove: string[] = [];
  for (const [key, value] of Object.entries(patch)) {
    if (
      key === 'id' ||
      (CHARACTER_MEMORY_ONLY as readonly string[]).includes(key)
    )
      continue;
    if (value === undefined) remove.push(key);
    else set[key] = value;
  }
  return { set, remove };
}

// 최신 캐릭터 배열에 변경을 반영한다. 바뀐 게 없으면 changed=false (쓰지 않는다).
// missing: 서버 문서에 없어서 반영하지 못한 patch 대상 id.
export function applyCharacterChanges(
  characters: readonly Character[],
  changes: CharacterChanges
): { characters: Character[]; changed: boolean; missing: string[] } {
  const patches = changes.patches ?? {};
  let changed = false;
  const next = characters.map((c) => {
    const patch = patches[c.id];
    if (!patch) return c;
    const { set, remove } = persistedCharacterPatch(patch);
    if (Object.keys(set).length === 0 && remove.length === 0) return c;
    changed = true;
    return omit({ ...c, ...set }, remove) as unknown as Character;
  });
  const existing = new Set(characters.map((c) => c.id));
  const missing = Object.keys(patches).filter((id) => !existing.has(id));
  const names = characters.map((c) => c.name);
  for (const add of changes.additions ?? []) {
    if (existing.has(add.id) || names.some((n) => isSameName(n, add.name)))
      continue;
    existing.add(add.id);
    names.push(add.name);
    next.push(persistedCharacter(add));
    changed = true;
  }
  return { characters: next, changed, missing };
}

// ── 챕터·질문 ─────────────────────────────────────────────────────

export type QuestionPatch = Partial<DiscussionQuestion>;

// 슬롯 안에서도 필드 단위로 합친다: 패치에 있는 필드만 바꾸고(undefined는 그 필드
// 제거), 없는 필드·슬롯(서버가 방금 쓴 requestId/url/error)은 그대로 둔다.
// persist=true면 저장 필드(url/error/requestId)만 받고 base64/mime은 버린다.
function mergeSceneImages(
  existing: DiscussionQuestion['sceneImages'],
  incoming: DiscussionQuestion['sceneImages'],
  persist: boolean
): DiscussionQuestion['sceneImages'] {
  if (!incoming || typeof incoming !== 'object') return existing;
  const out: Rec = { ...(existing ?? {}) };
  for (const [slot, img] of Object.entries(incoming)) {
    if (!img) continue;
    const merged: Rec = { ...((out[slot] as Rec | undefined) ?? {}) };
    let touched = false;
    for (const [key, value] of Object.entries(img)) {
      if (persist && !(PERSISTED_SLOT_KEYS as readonly string[]).includes(key))
        continue;
      if (value === undefined) {
        if (key in merged) {
          delete merged[key];
          touched = true;
        }
      } else {
        merged[key] = value;
        touched = true;
      }
    }
    if (!touched) continue;
    if (Object.keys(merged).length === 0) delete out[slot];
    else out[slot] = merged;
  }
  if (Object.keys(out).length === 0) return undefined;
  return out as DiscussionQuestion['sceneImages'];
}

// 저장용(persist=true)과 화면 낙관적 반영용(false)이 같은 규칙을 쓴다. 다른 점은
// 메모리 전용 필드(sceneImage/sceneMime, 슬롯 base64/mime)를 남기느냐뿐이다.
function applyQuestionPatch(
  dq: DiscussionQuestion,
  patch: QuestionPatch,
  persist = true
): DiscussionQuestion {
  const next: Rec = { ...dq };
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'id') continue;
    if (persist && (QUESTION_MEMORY_ONLY as readonly string[]).includes(key))
      continue;
    if (key === 'sceneImages') {
      const merged = mergeSceneImages(
        dq.sceneImages,
        value as DiscussionQuestion['sceneImages'],
        persist
      );
      if (merged) next.sceneImages = merged;
      else delete next.sceneImages;
      continue;
    }
    if (value === undefined) delete next[key];
    else next[key] = value;
  }
  return next as unknown as DiscussionQuestion;
}

// 챕터 partId의 질문 dqId에 patch를 반영한다. 챕터나 질문이 없으면 found=false.
// 다른 챕터·질문 객체는 입력 그대로다.
export function applyUpdateDQ(
  parts: readonly NovelPart[],
  partId: string,
  dqId: string,
  patch: QuestionPatch
): { parts: NovelPart[]; found: boolean } {
  let found = false;
  const next = parts.map((p) => {
    if (p.id !== partId) return p;
    if (!p.discussionQuestions.some((dq) => dq.id === dqId)) return p;
    found = true;
    return {
      ...p,
      discussionQuestions: p.discussionQuestions.map((dq) =>
        dq.id === dqId ? applyQuestionPatch(dq, patch) : dq
      ),
    };
  });
  return { parts: next, found };
}

// 챕터의 질문 목록을 통째로 교체한다. 질문이 바뀌면 이전 실행 기록은 뜻이
// 없으므로 autoRun도 지운다(옛 동작 유지: autoRun: undefined).
export function applySetPartDQs(
  parts: readonly NovelPart[],
  partId: string,
  questions: readonly DiscussionQuestion[]
): { parts: NovelPart[]; found: boolean } {
  let found = false;
  const next = parts.map((p) => {
    if (p.id !== partId) return p;
    found = true;
    const { autoRun: _autoRun, ...rest } = p;
    return {
      ...rest,
      discussionQuestions: questions.map(persistedQuestion),
    };
  });
  return { parts: next, found };
}

// 새 챕터를 맨 뒤에 붙인다. 같은 id가 이미 있으면 건너뛴다(재시도 안전).
export function applyAddParts(
  parts: readonly NovelPart[],
  additions: readonly NovelPart[]
): { parts: NovelPart[]; changed: boolean } {
  const known = new Set(parts.map((p) => p.id));
  const next = [...parts];
  let changed = false;
  for (const add of additions) {
    if (known.has(add.id)) continue;
    known.add(add.id);
    next.push(persistedPart(add));
    changed = true;
  }
  return { parts: next, changed };
}

export function applyDeleteParts(
  parts: readonly NovelPart[],
  partIds: readonly string[]
): { parts: NovelPart[]; changed: boolean } {
  const next = parts.filter((p) => !partIds.includes(p.id));
  return { parts: next, changed: next.length !== parts.length };
}

// SetupPanel 결과로 챕터·캐릭터를 통째로 교체하는 쓰기 payload. 두 필드만 담는다
// (제목·요약 등 다른 필드는 건드리지 않는다).
export function buildSetupReplacement(result: {
  parts: NovelPart[];
  characters: Character[];
}): { parts: NovelPart[]; characters: Character[] } {
  return {
    parts: result.parts.map(persistedPart),
    characters: result.characters.map(persistedCharacter),
  };
}

// ── 서버 백그라운드 작업(lib/firestore.ts updatePart 계열)이 쓰는 순수 로직 ──────
// 동작은 그대로 두고 테스트할 수 있게 SDK 없이 꺼냈다.

// parts에서 partId 챕터를 찾아 mutate를 적용한다. 챕터가 없으면 found=false
// (아무것도 쓰지 않는다). mutate가 part를 안 돌려주면 parts는 undefined(쓰지 않음).
export function mutatePartInList<T>(
  parts: readonly NovelPart[],
  partId: string,
  mutate: (part: NovelPart) => { result: T; part?: NovelPart }
): { found: boolean; result?: T; parts?: NovelPart[] } {
  const index = parts.findIndex((p) => p.id === partId);
  if (index === -1) return { found: false };
  const { result, part } = mutate(parts[index]);
  return {
    found: true,
    result,
    parts: part ? parts.map((p, i) => (i === index ? part : p)) : undefined,
  };
}

type IsCurrentRun = (run: AutoRun | undefined, runId: string) => boolean;

// 장면 이미지 한 장의 결과를 질문 슬롯에 쓴다. 질문이 이미 사라졌으면 null(쓰지 않음).
// runId가 아직 현재 실행이면 autoRun.updatedAt도 갱신한다.
export function applySceneSlotWrite(
  part: NovelPart,
  dqId: string,
  slot: SceneSlot,
  value: SceneImage,
  opts: { runId?: string; isCurrentRun: IsCurrentRun; nowIso: string }
): NovelPart | null {
  if (!part.discussionQuestions.some((dq) => dq.id === dqId)) return null;
  // 그 사이 다른 요청이 사진을 채웠으면 늦게 온 실패로 지우지 않는다.
  const written = (dq: DiscussionQuestion): SceneImage => {
    const existing = dq.sceneImages?.[slot];
    return existing?.url && !value.url ? existing : value;
  };
  return {
    ...part,
    discussionQuestions: part.discussionQuestions.map((dq) =>
      dq.id === dqId
        ? { ...dq, sceneImages: { ...dq.sceneImages, [slot]: written(dq) } }
        : dq
    ),
    autoRun:
      opts.runId && opts.isCurrentRun(part.autoRun, opts.runId)
        ? ({ ...part.autoRun, updatedAt: opts.nowIso } as AutoRun)
        : part.autoRun,
  };
}

// 개별 재생성 결과를 쓴다. 성공하면 보관 기록에 더하고, 한도를 넘어 빠진 사진을
// dropped로 알린다. 실패하면 쓰던 사진은 그대로 두고 실패 이유만 붙인다. 질문이 이미
// 사라졌으면 null.
export function applySceneRegeneration(
  part: NovelPart,
  dqId: string,
  slot: SceneSlot,
  requestId: string,
  result: SceneVersion | { error: string }
): { part: NovelPart; dropped: SceneVersion[] } | null {
  const dq = part.discussionQuestions.find((d) => d.id === dqId);
  if (!dq) return null;
  let next: DiscussionQuestion;
  let dropped: SceneVersion[] = [];
  if ('error' in result) {
    const image = { ...dq.sceneImages?.[slot], error: result.error, requestId };
    next = { ...dq, sceneImages: { ...dq.sceneImages, [slot]: image } };
  } else {
    const added = addSceneVersion(dq, slot, result);
    dropped = added.dropped;
    next = {
      ...dq,
      sceneImages: {
        ...dq.sceneImages,
        [slot]: { url: result.url, requestId },
      },
      sceneVersions: { ...dq.sceneVersions, [slot]: added.versions },
    };
  }
  return {
    part: {
      ...part,
      discussionQuestions: part.discussionQuestions.map((d) =>
        d.id === dqId ? next : d
      ),
    },
    dropped,
  };
}

// 새로 만든 질문으로 챕터의 질문 목록을 교체하고 실행을 이미지 단계로 넘긴다.
// 이 실행이 이미 현재 실행이 아니면 null.
export function applyGeneratedQuestions(
  part: NovelPart,
  runId: string,
  questions: readonly { text: string; compositionPrompt: string }[],
  opts: { isCurrentRun: IsCurrentRun; newId: () => string; nowIso: string }
): { questions: DiscussionQuestion[]; part: NovelPart } | null {
  if (!opts.isCurrentRun(part.autoRun, runId)) return null;
  const discussionQuestions: DiscussionQuestion[] = questions.map((q) => ({
    id: opts.newId(),
    text: q.text,
    compositionPrompt: q.compositionPrompt,
  }));
  return {
    questions: discussionQuestions,
    part: {
      ...part,
      discussionQuestions,
      autoRun: {
        ...part.autoRun,
        stage: 'images',
        updatedAt: opts.nowIso,
      } as AutoRun,
    },
  };
}

// ── 화면(낙관적) 반영용 ────────────────────────────────────────────
// 저장 payload와 달리 메모리 전용 필드(imageBase64 등)도 그대로 둔다 — 이번
// 세션에서 참조 이미지로 쓰인다. 화면 state에만 쓰고 Firestore에는 쓰지 않는다.
// 모두 멱등이다(같은 변경을 두 번 적용해도 결과가 같다) — 구독 스냅샷 위에 다시
// 얹을 때(rebasePending) 이미 반영된 변경과 겹쳐도 안전해야 하기 때문이다.

export function applyCharacterChangesLocal(
  characters: readonly Character[],
  changes: CharacterChanges
): Character[] {
  const patches = changes.patches ?? {};
  const next = characters.map((c) =>
    patches[c.id] ? { ...c, ...patches[c.id] } : c
  );
  const ids = new Set(characters.map((c) => c.id));
  const names = characters.map((c) => c.name);
  for (const add of changes.additions ?? []) {
    if (ids.has(add.id) || names.some((n) => isSameName(n, add.name))) continue;
    ids.add(add.id);
    names.push(add.name);
    next.push(add);
  }
  return next;
}

export function applyUpdateDQLocal(
  parts: readonly NovelPart[],
  partId: string,
  dqId: string,
  patch: QuestionPatch
): NovelPart[] {
  return parts.map((p) =>
    p.id !== partId
      ? p
      : {
          ...p,
          discussionQuestions: p.discussionQuestions.map((dq) =>
            dq.id === dqId ? applyQuestionPatch(dq, patch, false) : dq
          ),
        }
  );
}

export function applySetPartDQsLocal(
  parts: readonly NovelPart[],
  partId: string,
  questions: readonly DiscussionQuestion[]
): NovelPart[] {
  return parts.map((p) => {
    if (p.id !== partId) return p;
    const { autoRun: _autoRun, ...rest } = p;
    return { ...rest, discussionQuestions: [...questions] };
  });
}

export function applyAddPartsLocal(
  parts: readonly NovelPart[],
  additions: readonly NovelPart[]
): NovelPart[] {
  const known = new Set(parts.map((p) => p.id));
  return [...parts, ...additions.filter((a) => !known.has(a.id))];
}

// ── 낙관적 변경 재적용 ─────────────────────────────────────────────
// 트랜잭션은 SDK의 로컬 지연 보정이 없어서, 저장이 끝나기 전에 도착한 구독
// 스냅샷(= 아직 변경이 없는 서버 값)이 화면의 낙관적 변경을 잠깐 덮어쓴다.
// 그래서 저장이 끝날 때까지 변경을 모아 두었다가 스냅샷 위에 다시 얹는다.

export interface PendingMutation {
  id: number;
  apply: (novel: Novel) => Novel;
}

export function rebasePending(
  server: Novel,
  pending: readonly PendingMutation[]
): Novel {
  return pending.reduce((novel, m) => m.apply(novel), server);
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length)
      return false;
    return a.every((v, i) => deepEqual(v, b[i]));
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a as Rec).filter((k) => (a as Rec)[k] !== undefined);
    const kb = Object.keys(b as Rec).filter((k) => (b as Rec)[k] !== undefined);
    if (ka.length !== kb.length) return false;
    return ka.every((k) => deepEqual((a as Rec)[k], (b as Rec)[k]));
  }
  return false;
}

// 구독 스냅샷(server)이 방금 트랜잭션이 쓴 필드(written)를 이미 담고 있는지.
// 담고 있으면 화면은 서버 값을 그대로 따르면 되고, 아니면 그 쓰기의 스냅샷이 아직
// 안 온 것이다.
export function reflectsWrite(
  server: Novel,
  written: { characters?: Character[]; parts?: NovelPart[] }
): boolean {
  return (Object.keys(written) as ('characters' | 'parts')[]).every((key) =>
    deepEqual(server[key], written[key])
  );
}

// 구독 스냅샷을 이미 반영한 서버 값으로 화면을 맞춰도 되는지. 쓴 게 없거나(null)
// 스냅샷이 쓴 필드를 이미 담았으면 true. 스냅샷을 아직 모르거나 아직 안 담았으면
// false(낙관적 값을 두고 그 스냅샷을 기다린다). 배열 전체를 돌려줄 수 없는 쓰기(v2는
// 바뀐 문서만 읽는다, 최상위 필드 수정)는 written 대신 판정 함수를 준다.
export type WriteReceipt =
  | { characters?: Character[]; parts?: NovelPart[] }
  | ((server: Novel) => boolean);

export function canResyncAfterWrite(
  server: Novel | undefined,
  written: WriteReceipt | null
): boolean {
  if (!written) return true;
  if (server === undefined) return false;
  return typeof written === 'function'
    ? written(server)
    : reflectsWrite(server, written);
}

// 저장 중인 낙관적 변경 목록. 항목은 저장이 끝나는 순간(성공·실패·쓴 게 없음) 지운다
// — 끝난 변경을 이후 스냅샷에 다시 얹으면 그 사이 다른 사람이 바꾼 같은 필드를 낡은
// 값으로 덮어쓰기 때문이다.
export interface PendingHandle extends PendingMutation {
  novelId: string;
}

export function createPendingQueue() {
  let items: PendingHandle[] = [];
  let nextId = 1;
  return {
    add(novelId: string, apply: (novel: Novel) => Novel): PendingHandle {
      const handle = { id: nextId++, novelId, apply };
      items.push(handle);
      return handle;
    },
    remove(handle: PendingHandle): void {
      items = items.filter((p) => p !== handle);
    },
    clear(): void {
      items = [];
    },
    size(): number {
      return items.length;
    },
    // 저장 중인 변경만 서버 값 위에 얹는다.
    rebase(server: Novel): Novel {
      return rebasePending(
        server,
        items.filter((p) => p.novelId === server.id)
      );
    },
  };
}
