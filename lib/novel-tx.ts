// novel-repo(v1)가 트랜잭션 안에서 하는 일을 SDK 없이 꺼낸 것 (SA-06 S1).
// "서버 최신 문서를 읽고 → 바뀐 부분만 계산하고 → 배열 필드만 쓴다"를
// NovelTx(읽기/쓰기 두 함수)에만 의존해서 구현한다. 실제 Firestore 트랜잭션은
// novel-repo가 NovelTx 어댑터로 감싸고, 테스트는 가짜 NovelTx를 넣는다.
import type {
  Character,
  DiscussionQuestion,
  Novel,
  NovelPart,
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
  if (!novel) throw new NovelTargetMissingError('novel');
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
