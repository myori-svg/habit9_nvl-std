// 소설 읽기·쓰기의 단일 관문 (SA-06 S1·S2). 화면 쪽 쓰기는 모두 여기를 거친다
// (컴포넌트 → lib/store.ts → novel-repo). 서버 백그라운드 작업(auto-run,
// generate-scene)은 lib/firestore.ts의 updatePart 계열을 쓴다.
//
// 쓰기 원칙: 화면이 가진 소설 전체로 문서를 덮어쓰지 않는다. 모든 수정은 트랜잭션 안에서
// 서버의 최신 문서를 다시 읽고 동결(migrating)과 저장 구조 버전을 확인한 뒤 쓴다.
// - v1(문서 1개 + 배열): 최신 배열에 바뀐 부분만 반영해 그 배열 필드만 쓴다.
// - v2(서브컬렉션): 같은 계산을 하고 바뀐 문서의 바뀐 필드만 쓴다(lib/novel-v2.ts).
// - 새 소설 생성만 문서 전체 쓰기. 구조 버전은 NEW_NOVEL_SCHEMA_VERSION.
// 모든 생성·수정 payload는 SDK 호출 자리에서 stampNovelWrite로 감싼다(updatedAt
// 시각 도장 — lib/novel-stamp.ts).
import {
  collection,
  doc,
  onSnapshot,
  orderBy,
  type Query,
  query,
  runTransaction,
  setDoc,
} from 'firebase/firestore';
import type {
  Character,
  DiscussionQuestion,
  Novel,
  NovelPart,
  SceneSlot,
} from '@/types';
import { uploadImageToBlob } from './blob-upload';
import { db } from './firebase';
import { createSerialByKey } from './inflight';
import {
  type NovelSource,
  type NovelSubscription,
  type NovelsState,
  subscribeAssembled,
} from './novel-assemble';
import {
  type CharacterChanges,
  NOVEL_META_KEYS,
  type NovelMetaPatch,
  persistedNewNovel,
  type QuestionPatch,
  reflectsWrite,
  type WriteReceipt,
} from './novel-mutations';
import { stampNovelWrite } from './novel-stamp';
import { v2Db } from './novel-store-v2';
import {
  type MutationPlan,
  type NovelDocUpdate,
  planAddParts,
  planChangeCharacters,
  planDeleteParts,
  planReplaceQuestions,
  planReplaceSetupResult,
  planSelectSceneVersion,
  planUpdateQuestion,
  runNovelMutation,
  withVersion,
} from './novel-tx';
import {
  createNovel,
  NEW_NOVEL_SCHEMA_VERSION,
  removeV1Novel,
  removeV2Novel,
  runV2Write,
  type Scope,
  writeMeta,
} from './novel-v2';

const NOVELS = 'novels';

// 장면 이미지 여러 장이 거의 동시에 끝나며 같은 문서를 고치므로, 충돌 재시도
// 횟수를 기본값(5)보다 넉넉하게 둔다. (lib/firestore.ts와 같은 값)
const TRANSACTION_MAX_ATTEMPTS = 10;

export interface NovelRepo {
  // v2 소설의 상세는 반환값의 setActive로 고른 것만 구독한다.
  subscribe(
    cb: (state: NovelsState) => void,
    onListError: (e: unknown) => void
  ): NovelSubscription;
  create(novel: Novel): Promise<void>;
  remove(novelId: string): Promise<void>;
  updateMeta(novelId: string, patch: NovelMetaPatch): Promise<WriteReceipt>;
  // 쓰기 메서드: 쓴 결과의 확인값(WriteReceipt)을 돌려준다. 바뀐 게 없어 쓰지 않았으면
  // null. 소설·대상이 서버 최신 문서에 없으면 NovelTargetMissingError, 동결 중이면
  // NovelFrozenError를 던진다(조용히 넘기지 않는다).
  changeCharacters(
    novelId: string,
    changes: CharacterChanges
  ): Promise<WriteReceipt | null>;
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
  ): Promise<WriteReceipt | null>;
  selectSceneVersion(
    novelId: string,
    partId: string,
    dqId: string,
    slot: SceneSlot,
    url: string
  ): Promise<WriteReceipt | null>;
  replaceQuestions(
    novelId: string,
    partId: string,
    questions: DiscussionQuestion[]
  ): Promise<WriteReceipt | null>;
  addParts(novelId: string, parts: NovelPart[]): Promise<WriteReceipt | null>;
  deleteParts(novelId: string, partIds: string[]): Promise<WriteReceipt | null>;
  replaceSetupResult(
    novelId: string,
    result: { parts: NovelPart[]; characters: Character[] }
  ): Promise<WriteReceipt | null>;
}

// 구독이 마지막으로 알려준 저장 구조 버전. 어느 쪽 쓰기를 먼저 시도할지 정하는 힌트일
// 뿐이고, 판정은 트랜잭션이 다시 한다.
let versions = new Map<string, 1 | 2>();
const hint = (novelId: string) => versions.get(novelId) ?? 1;

const metaWrites = createSerialByKey();

// v1: 문서를 트랜잭션으로 다시 읽고(= 서버 최신), 계획에 따라 배열 필드만 쓴다.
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

