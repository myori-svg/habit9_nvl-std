// novel-repo(v1)가 트랜잭션 안에서 하는 일을 SDK 없이 꺼낸 것 (SA-06 S1).
// "서버 최신 문서를 읽고 → 바뀐 부분만 계산하고 → 배열 필드만 쓴다"를
// NovelTx(읽기/쓰기 두 함수)에만 의존해서 구현한다. 실제 Firestore 트랜잭션은
// novel-repo가 NovelTx 어댑터로 감싸고, 테스트는 가짜 NovelTx를 넣는다.
import type {
  Character,
  DiscussionQuestion,
  Novel,
  NovelPart,
  SceneSlot,
} from '../types/index';
import {
  applyAddParts,
  applyCharacterChanges,
  applyDeleteParts,
  applySetPartDQs,
  applyUpdateDQ,
  buildSetupReplacement,
  type CharacterChanges,
  type QuestionPatch,
  stripUndefined,
} from './novel-mutations.ts';
import { sceneVersionsOf } from './scene-versions.ts';

// 저장하려던 대상(소설·캐릭터·챕터·질문)이 서버 최신 문서에 없다. 그 사이에 다른
// 쪽(서버 자동 생성, 다른 탭)이 바꾼 것이므로 조용히 넘기지 않고 호출한 쪽에 알린다.
export const TARGET_MISSING_MESSAGE =
  '대상이 서버에서 바뀌었어요. 새로고침 후 다시 시도해 주세요';

export class NovelTargetMissingError extends Error {
  what: string;
  constructor(what: string) {
    super(TARGET_MISSING_MESSAGE);
    this.what = what;
  }
}

// 이행·롤백 중 동결(migrating: true). 화면·서버의 모든 쓰기가 같은 트랜잭션 안에서
// 확인하고 거부한다.
export const FROZEN_MESSAGE =
  '저장 구조를 옮기는 중이라 지금은 저장할 수 없어요. 잠시 뒤에 다시 시도해 주세요';

export class NovelFrozenError extends Error {
  constructor() {
    super(FROZEN_MESSAGE);
  }
}

// 트랜잭션에서 다시 읽은 저장 구조 버전이 가정과 다르다. withVersion이 맞는 쪽으로
// 다시 보내므로, 거듭 바뀔 때만 사용자에게 보인다.
export class NovelVersionChangedError extends Error {
  version: 1 | 2;
  constructor(version: 1 | 2) {
    super(TARGET_MISSING_MESSAGE);
    this.version = version;
  }
}

export function versionOf(data: object): 1 | 2 {
  return (data as { schemaVersion?: unknown }).schemaVersion === 2 ? 2 : 1;
}

// 쓰기 트랜잭션이 방금 읽은 소설 문서를 검사한다. version을 주면 그 버전이어야 한다.
// deleting(v2 소설을 지우는 중)인 문서는 이미 없는 것으로 본다.
export function assertWritable(
  data: object | null | undefined,
  version?: 1 | 2
): asserts data is object {
  const flags = data as { migrating?: unknown; deleting?: unknown };
  if (!data || flags.deleting === true)
    throw new NovelTargetMissingError('novel');
  if (flags.migrating === true) throw new NovelFrozenError();
  if (version !== undefined && versionOf(data) !== version)
    throw new NovelVersionChangedError(versionOf(data));
}

// hint(마지막으로 안 버전) 쪽을 먼저 실행하고, 트랜잭션이 다른 버전을 발견하면 그쪽으로
// 다시 보낸다.
export async function withVersion<T>(
  hint: 1 | 2,
  run: { v1: () => Promise<T>; v2: () => Promise<T> }
): Promise<T> {
  let version = hint;
  for (let attempt = 1; ; attempt++) {
    try {
      return await (version === 2 ? run.v2() : run.v1());
    } catch (e) {
      if (!(e instanceof NovelVersionChangedError) || attempt >= 3) throw e;
      version = e.version;
    }
  }
}

export interface NovelDocUpdate {
  characters?: Character[];
  parts?: NovelPart[];
}

