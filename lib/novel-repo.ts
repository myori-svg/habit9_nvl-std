// 소설 읽기·쓰기의 단일 관문 (SA-06 S1). 화면 쪽 쓰기는 모두 여기를 거친다
// (컴포넌트 → lib/store.ts → novel-repo). 서버 백그라운드 작업(auto-run,
// generate-scene)은 아직 lib/firestore.ts의 updatePart 계열을 쓴다 — S3에서 합친다.
//
// 쓰기 원칙: 화면이 가진 소설 전체로 문서를 덮어쓰지 않는다.
// - 배열 원소(캐릭터·챕터·질문) 수정: 트랜잭션 안에서 서버의 최신 문서를 다시
//   읽고, 그 위에 바뀐 부분만 반영해 해당 배열 필드 하나만 쓴다. 그래서 서버가
//   방금 쓴 장면 이미지(url/error/requestId)·autoRun은 화면 쓰기 뒤에도 남는다.
// - 최상위 스칼라(title/summary/stylePrompt): 필드 단위 updateDoc.
// - 새 소설 생성만 setDoc(문서 전체).
// 모든 생성·수정 payload는 SDK 호출 자리에서 stampNovelWrite로 감싼다(updatedAt
// 시각 도장 — lib/novel-stamp.ts).
// 실제 변경 계산은 lib/novel-mutations.ts의 순수 함수가 한다.
//
// v2(서브컬렉션) 구현은 나중에 같은 NovelRepo 인터페이스로 추가하고
// getNovelRepo(schemaVersion)에서 분기한다. 지금은 v1(문서 1개 + 배열)만 있다.
import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  setDoc,
  type Unsubscribe,
  updateDoc,
} from 'firebase/firestore';
import type { Character, DiscussionQuestion, Novel, NovelPart } from '@/types';
import { uploadImageToBlob } from './blob-upload';
import { db } from './firebase';
import {
  buildMetaUpdate,
  type CharacterChanges,
  type NovelMetaPatch,
  persistedNewNovel,
  type QuestionPatch,
} from './novel-mutations';
import { stampNovelWrite } from './novel-stamp';
import {
  type MutationPlan,
  type NovelDocUpdate,
  planAddParts,
  planChangeCharacters,
  planDeleteParts,
  planReplaceQuestions,
  planReplaceSetupResult,
  planUpdateQuestion,
  runNovelMutation,
} from './novel-tx';

const NOVELS = 'novels';

// 장면 이미지 여러 장이 거의 동시에 끝나며 같은 문서를 고치므로, 충돌 재시도
// 횟수를 기본값(5)보다 넉넉하게 둔다. (lib/firestore.ts와 같은 값)
const TRANSACTION_MAX_ATTEMPTS = 10;

export interface NovelRepo {
  subscribe(cb: (novels: Novel[]) => void): Unsubscribe;
  create(novel: Novel): Promise<void>;
  remove(novelId: string): Promise<void>;
  updateMeta(novelId: string, patch: NovelMetaPatch): Promise<void>;
  // 쓰기 메서드: 실제로 쓴 필드(배열 전체)를 돌려준다. 바뀐 게 없어 쓰지 않았으면 null. 소설·대상이
  // 서버 최신 문서에 없으면 NovelTargetMissingError를 던진다(조용히 넘기지 않는다).
  changeCharacters(
    novelId: string,
    changes: CharacterChanges
  ): Promise<NovelDocUpdate | null>;
  saveCharacterImage(
    novelId: string,
    charId: string,
    base64: string,
    mime: string
  ): Promise<string>;
  updateQuestion(
    novelId: string,
    partId: string,
    dqId: string,
    patch: QuestionPatch
  ): Promise<NovelDocUpdate | null>;
  replaceQuestions(
    novelId: string,
    partId: string,
    questions: DiscussionQuestion[]
  ): Promise<NovelDocUpdate | null>;
  addParts(novelId: string, parts: NovelPart[]): Promise<NovelDocUpdate | null>;
  deleteParts(
    novelId: string,
    partIds: string[]
  ): Promise<NovelDocUpdate | null>;
  replaceSetupResult(
    novelId: string,
    result: { parts: NovelPart[]; characters: Character[] }
  ): Promise<NovelDocUpdate | null>;
}