// 서버 값에 같은 계획을 적용해 달라질 것이 없으면 이 쓰기가 반영된 것이다.
function reflectsPlan(plan: (novel: Novel) => MutationPlan) {
  return (server: Novel) => {
    const result = plan(server);
    return result.kind !== 'write' || reflectsWrite(server, result.update);
  };
}

function mutate(
  novelId: string,
  scope: Scope,
  plan: (novel: Novel) => MutationPlan
): Promise<WriteReceipt | null> {
  return withVersion<WriteReceipt | null>(hint(novelId), {
    v1: () => mutateNovelDoc(novelId, plan),
    v2: async () =>
      (await runV2Write(v2Db, novelId, scope, plan))
        ? reflectsPlan(plan)
        : null,
  });
}

const listenTo =
  (target: Query): NovelSource['novels'] =>
  (next, error) =>
    onSnapshot(
      target,
      // 캐시 결과와 서버 결과가 같아도 서버에서 확인됐다는 알림을 받아야 한다.
      { includeMetadataChanges: true },
      (snap) =>
        next({
          docs: snap.docs.map((d) => ({ id: d.id, data: d.data() })),
          fromCache: snap.metadata.fromCache,
          changed: snap.docChanges().length > 0,
        }),
      error
    );

const source: NovelSource = {
  // 메타데이터 알림은 첫 서버 목록(캐시와 같거나 비어 있어도)을 알기 위해 받는다.
  novels: listenTo(query(collection(db, NOVELS), orderBy('createdAt', 'desc'))),
  characters: (novelId) =>
    listenTo(query(collection(db, NOVELS, novelId, 'characters'))),
  parts: (novelId) => listenTo(query(collection(db, NOVELS, novelId, 'parts'))),
  questions: (novelId, partId) =>
    listenTo(
      query(collection(db, NOVELS, novelId, 'parts', partId, 'questions'))
    ),
};

export const novelRepo: NovelRepo = {
  subscribe(cb, onListError) {
    return subscribeAssembled(
      source,
      (state) => {
        versions = state.versions;
        cb(state);
      },
      undefined,
      undefined,
      onListError
    );
  },

  // 새 소설 문서를 만든다 — 화면 값 전체를 쓰는 유일한 경로.
  async create(novel) {
    await createNovel(
      v2Db,
      persistedNewNovel(novel),
      NEW_NOVEL_SCHEMA_VERSION,
      (value) => setDoc(doc(db, NOVELS, value.id), stampNovelWrite(value))
    );
  },

  remove(novelId) {
    return withVersion(hint(novelId), {
      v1: () => removeV1Novel(v2Db, novelId),
      v2: () => removeV2Novel(v2Db, novelId),
    });
  },

  // 최상위 필드는 v1·v2가 같은 문서에 있다. 동결 확인 때문에 트랜잭션으로 쓴다.
  async updateMeta(novelId, patch) {
    const fields: Record<string, unknown> = {};
    for (const key of NOVEL_META_KEYS)
      if (key in patch) fields[key] = patch[key];
    // 트랜잭션끼리는 순서가 보장되지 않아, 같은 소설의 저장은 부른 순서대로 보낸다.
    if (Object.keys(fields).length > 0) {
      await metaWrites.run(novelId, () => writeMeta(v2Db, novelId, fields));
    }
    return (server) =>
      NOVEL_META_KEYS.every(
        (key) => !(key in fields) || server[key] === fields[key]
      );
  },

  changeCharacters(novelId, changes) {
    return mutate(
      novelId,
      // 추가는 이름 중복·순서를 보려고 전체가 필요하다.
      {
        characters: changes.additions?.length
          ? 'all'
          : Object.keys(changes.patches ?? {}),
      },
      (novel) => planChangeCharacters(novel, changes)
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
    await novelRepo.changeCharacters(novelId, {
      patches: { [charId]: { imageUrl: url } },
    });
    return url;
  },

  updateQuestion(novelId, partId, dqId, patch) {
    return mutate(
      novelId,
      { parts: [partId], question: { partId, id: dqId } },
      (novel) => planUpdateQuestion(novel, partId, dqId, patch)
    );
  },

  selectSceneVersion(novelId, partId, dqId, slot, url) {
    return mutate(
      novelId,
      { parts: [partId], question: { partId, id: dqId } },
      (novel) => planSelectSceneVersion(novel, partId, dqId, slot, url)
    );
  },

  replaceQuestions(novelId, partId, questions) {
    return mutate(
      novelId,
      { parts: [partId], questionsOf: [partId] },
      (novel) => planReplaceQuestions(novel, partId, questions)
    );
  },

  addParts(novelId, additions) {
    return mutate(novelId, { parts: 'all' }, (novel) =>
      planAddParts(novel, additions)
    );
  },

  deleteParts(novelId, partIds) {
    return mutate(novelId, { parts: 'all', questionsOf: partIds }, (novel) =>
      planDeleteParts(novel, partIds)
    );
  },

  // 챕터·캐릭터를 통째로 교체한다(설정 자동 생성 결과).
  replaceSetupResult(novelId, result) {
    return mutate(
      novelId,
      { characters: 'all', parts: 'all', questionsOf: 'all' },
      () => planReplaceSetupResult(result)
    );
  },
};
