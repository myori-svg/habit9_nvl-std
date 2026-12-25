import type { SetStateAction } from 'react';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type {
  Character,
  DiscussionQuestion,
  GrammarJob,
  HistoryEntry,
  Novel,
} from '@/types';
import {
  deletePromptTemplate as fbDeletePromptTemplate,
  savePromptTemplate as fbSavePromptTemplate,
  stopAutoRun as fbStopAutoRun,
  stopGrammarRun as fbStopGrammarRun,
  subscribeGrammarJobs,
  subscribePromptTemplates,
} from './firestore';
import type { NovelStatus } from './novel-assemble';
import {
  applyAddPartsLocal,
  applyCharacterChangesLocal,
  applySetPartDQsLocal,
  applyUpdateDQLocal,
  type CharacterChanges,
  canResyncAfterWrite,
  carryStyleRefImages,
  createPendingQueue,
  type NovelMetaPatch,
  type PendingHandle,
  type WriteReceipt,
} from './novel-mutations';
import { novelRepo } from './novel-repo';
import { type PromptTemplateKey, validatePromptTemplate } from './prompts';
import { type ManualPins, NO_MANUAL_PINS, restoreSelection } from './selection';

// 서버(구독)가 마지막으로 알려준 소설. 저장이 실패했거나 아무것도 쓰지 않았을 때
// 화면 값을 이 값 기준으로 맞춘다.
const lastServerNovels = new Map<string, Novel>();

// 저장 중(트랜잭션 진행 중)인 낙관적 변경. Firestore 트랜잭션은 SDK의 로컬 지연
// 보정이 없어서, 저장 도중 도착한 구독 스냅샷(아직 변경이 없는 서버 값)이 화면의
// 변경을 잠깐 덮어쓴다. 그래서 저장이 끝나기 전까지만 스냅샷 위에 다시 얹는다
// (rebasePending). 끝나는 순간(성공·실패·쓴 게 없음) 항목을 지운다 — 끝난 변경을
// 이후 스냅샷에 다시 얹으면 그 사이 다른 사람이 바꾼 같은 필드를 낡은 값으로
// 덮어쓰기 때문이다.
const pending = createPendingQueue();

type SetState = (fn: (s: AppStore) => Partial<AppStore>) => void;

// 완성본이 아직 없거나 구독이 끊긴 소설(status)은 저장하지 않는다.
export const NOT_READY_MESSAGE =
  '소설을 아직 다 불러오지 못했어요. 잠시 뒤에 다시 시도하거나 새로고침해 주세요';

// 소설 하나의 화면 값을 "마지막 서버 값 + 저장 중인 변경"으로 맞춘다. 서버 값을
// 아직 모르면 fallback(없으면 그대로 둔다).
function resyncNovel(set: SetState, novelId: string, fallback?: Novel): void {
  const server = lastServerNovels.get(novelId);
  const base = server ? pending.rebase(server) : fallback;
  if (!base) return;
  set((s) => ({
    novels: s.novels.map((n) =>
      n.id === novelId ? { ...base, styleRefImages: n.styleRefImages } : n
    ),
  }));
}

// 화면은 낙관적으로 먼저 고치고(apply), 저장은 novel-repo가 서버 최신 문서 기준으로
// 한다(write). 트랜잭션 쓰기는 쓴 필드를 돌려주면(written) 끝난 뒤 구독 스냅샷이
// 그것을 이미 담고 있거나 아무것도 쓰지 않았을 때 화면을 서버 값에 맞춘다.
// 저장이 실패하면(예: 오프라인 — 트랜잭션은 큐에 쌓이지 않고 재시도 끝에 실패한다,
// 또는 저장 대상이 서버에서 바뀌어 없어짐) 콘솔에 남기고 화면을 서버 값으로
// 되돌린 뒤(서버 값을 모르면 변경 직전 값으로) 오류를 그대로 던진다. 호출한
// 컴포넌트가 try/catch로 자기 오류 표시에 보여준다.
// apply가 없으면 화면은 건드리지 않는다(호출한 쪽이 직접 반영).
async function persistWrite<T>(
  set: SetState,
  novelId: string,
  write: () => Promise<T>,
  {
    apply,
    revert = true,
    written,
  }: {
    apply?: (n: Novel) => Novel;
    revert?: boolean;
    written?: (result: T) => WriteReceipt | null;
  } = {}
): Promise<T> {
  if (useStore.getState().novelStatus[novelId])
    throw new Error(NOT_READY_MESSAGE);
  let entry: PendingHandle | null = null;
  let before: Novel | undefined;
  if (apply) {
    entry = pending.add(novelId, apply);
    set((s) => ({
      novels: s.novels.map((n) => {
        if (n.id !== novelId) return n;
        before = n;
        return apply(n);
      }),
    }));
  }
  const drop = () => {
    if (entry) pending.remove(entry);
  };
  let result: T;
  try {
    result = await write();
  } catch (e) {
    console.error('[store] 소설 저장 실패', novelId, e);
    drop();
    if (revert) resyncNovel(set, novelId, before);
    throw e;
  }
  drop();
  if (entry && written) {
    // 쓴 게 없거나 스냅샷이 이미 담았으면 서버 값이 곧 정답이다. 아직 스냅샷이
    // 안 왔으면 낙관적 값을 그대로 두고 그 스냅샷을 기다린다.
    if (canResyncAfterWrite(lastServerNovels.get(novelId), written(result)))
      resyncNovel(set, novelId);
  }
  return result;
}

