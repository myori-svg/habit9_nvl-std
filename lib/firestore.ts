import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  setDoc,
  type Unsubscribe,
} from 'firebase/firestore';
import type {
  AutoRun,
  DiscussionQuestion,
  GrammarJob,
  GrammarResult,
  GrammarRun,
  Novel,
  NovelPart,
  SceneImage,
  SceneSlot,
  SceneVersion,
} from '@/types';
import { isAutoRunInProgress, isCurrentRun } from './auto-run';
import { db } from './firebase';
import { isCurrentGrammarRun, isGrammarRunInProgress } from './grammar-job';
import {
  applyGeneratedQuestions,
  applySceneRegeneration,
  applySceneSlotWrite,
  mutatePartInList,
  stripUndefined,
} from './novel-mutations';
import { stampNovelWrite } from './novel-stamp';
import { v2Db } from './novel-store-v2';
import { assertWritable, versionOf, withVersion } from './novel-tx';
import { readNovelV2, readPartV2, runV2Write, type Scope } from './novel-v2';
import type { PromptTemplateKey } from './prompts';

// ── Collections ──────────────────────────────────────────────────
const NOVELS = 'novels';
const PROMPT_TEMPLATES = 'promptTemplates';
const GRAMMAR_JOBS = 'grammarJobs';

// ── Novel CRUD ───────────────────────────────────────────────────

// 제목이 맞는 소설 하나만 조립한다. 다른 소설이 읽히지 않아도 영향을 받지 않는다.
export async function fetchNovelByTitle(
  matches: (title: string) => boolean
): Promise<Novel | null> {
  const snap = await getDocs(
    query(collection(db, NOVELS), orderBy('createdAt', 'desc'))
  );
  const found = snap.docs.find((d) => {
    const { title, deleting } = d.data();
    return !deleting && matches(title ?? '');
  });
  return found ? resolveNovel(found.id, found.data() as Novel) : null;
}

export async function fetchNovel(novelId: string): Promise<Novel | null> {
  const snap = await getDoc(doc(db, NOVELS, novelId));
  return snap.exists() ? resolveNovel(novelId, snap.data() as Novel) : null;
}

// v1은 문서가 곧 소설이다. v2는 하위 컬렉션을 서버에서 읽어 조립한다(문서에 남은 옛
// 배열은 쓰지 않는다). 전부 읽지 못하면 던진다. 지우는 중인 소설은 null.
async function resolveNovel(id: string, data: Novel): Promise<Novel | null> {
  if ((data as { deleting?: boolean }).deleting) return null;
  return versionOf(data) === 2 ? readNovelV2(v2Db, id) : data;
}

// 오래 걸리는 생성을 시작하기 전에 동결 여부를 미리 확인한다(저장할 때 다시 확인한다).
export async function assertNovelNotFrozen(novelId: string): Promise<void> {
  const snap = await getDoc(doc(db, NOVELS, novelId));
  if (snap.exists()) assertWritable(snap.data());
}

// ── Novel 쓰기 ────────────────────────────────────────────────────
// 화면이 쓰는 소설 쓰기(생성·수정·삭제)는 lib/novel-repo.ts로 옮겼다. 여기에는
// 서버 백그라운드 작업(자동 생성)용 챕터 단위 쓰기만 남는다.

// ── 챕터 단위 갱신 (서버 백그라운드 작업과 화면이 같은 문서를 함께 고친다) ──────

// 장면 이미지 여러 장이 거의 동시에 끝나며 같은 문서를 고치므로, 충돌 재시도
// 횟수를 기본값(5)보다 넉넉하게 둔다.
const TRANSACTION_MAX_ATTEMPTS = 10;