// ── v1: novels/{id} 문서 1개 + 배열 ─────────────────────────────────

// 문서를 트랜잭션으로 다시 읽고(= 서버 최신), 계획에 따라 배열 필드만 쓴다.
// 쓴 필드를 돌려주고(없으면 null), 대상이 서버에 없으면 NovelTargetMissingError
// (재시도 포함 트랜잭션 전체가 실패로 끝난다).
function mutateNovelDoc(
  novelId: string,
  plan: (novel: Novel) => MutationPlan
): Promise<NovelDocUpdate | null> {
  const ref = doc(db, NOVELS, novelId);
  return runTransaction(
    db,
    (tx) =>
      runNovelMutation(
        {
          read: async () => {
            const snap = await tx.get(ref);
            return snap.exists() ? (snap.data() as Novel) : null;
          },
          write: (update) => tx.update(ref, stampNovelWrite(update)),
        },
        plan
      ),
    { maxAttempts: TRANSACTION_MAX_ATTEMPTS }
  );
}

const v1: NovelRepo = {
  subscribe(cb) {
    return onSnapshot(
      query(collection(db, NOVELS), orderBy('createdAt', 'desc')),
      (snap) => cb(snap.docs.map((d) => d.data() as Novel))
    );
  },

  // 새 소설 문서를 만든다 — 문서 전체를 쓰는 유일한 경로.
  async create(novel) {
    await setDoc(
      doc(db, NOVELS, novel.id),
      stampNovelWrite(persistedNewNovel(novel))
    );
  },

  async remove(novelId) {
    await deleteDoc(doc(db, NOVELS, novelId));
  },

  async updateMeta(novelId, patch) {
    const fields = buildMetaUpdate(patch, deleteField());
    if (!fields) return;
    await updateDoc(doc(db, NOVELS, novelId), stampNovelWrite(fields));
  },

  changeCharacters(novelId, changes) {
    return mutateNovelDoc(novelId, (novel) =>
      planChangeCharacters(novel, changes)
    );
  },

  // 이미지를 올린 뒤, 서버 최신 캐릭터에 imageUrl만 반영한다. base64·mime은
  // in-memory 전용이라 Firestore에 쓰지 않는다.
  async saveCharacterImage(novelId, charId, base64, mime) {
    const url = await uploadImageToBlob(
      `novels/${novelId}/characters/${charId}`,
      base64,
      mime
    );
    await v1.changeCharacters(novelId, {
      patches: { [charId]: { imageUrl: url } },
    });
    return url;
  },

  updateQuestion(novelId, partId, dqId, patch) {
    return mutateNovelDoc(novelId, (novel) =>
      planUpdateQuestion(novel, partId, dqId, patch)
    );
  },

  replaceQuestions(novelId, partId, questions) {
    return mutateNovelDoc(novelId, (novel) =>
      planReplaceQuestions(novel, partId, questions)
    );
  },

  addParts(novelId, additions) {
    return mutateNovelDoc(novelId, (novel) => planAddParts(novel, additions));
  },

  deleteParts(novelId, partIds) {
    return mutateNovelDoc(novelId, (novel) => planDeleteParts(novel, partIds));
  },

  // 챕터·캐릭터를 통째로 교체한다(설정 자동 생성 결과). 이 두 필드만 쓴다.
  replaceSetupResult(novelId, result) {
    return mutateNovelDoc(novelId, () => planReplaceSetupResult(result));
  },
};

// 소설 문서의 schemaVersion에 맞는 구현. schemaVersion이 없는 옛 문서와 1은 똑같이
// v1이고, 2가 아닌 값은 모두 v1로 본다. 2(서브컬렉션)는 구현을 추가할 때 여기에
// 분기를 둔다 — 지금은 v1뿐이라 2를 요청하면 오류다.
export function getNovelRepo(schemaVersion?: number): NovelRepo {
  if (schemaVersion === 2) {
    throw new Error('schemaVersion 2 저장소는 아직 구현되지 않았어요');
  }
  return v1;
}

export const novelRepo: NovelRepo = getNovelRepo();