interface AppStore {
  novels: Novel[];
  // 다 불러오지 못한 소설만 담는다(lib/novel-assemble.ts).
  novelStatus: Record<string, NovelStatus>;
  activeNovelId: string | null;
  setActiveNovel: (id: string) => void;
  addNovel: (novel: Novel) => Promise<void>;
  // 제목·요약·스타일 프롬프트 같은 최상위 스칼라 필드만 필드 단위로 저장한다.
  updateNovel: (id: string, data: NovelMetaPatch) => Promise<void>;
  addStyleRefImage: (novelId: string, base64: string, mime: string) => void;
  removeStyleRefImage: (novelId: string, imageId: string) => void;
  replaceStyleRefImage: (
    novelId: string,
    imageId: string,
    base64: string,
    mime: string
  ) => void;
  deleteNovel: (id: string) => Promise<void>;

  updateCharacter: (
    novelId: string,
    charId: string,
    data: Partial<Character>
  ) => Promise<void>;
  // 여러 캐릭터의 필드 수정과 새 캐릭터 추가를 한 번의 트랜잭션으로 저장한다.
  changeCharacters: (
    novelId: string,
    changes: CharacterChanges
  ) => Promise<void>;
  // 설정 자동 생성 결과로 챕터·캐릭터를 통째로 교체한다.
  replaceSetupResult: (
    novelId: string,
    result: { parts: Novel['parts']; characters: Character[] }
  ) => Promise<void>;
  saveCharImage: (
    novelId: string,
    charId: string,
    base64: string,
    mime: string
  ) => Promise<string>;

  updateDQ: (
    novelId: string,
    partId: string,
    dqId: string,
    data: Partial<DiscussionQuestion>
  ) => Promise<void>;
  setPartDQs: (
    novelId: string,
    partId: string,
    questions: { text: string; compositionPrompt?: string }[]
  ) => Promise<DiscussionQuestion[]>;
  addChapterParts: (
    novelId: string,
    chapters: { label: string; content: string }[],
    sourceFileName: string
  ) => Promise<void>;
  deleteParts: (novelId: string, partIds: string[]) => Promise<void>;
  stopAutoRun: (novelId: string, partId: string) => Promise<void>;

  history: HistoryEntry[];
  addHistory: (entry: Omit<HistoryEntry, 'id' | 'createdAt'>) => void;
  clearHistory: () => void;

  promptTemplates: Partial<Record<PromptTemplateKey, string>>;
  savePromptTemplate: (
    key: PromptTemplateKey,
    template: string
  ) => Promise<void>;
  resetPromptTemplate: (key: PromptTemplateKey) => Promise<void>;

  // Manual Mode의 저장 대상 선택. localStorage에는 남기지 않는다(partialize 제외).
  manualPins: ManualPins;
  setManualPin: <K extends keyof ManualPins>(
    key: K,
    next: SetStateAction<ManualPins[K]>
  ) => void;

  grammarJobs: GrammarJob[];
  stopGrammarRun: (jobId: string) => Promise<void>;

  unsubscribe: (() => void) | null;
  promptUnsubscribe: (() => void) | null;
  grammarUnsubscribe: (() => void) | null;
  startSync: () => void;
  stopSync: () => void;
}