// 챕터 하나를 "최신 문서 읽기 → 고치기 → 쓰기"를 트랜잭션으로 묶어 갱신한다.
// v1: Firestore는 배열 원소를 경로(parts.0.…)로 부분 갱신할 수 없다 — 경로 중간이
// 배열이면 그 배열이 통째로 map으로 바뀐다. 그래서 parts 배열 전체를 다시 쓴다.
// v2: scope에 적은 문서만 읽고 바뀐 필드만 쓴다. mutate가 질문을 보거나 바꾸면 scope에
// 그 질문(들)이 있어야 한다.
// mutate가 part를 돌려주지 않으면 쓰지 않고 result만 돌려준다. 문서나 챕터가
// 없으면 undefined. 동결 중이면 NovelFrozenError. 쓰기에는 updatedAt 시각 도장을
// 찍는다(서버 라우트·자동 생성과 화면의 중지 버튼이 모두 이 경로를 거친다).
async function updatePart<T>(
  novelId: string,
  partId: string,
  mutate: (part: NovelPart) => { result: T; part?: NovelPart },
  scope: Omit<Scope, 'parts'> = {}
): Promise<T | undefined> {
  const ref = doc(db, NOVELS, novelId);
  const v1 = () =>
    runTransaction(
      db,
      async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists()) return undefined;
        assertWritable(snap.data(), 1);
        const novel = snap.data() as Novel;
        const outcome = mutatePartInList(novel.parts, partId, mutate);
        if (!outcome.found) return undefined;
        if (outcome.parts) {
          tx.update(
            ref,
            stampNovelWrite({ parts: stripUndefined(outcome.parts) })
          );
        }
        return outcome.result;
      },
      { maxAttempts: TRANSACTION_MAX_ATTEMPTS }
    );
  const v2 = async () => {
    let result: T | undefined;
    await runV2Write(v2Db, novelId, { ...scope, parts: [partId] }, (novel) => {
      const outcome = mutatePartInList(novel.parts, partId, mutate);
      result = outcome.result;
      return outcome.parts
        ? { kind: 'write', update: { parts: outcome.parts } }
        : { kind: 'noop' };
    });
    return result;
  };
  return withVersion(1, { v1, v2 });
}

export async function fetchPart(
  novelId: string,
  partId: string
): Promise<NovelPart | null> {
  const snap = await getDoc(doc(db, NOVELS, novelId));
  if (!snap.exists()) return null;
  if (versionOf(snap.data()) === 2) return readPartV2(v2Db, novelId, partId);
  return (
    (snap.data() as Novel).parts.find((part) => part.id === partId) ?? null
  );
}

// 자동 생성 실행(runId)이 만든 장면 이미지 한 장의 결과(주소 또는 실패 메시지)를 해당
// 질문의 슬롯에 기록한다. 그 실행이 아직 현재 실행일 때 진행 시각도 함께 갱신한다.
// 질문이 이미 사라졌으면(새 실행으로 교체됨) 아무것도 쓰지 않는다.
async function updateSceneImageSlot(
  novelId: string,
  partId: string,
  dqId: string,
  slot: SceneSlot,
  result: { url: string } | { error: string },
  runId: string
): Promise<void> {
  const value: SceneImage = result;
  await updatePart(
    novelId,
    partId,
    (part) => {
      const next = applySceneSlotWrite(part, dqId, slot, value, {
        runId,
        isCurrentRun,
        nowIso: new Date().toISOString(),
      });
      return next ? { result: undefined, part: next } : { result: undefined };
    },
    { question: { partId, id: dqId } }
  );
}

export async function saveSceneImage(
  novelId: string,
  partId: string,
  dqId: string,
  slot: SceneSlot,
  url: string,
  runId: string
): Promise<void> {
  await updateSceneImageSlot(novelId, partId, dqId, slot, { url }, runId);
}

export async function saveSceneImageError(
  novelId: string,
  partId: string,
  dqId: string,
  slot: SceneSlot,
  message: string,
  runId: string
): Promise<void> {
  await updateSceneImageSlot(
    novelId,
    partId,
    dqId,
    slot,
    { error: message },
    runId
  );
}

// 개별 재생성 요청의 결과를 기록한다. requestId를 함께 저장해서, 같은 실패가 반복돼도
// 슬롯 내용이 바뀌어 화면이 도착을 알 수 있게 한다. 이제 아무도 쓰지 않는 사진의 주소를
// 돌려준다(한도를 넘어 빠진 것, 질문이 사라져 저장하지 못한 새 사진).
export async function saveSceneRegeneration(
  novelId: string,
  partId: string,
  dqId: string,
  slot: SceneSlot,
  requestId: string,
  result: SceneVersion | { error: string }
): Promise<string[]> {
  const dropped = await updatePart(
    novelId,
    partId,
    (part) => {
      const next = applySceneRegeneration(part, dqId, slot, requestId, result);
      return next
        ? { result: next.dropped, part: next.part }
        : { result: null };
    },
    { question: { partId, id: dqId } }
  );
  if (dropped) return dropped.map((v) => v.url);
  return 'url' in result ? [result.url] : [];
}

// ── 자동 생성 실행 기록 ─────────────────────────────────────────────