export type MutationPlan =
  | { kind: 'write'; update: NovelDocUpdate }
  | { kind: 'noop' }
  | { kind: 'missing'; what: string };

export interface NovelTx {
  read(): Promise<Novel | null>;
  write(update: Record<string, unknown>): void;
}

// 실제로 쓴 필드(배열 전체)를 돌려준다. 바뀐 게 없어 쓰지 않으면 null. 대상이
// 없으면 NovelTargetMissingError. 돌려준 값은 호출한 쪽이 "구독 스냅샷이 이 쓰기를
// 이미 담았는지"를 확인하는 데 쓴다.
export async function runNovelMutation(
  tx: NovelTx,
  plan: (novel: Novel) => MutationPlan
): Promise<NovelDocUpdate | null> {
  const novel = await tx.read();
  assertWritable(novel, 1);
  const result = plan(novel);
  if (result.kind === 'missing') throw new NovelTargetMissingError(result.what);
  if (result.kind === 'noop') return null;
  const written = stripUndefined(result.update);
  tx.write(written as Record<string, unknown>);
  return written;
}

// ── 연산별 계획 (서버 최신 문서 → 쓸 내용) ──────────────────────────

export function planChangeCharacters(
  novel: Novel,
  changes: CharacterChanges
): MutationPlan {
  const { characters, changed, missing } = applyCharacterChanges(
    novel.characters ?? [],
    changes
  );
  if (missing.length > 0)
    return { kind: 'missing', what: `character:${missing[0]}` };
  return changed ? { kind: 'write', update: { characters } } : { kind: 'noop' };
}

export function planUpdateQuestion(
  novel: Novel,
  partId: string,
  dqId: string,
  patch: QuestionPatch
): MutationPlan {
  const { parts, found } = applyUpdateDQ(
    novel.parts ?? [],
    partId,
    dqId,
    patch
  );
  return found
    ? { kind: 'write', update: { parts } }
    : { kind: 'missing', what: `question:${partId}/${dqId}` };
}

// 보관한 사진으로 되돌리는 패치. 이전 요청의 실패 표시도 지운다.
export const selectScenePatch = (
  slot: SceneSlot,
  url: string
): QuestionPatch => ({
  sceneImages: { [slot]: { url, error: undefined, requestId: undefined } },
});

// 최신 기록에 남아 있는 사진일 때만 되돌린다. 그 사이 한도를 넘어 빠진 사진은 파일도
// 지워졌다.
export function planSelectSceneVersion(
  novel: Novel,
  partId: string,
  dqId: string,
  slot: SceneSlot,
  url: string
): MutationPlan {
  const dq = novel.parts
    ?.find((p) => p.id === partId)
    ?.discussionQuestions.find((d) => d.id === dqId);
  return dq && sceneVersionsOf(dq, slot).some((v) => v.url === url)
    ? planUpdateQuestion(novel, partId, dqId, selectScenePatch(slot, url))
    : { kind: 'missing', what: `scene:${partId}/${dqId}/${slot}` };
}

export function planReplaceQuestions(
  novel: Novel,
  partId: string,
  questions: DiscussionQuestion[]
): MutationPlan {
  const { parts, found } = applySetPartDQs(
    novel.parts ?? [],
    partId,
    questions
  );
  return found
    ? { kind: 'write', update: { parts } }
    : { kind: 'missing', what: `part:${partId}` };
}

export function planAddParts(
  novel: Novel,
  additions: NovelPart[]
): MutationPlan {
  const { parts, changed } = applyAddParts(novel.parts ?? [], additions);
  return changed ? { kind: 'write', update: { parts } } : { kind: 'noop' };
}

// 이미 없는 챕터를 지우려는 것은 목적이 이미 이뤄진 것이므로 noop이다.
export function planDeleteParts(novel: Novel, partIds: string[]): MutationPlan {
  const { parts, changed } = applyDeleteParts(novel.parts ?? [], partIds);
  return changed ? { kind: 'write', update: { parts } } : { kind: 'noop' };
}

export function planReplaceSetupResult(result: {
  parts: NovelPart[];
  characters: Character[];
}): MutationPlan {
  return { kind: 'write', update: buildSetupReplacement(result) };
}