export const useStore = create<AppStore>()(
  persist(
    (set, get) => ({
      novels: [],
      novelStatus: {},
      activeNovelId: null,

      setActiveNovel: (id) => set({ activeNovelId: id }),

      // 쓰기만 하고 로컬 state는 subscribe가 알아서 반영. 새 소설 문서를 만드는
      // 유일한 전체 쓰기다.
      addNovel: async (novel) => {
        const previousId = get().activeNovelId;
        set({ activeNovelId: novel.id });
        try {
          await novelRepo.create(novel);
        } catch (e) {
          // 만들어지지 않은 소설을 가리키지 않도록 선택을 되돌린다(그 사이 사용자가
          // 다른 소설을 골랐으면 그대로 둔다).
          console.error('[store] 소설 생성 실패', novel.id, e);
          set((s) => ({
            activeNovelId: restoreSelection(
              s.activeNovelId,
              novel.id,
              previousId
            ),
          }));
          throw e;
        }
      },

      // 이 아래 변경 함수들은 화면 state(get().novels)를 저장 기준으로 쓰지 않는다.
      // 화면은 낙관적으로 먼저 고치되(UI 반응성), 저장은 novel-repo가 서버의 최신
      // 문서를 다시 읽어 바뀐 부분만 반영한다. 그래서 연달아 호출해도 앞 변경이
      // 사라지지 않고, 서버가 방금 쓴 장면 이미지·autoRun도 덮어쓰지 않는다.
      updateNovel: async (id, data) => {
        await persistWrite(set, id, () => novelRepo.updateMeta(id, data), {
          apply: (n) => ({ ...n, ...data }),
          written: (r) => r,
        });
      },

      // styleRefImages는 Firestore에 저장되지 않는 in-memory 전용 필드라
      // 저장 경로(novel-repo)를 거치지 않고 로컬 state만 직접 갱신한다 (그러지 않으면 다음
      // onSnapshot에서 바로 사라짐)
      addStyleRefImage: (novelId, base64, mime) =>
        set((s) => ({
          novels: s.novels.map((n) =>
            n.id === novelId
              ? {
                  ...n,
                  styleRefImages: [
                    ...(n.styleRefImages ?? []),
                    { id: crypto.randomUUID(), base64, mime },
                  ],
                }
              : n
          ),
        })),

      removeStyleRefImage: (novelId, imageId) =>
        set((s) => ({
          novels: s.novels.map((n) =>
            n.id === novelId
              ? {
                  ...n,
                  styleRefImages: (n.styleRefImages ?? []).filter(
                    (img) => img.id !== imageId
                  ),
                }
              : n
          ),
        })),

      // 순서를 유지한 채 이미지만 바꾼다 (참고 이미지는 순서대로 전달되므로).
      replaceStyleRefImage: (novelId, imageId, base64, mime) =>
        set((s) => ({
          novels: s.novels.map((n) =>
            n.id === novelId
              ? {
                  ...n,
                  styleRefImages: (n.styleRefImages ?? []).map((img) =>
                    img.id === imageId ? { ...img, base64, mime } : img
                  ),
                }
              : n
          ),
        })),

      deleteNovel: async (id) => {
        const previousId = get().activeNovelId;
        const fallbackId = get().novels.find((n) => n.id !== id)?.id ?? null;
        set({ activeNovelId: fallbackId });
        try {
          await novelRepo.remove(id);
        } catch (e) {
          console.error('[store] 소설 삭제 실패', id, e);
          set((s) => ({
            activeNovelId: restoreSelection(
              s.activeNovelId,
              fallbackId,
              previousId
            ),
          }));
          throw e;
        }
      },

      updateCharacter: async (novelId, charId, data) => {
        await get().changeCharacters(novelId, { patches: { [charId]: data } });
      },

      changeCharacters: async (novelId, changes) => {
        await persistWrite(
          set,
          novelId,
          () => novelRepo.changeCharacters(novelId, changes),
          {
            written: (r) => r,
            apply: (n) => ({
              ...n,
              characters: applyCharacterChangesLocal(n.characters, changes),
            }),
          }
        );
      },

      replaceSetupResult: async (novelId, result) => {
        await persistWrite(
          set,
          novelId,
          () => novelRepo.replaceSetupResult(novelId, result),
          { apply: (n) => ({ ...n, ...result }), written: (r) => r }
        );
      },

      saveCharImage: async (novelId, charId, base64, mime) => {
        if (!get().novels.some((n) => n.id === novelId)) return '';
        // 저장소 업로드가 실패해도 이번 세션에서는 이 이미지를 참조 이미지로
        // 쓸 수 있도록 in-memory에 먼저 반영한다.
        const setLocal = (patch: Partial<Character>) =>
          set((s) => ({
            novels: s.novels.map((n) =>
              n.id !== novelId
                ? n
                : {
                    ...n,
                    characters: applyCharacterChangesLocal(n.characters, {
                      patches: { [charId]: patch },
                    }),
                  }
            ),
          }));
        setLocal({ imageBase64: base64, imageMime: mime });
        // 업로드 후 서버 최신 캐릭터에 imageUrl만 반영한다(다른 필드·캐릭터는 그대로).
        // 실패해도 위에서 먼저 반영한 in-memory 이미지는 되돌리지 않는다.
        const url = await persistWrite(
          set,
          novelId,
          () => novelRepo.saveCharacterImage(novelId, charId, base64, mime),
          { revert: false }
        );
        // imageBase64는 in-memory에만 저장 (Firebase엔 URL만)
        setLocal({ imageUrl: url, imageBase64: base64, imageMime: mime });
        return url;
      },

      updateDQ: async (novelId, partId, dqId, data) => {
        await persistWrite(
          set,
          novelId,
          () => novelRepo.updateQuestion(novelId, partId, dqId, data),
          {
            written: (r) => r,
            apply: (n) => ({
              ...n,
              parts: applyUpdateDQLocal(n.parts, partId, dqId, data),
            }),
          }
        );
      },

      setPartDQs: async (novelId, partId, questions) => {
        if (!get().novels.some((n) => n.id === novelId)) return [];
        const newDQs = questions.map((q) => ({
          id: crypto.randomUUID(),
          text: q.text,
          compositionPrompt: q.compositionPrompt ?? '',
        }));
        await persistWrite(
          set,
          novelId,
          () => novelRepo.replaceQuestions(novelId, partId, newDQs),
          {
            written: (r) => r,
            apply: (n) => ({
              ...n,
              parts: applySetPartDQsLocal(n.parts, partId, newDQs),
            }),
          }
        );
        return newDQs;
      },

      addChapterParts: async (novelId, chapters, sourceFileName) => {
        const sourceFileId = crypto.randomUUID();
        const newParts = chapters.map((c) => ({
          id: crypto.randomUUID(),
          label: c.label,
          content: c.content,
          sourceFileId,
          sourceFileName,
          discussionQuestions: [],
        }));
        await persistWrite(
          set,
          novelId,
          () => novelRepo.addParts(novelId, newParts),
          {
            written: (r) => r,
            apply: (n) => ({
              ...n,
              parts: applyAddPartsLocal(n.parts, newParts),
            }),
          }
        );
      },

      deleteParts: async (novelId, partIds) => {
        await persistWrite(
          set,
          novelId,
          () => novelRepo.deleteParts(novelId, partIds),
          {
            written: (r) => r,
            apply: (n) => ({
              ...n,
              parts: n.parts.filter((p) => !partIds.includes(p.id)),
            }),
          }
        );
      },

      // 실행 기록은 서버가 쓰는 값이라 로컬 state를 먼저 고치지 않고, 저장 후
      // 구독으로 들어오는 갱신을 그대로 따른다.
      stopAutoRun: async (novelId, partId) => {
        await fbStopAutoRun(novelId, partId);
      },

      history: [],
      addHistory: (entry) =>
        set((s) => ({
          history: [
            {
              ...entry,
              id: crypto.randomUUID(),
              createdAt: new Date().toISOString(),
            },
            ...s.history,
          ].slice(0, 200),
        })),
      clearHistory: () => set({ history: [] }),

      promptTemplates: {},
      // 필수 자리표시자가 없거나 정의되지 않은 자리표시자가 있는 템플릿은
      // 어떤 경로로 호출돼도 저장하지 않는다.
      savePromptTemplate: async (key, template) => {
        const { missing, unknown } = validatePromptTemplate(key, template);
        if (missing.length > 0 || unknown.length > 0) {
          throw new Error(
            `템플릿을 저장할 수 없어요 — 빠진 자리표시자: ${missing.join(', ') || '없음'}, 알 수 없는 자리표시자: ${unknown.join(', ') || '없음'}`
          );
        }
        await fbSavePromptTemplate(key, template);
      },
      resetPromptTemplate: async (key) => {
        await fbDeletePromptTemplate(key);
      },

      manualPins: NO_MANUAL_PINS,
      setManualPin: (key, next) =>
        set((s) => ({
          manualPins: {
            ...s.manualPins,
            [key]: typeof next === 'function' ? next(s.manualPins[key]) : next,
          },
        })),

      // 작업 기록은 서버가 쓰는 값이라 로컬 state를 먼저 고치지 않고, 저장 후
      // 구독으로 들어오는 갱신을 그대로 따른다.
      grammarJobs: [],
      stopGrammarRun: async (jobId) => {
        await fbStopGrammarRun(jobId);
      },

      unsubscribe: null,
      promptUnsubscribe: null,
      grammarUnsubscribe: null,

      startSync: () => {
        const {
          unsubscribe: existing,
          promptUnsubscribe: existingPrompt,
          grammarUnsubscribe: existingGrammar,
        } = get();
        if (existing) existing();
        if (existingPrompt) existingPrompt();
        if (existingGrammar) existingGrammar();
        const unsub = novelRepo.subscribe(({ novels, status }) => {
          const complete = (n: Novel) =>
            status[n.id] !== 'loading' && status[n.id] !== 'error';
          lastServerNovels.clear();
          for (const n of novels.filter(complete))
            lastServerNovels.set(n.id, n);
          // 아직 저장 중인(끝나지 않은) 낙관적 변경만 스냅샷 위에 다시 얹는다.
          set((s) => ({
            novelStatus: status,
            novels: carryStyleRefImages(
              novels.map((n) => (complete(n) ? pending.rebase(n) : n)),
              s.novels
            ),
          }));
        });
        const promptUnsub = subscribePromptTemplates((promptTemplates) =>
          set({ promptTemplates })
        );
        const grammarUnsub = subscribeGrammarJobs((grammarJobs) =>
          set({ grammarJobs })
        );
        set({
          unsubscribe: unsub,
          promptUnsubscribe: promptUnsub,
          grammarUnsubscribe: grammarUnsub,
        });
      },

      stopSync: () => {
        const { unsubscribe, promptUnsubscribe, grammarUnsubscribe } = get();
        if (unsubscribe) {
          unsubscribe();
          set({ unsubscribe: null, novelStatus: {} });
          // 구독이 끝나면 서버 값 기억과 저장 중 항목도 의미가 없다.
          lastServerNovels.clear();
          pending.clear();
        }
        if (promptUnsubscribe) {
          promptUnsubscribe();
          set({ promptUnsubscribe: null });
        }
        if (grammarUnsubscribe) {
          grammarUnsubscribe();
          set({ grammarUnsubscribe: null });
        }
      },
    }),
    {
      name: 'novel-studio-v2',
      // 1: v2 구조(SA-06 S2) 이전의 캐시에는 옮기기 전 소설이 남아 있을 수 있어
      // 소설만 버린다(선택·기록은 유지). 첫 스냅샷이 다시 채운다.
      version: 1,
      migrate: (persisted) => ({
        // history는 값을 읽지 않고 그대로 넘긴다(never[]는 타입만 맞춘다).
        ...(persisted as { activeNovelId: string | null; history: never[] }),
        novels: [],
      }),
      // SSR 렌더와 첫 클라이언트 렌더를 맞추기 위해 localStorage 복원은 마운트 후에 한다.
      // (FirebaseSyncProvider에서 rehydrate 호출)
      skipHydration: true,
      partialize: (state) => ({
        activeNovelId: state.activeNovelId,
        history: state.history.map((h) => ({ ...h, imageBase64: undefined })),
        novels: state.novels
          .filter(
            (n) =>
              state.novelStatus[n.id] !== 'loading' &&
              state.novelStatus[n.id] !== 'error'
          )
          .map((n) => ({
            ...n,
            styleRefImages: undefined,
            // 서버 시각(Timestamp)은 JSON으로 저장하면 일반 객체가 되고, 캐시에서 쓸
            // 일도 없어 남기지 않는다. 첫 스냅샷이 다시 채운다.
            updatedAt: undefined,
            characters: n.characters.map((c) => ({
              ...c,
              imageBase64: undefined,
              imageMime: undefined,
            })),
            parts: n.parts.map((p) => ({
              ...p,
              autoRun: undefined,
              discussionQuestions: p.discussionQuestions.map((dq) => ({
                ...dq,
                sceneImage: undefined,
                sceneMime: undefined,
                sceneImages: dq.sceneImages
                  ? Object.fromEntries(
                      Object.entries(dq.sceneImages).map(([slot, img]) => [
                        slot,
                        { url: img?.url },
                      ])
                    )
                  : undefined,
              })),
            })),
          })),
      }),
    }
  )
);

// 소설이 바뀌는 모든 경로(선택·생성·삭제)에서 이전 소설의 저장 대상을 비운다.
useStore.subscribe((state, prev) => {
  if (state.activeNovelId !== prev.activeNovelId) {
    useStore.setState({ manualPins: NO_MANUAL_PINS });
  }
});