// 챕터에 새 실행 기록을 남긴다. 이미 서버가 작업 중인 실행이 있으면 시작하지 않는다.
export async function beginAutoRun(
  novelId: string,
  partId: string,
  run: AutoRun
): Promise<'started' | 'already-running' | 'not-found'> {
  const outcome = await updatePart(novelId, partId, (part) =>
    isAutoRunInProgress(part.autoRun, Date.now())
      ? { result: 'already-running' as const }
      : { result: 'started' as const, part: { ...part, autoRun: run } }
  );
  return outcome ?? 'not-found';
}

// 새로 만든 질문·구도 프롬프트로 챕터의 질문 목록을 교체하고 실행을 이미지 단계로
// 넘긴다. 이 실행이 이미 중지됐거나 교체됐으면 저장하지 않고 null.
export async function saveGeneratedQuestions(
  novelId: string,
  partId: string,
  runId: string,
  questions: { text: string; compositionPrompt: string }[]
): Promise<DiscussionQuestion[] | null> {
  // 트랜잭션이 다시 돌아도 같은 id를 쓴다.
  const ids = questions.map(() => crypto.randomUUID());
  const saved = await updatePart(
    novelId,
    partId,
    (part) => {
      let index = 0;
      const next = applyGeneratedQuestions(part, runId, questions, {
        isCurrentRun,
        newId: () => ids[index++],
        nowIso: new Date().toISOString(),
      });
      return next
        ? { result: next.questions, part: next.part }
        : { result: null };
    },
    { questionsOf: [partId] }
  );
  return saved ?? null;
}

// 현재 실행일 때만 종료 상태(done/error)를 기록한다. 이미 중지됐거나 새 실행으로
// 교체됐다면 그 상태를 덮어쓰지 않는다.
async function endAutoRun(
  novelId: string,
  partId: string,
  runId: string,
  end: { status: 'done' } | { status: 'error'; error: string }
): Promise<void> {
  await updatePart(novelId, partId, (part) =>
    isCurrentRun(part.autoRun, runId)
      ? {
          result: undefined,
          part: {
            ...part,
            autoRun: {
              ...part.autoRun,
              ...end,
              updatedAt: new Date().toISOString(),
            },
          },
        }
      : { result: undefined }
  );
}

export async function finishAutoRun(
  novelId: string,
  partId: string,
  runId: string
): Promise<void> {
  await endAutoRun(novelId, partId, runId, { status: 'done' });
}

export async function failAutoRun(
  novelId: string,
  partId: string,
  runId: string,
  error: string
): Promise<void> {
  await endAutoRun(novelId, partId, runId, { status: 'error', error });
}

// 서버는 이미지 한 장을 시작하기 전마다 실행 상태를 확인하므로, 중지하면 아직
// 시작하지 않은 이미지는 만들지 않는다. 이미 만들고 있던 이미지는 끝나는 대로 저장된다.
export async function stopAutoRun(
  novelId: string,
  partId: string
): Promise<void> {
  await updatePart(novelId, partId, (part) =>
    part.autoRun?.status === 'running'
      ? {
          result: undefined,
          part: {
            ...part,
            autoRun: {
              ...part.autoRun,
              status: 'stopped',
              updatedAt: new Date().toISOString(),
            },
          },
        }
      : { result: undefined }
  );
}

// ── Prompt Templates ─────────────────────────────────────────────

// 화면의 실시간 구독(subscribePromptTemplates)과 달리, 서버 라우트에서 한 번만
// 읽을 때 쓴다.
export async function fetchPromptTemplates(): Promise<
  Partial<Record<PromptTemplateKey, string>>
> {
  const snap = await getDocs(collection(db, PROMPT_TEMPLATES));
  const templates: Partial<Record<PromptTemplateKey, string>> = {};
  for (const d of snap.docs) {
    templates[d.id as PromptTemplateKey] = (
      d.data() as { template: string }
    ).template;
  }
  return templates;
}

export function subscribePromptTemplates(
  cb: (templates: Partial<Record<PromptTemplateKey, string>>) => void
): Unsubscribe {
  return onSnapshot(collection(db, PROMPT_TEMPLATES), (snap) => {
    const templates: Partial<Record<PromptTemplateKey, string>> = {};
    for (const d of snap.docs) {
      templates[d.id as PromptTemplateKey] = (
        d.data() as { template: string }
      ).template;
    }
    cb(templates);
  });
}

export async function savePromptTemplate(
  key: PromptTemplateKey,
  template: string
): Promise<void> {
  await setDoc(doc(db, PROMPT_TEMPLATES, key), {
    template,
    updatedAt: new Date().toISOString(),
  });
}

// 저장된 커스텀 템플릿을 지우면 그 키는 코드의 기본 템플릿으로 돌아간다.
export async function deletePromptTemplate(
  key: PromptTemplateKey
): Promise<void> {
  await deleteDoc(doc(db, PROMPT_TEMPLATES, key));
}

// ── Grammar 퀴즈 작업 ────────────────────────────────────────────

const GRAMMAR_JOBS_SUBSCRIBE_LIMIT = 50;

export function subscribeGrammarJobs(
  cb: (jobs: GrammarJob[]) => void
): Unsubscribe {
  return onSnapshot(
    query(
      collection(db, GRAMMAR_JOBS),
      orderBy('createdAt', 'desc'),
      limit(GRAMMAR_JOBS_SUBSCRIBE_LIMIT)
    ),
    (snap) => cb(snap.docs.map((d) => d.data() as GrammarJob))
  );
}

export async function fetchGrammarJobs(): Promise<GrammarJob[]> {
  const snap = await getDocs(collection(db, GRAMMAR_JOBS));
  return snap.docs.map((d) => d.data() as GrammarJob);
}

export async function fetchGrammarJob(
  jobId: string
): Promise<GrammarJob | null> {
  const snap = await getDoc(doc(db, GRAMMAR_JOBS, jobId));
  return snap.exists() ? (snap.data() as GrammarJob) : null;
}

export async function createGrammarJob(job: GrammarJob): Promise<void> {
  await setDoc(doc(db, GRAMMAR_JOBS, job.id), stripUndefined(job));
}

export async function deleteGrammarJob(jobId: string): Promise<void> {
  await deleteDoc(doc(db, GRAMMAR_JOBS, jobId));
}

// 작업 문서를 "최신 문서 읽기 → 고치기 → 쓰기"를 트랜잭션으로 묶어 갱신한다.
// mutate가 job을 돌려주지 않으면 쓰지 않고 result만 돌려준다. 문서가 없으면 undefined.
async function updateGrammarJob<T>(
  jobId: string,
  mutate: (job: GrammarJob) => { result: T; job?: GrammarJob }
): Promise<T | undefined> {
  const ref = doc(db, GRAMMAR_JOBS, jobId);
  return runTransaction(
    db,
    async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists()) return undefined;
      const { result, job } = mutate(snap.data() as GrammarJob);
      if (job) tx.set(ref, stripUndefined(job) as GrammarJob);
      return result;
    },
    { maxAttempts: TRANSACTION_MAX_ATTEMPTS }
  );
}

// 다시 생성할 때 새 실행 기록을 남긴다. 이미 서버가 작업 중이면 시작하지 않는다.
// 이전 결과는 새 결과가 나올 때까지 그대로 둔다.
export async function beginGrammarRun(
  jobId: string,
  run: GrammarRun
): Promise<'started' | 'already-running' | 'not-found'> {
  const outcome = await updateGrammarJob(jobId, (job) =>
    isGrammarRunInProgress(job.run, Date.now())
      ? { result: 'already-running' as const }
      : { result: 'started' as const, job: { ...job, run } }
  );
  return outcome ?? 'not-found';
}

// 이 실행이 아직 현재 실행일 때만 결과를 저장한다. 중지됐거나 교체됐으면 버린다.
export async function finishGrammarRun(
  jobId: string,
  runId: string,
  result: GrammarResult
): Promise<void> {
  await updateGrammarJob(jobId, (job) =>
    isCurrentGrammarRun(job.run, runId)
      ? {
          result: undefined,
          job: {
            ...job,
            result,
            run: {
              ...job.run,
              status: 'done',
              error: undefined,
              updatedAt: new Date().toISOString(),
            },
          },
        }
      : { result: undefined }
  );
}

// 현재 실행일 때만 실패를 기록한다. 이전에 성공한 결과는 지우지 않는다.
export async function failGrammarRun(
  jobId: string,
  runId: string,
  error: string
): Promise<void> {
  await updateGrammarJob(jobId, (job) =>
    isCurrentGrammarRun(job.run, runId)
      ? {
          result: undefined,
          job: {
            ...job,
            run: {
              ...job.run,
              status: 'error',
              error,
              updatedAt: new Date().toISOString(),
            },
          },
        }
      : { result: undefined }
  );
}

// 서버는 이미 보낸 AI 요청을 취소하지 못하지만, 중지하면 그 결과는 저장하지 않는다.
export async function stopGrammarRun(jobId: string): Promise<void> {
  await updateGrammarJob(jobId, (job) =>
    job.run.status === 'running'
      ? {
          result: undefined,
          job: {
            ...job,
            run: {
              ...job.run,
              status: 'stopped',
              updatedAt: new Date().toISOString(),
            },
          },
        }
      : { result: undefined }
  );
}
