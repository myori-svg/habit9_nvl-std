// 화면의 소설 구독 (SA-06 S2). v1은 문서 그대로, v2는 하위 컬렉션 리스너를 붙여 fromV2로
// 조립한다. SDK를 import하지 않고 NovelSource에만 의존한다.
//
// 원칙: 일부만 도착한 v2 소설을 비어 있거나 완성된 것으로 내보내지 않는다. 다 도착할
// 때까지 마지막 완성본을 유지하고, 완성본이 한 번도 없으면 status에 'loading'으로
// 표시한다(배열이 빈 자리표시 소설).
// 다 받았는데도 조립이 계속 실패하면(partCount 불일치, 잘못된 하위 문서) 잠시 뒤
// 'stale'(완성본이 없으면 'error')로 바꾸고, 다시 맞으면 스스로 푼다.
//
// 구독 분리(S3): 소설 목록(meta)은 늘 구독하고, v2의 하위 문서는 setActive로 고른 소설만
// 구독한다. 선택을 바꾸면 이전 소설의 리스너를 모두 떼고 읽어 둔 상세도 버린다(낡은
// 값을 남기지 않는다). 상세가 없는 소설은 자리표시 소설 + status + partCounts로 내보낸다.
// v1은 문서가 곧 소설이라 늘 완성본이다.
import type { Novel } from '../types/index';
import type { CharacterDocV2, PartDocV2, QuestionDocV2 } from '../types/v2';
import { versionOf } from './novel-tx.ts';
import { asDocs, assembleNovel, type ListedDoc } from './novel-v2.ts';

export interface ListSnapshot {
  docs: ListedDoc[];
  fromCache: boolean;
  changed?: boolean; // false: 문서는 그대로이고 메타데이터만 바뀌었다
}

type Listen = (
  next: (snapshot: ListSnapshot) => void,
  error: (e: unknown) => void
) => () => void;

export interface NovelSource {
  novels: Listen;
  characters(novelId: string): Listen;
  parts(novelId: string): Listen;
  questions(novelId: string, partId: string): Listen;
}

// unloaded: 선택하지 않아 상세를 읽은 적 없음 / released: 다 불러왔다가 선택을 바꿔
// 버림 / reloading: 다 불러온 적이 있는 것을 다시 읽는 중 / loading: 처음 읽는 중 /
// error: 완성본 없이 구독 실패 / stale: 완성본은 있으나 구독이 실패해 갱신되지 않음.
// status가 없으면 완성본이 있고 최신이다.
export type NovelStatus =
  | 'unloaded'
  | 'released'
  | 'reloading'
  | 'loading'
  | 'error'
  | 'stale';

// 화면의 characters·parts를 믿을 수 있는지. 아니면 빈 배열은 "없음"이 아니다.
export const hasDetail = (status: NovelStatus | undefined): boolean =>
  status === undefined || status === 'stale';

// 새 저장을 받을 수 있는지. released·reloading은 다 불러온 상태에서 시작한 작업(여러 번
// 나눠 저장하는 것)이 선택을 바꿨다 돌아와도 끝나게 한다. 저장은 늘 서버 최신 문서
// 기준이다.
export const canSave = (status: NovelStatus | undefined): boolean =>
  status === undefined || status === 'released' || status === 'reloading';

export const BROKEN_AFTER_MS = 5000;

export interface Timers {
  set(run: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const realTimers: Timers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface NovelsState {
  novels: Novel[];
  status: Record<string, NovelStatus>;
  // 상세가 없는 소설의 챕터 수(meta.partCount). 그 밖에는 parts.length를 쓴다.
  partCounts: Record<string, number>;
  versions: Map<string, 1 | 2>;
}

interface Child {
  stop: () => void;
  docs: ListedDoc[] | null; // null: 서버 결과를 아직 못 받음
}

interface Detail {
  characters: Child;
  parts: Child;
  questions: Map<string, Child>;
  failed: boolean;
}

interface Entry {
  meta: Record<string, unknown>;
  last: Novel | null;
  detail: Detail | null;
  dirty: boolean; // 하위 결과나 meta가 바뀌어 다시 조립해야 한다
  timer?: unknown; // 조립 실패가 이어지는지 기다리는 중
  broken?: boolean; // 조립 실패가 이어졌다
  released?: boolean; // 완성본이 있었는데 버렸고 아직 다시 완성하지 못했다
}

export interface NovelSubscription {
  setActive(novelId: string | null): void;
  stop(): void;
}

export function subscribeAssembled(
  source: NovelSource,
  cb: (state: NovelsState) => void,
  // SDK는 한 번의 변경을 리스너마다 별도 태스크로 알린다. 모아서 한 번에 내보낸다.
  schedule: (emit: () => void) => void = (emit) => setTimeout(emit, 0),
  timers: Timers = realTimers,
  // 소설 목록을 읽지 못했다. 화면 값은 그대로 두고 따로 알린다.
  onListError: (e: unknown) => void = () => {}
): NovelSubscription {
  const entries = new Map<string, Entry>();
  let order: string[] = [];
  let activeId: string | null = null;
  let listed = false; // 서버의 소설 목록을 한 번이라도 받았다
  let closed = false;
  let scheduled = false;

  // waiting: 아직 다 못 받음 / failed: 다 받았는데 맞지 않음
  const rebuild = (
    id: string,
    entry: Entry
  ): 'built' | 'waiting' | 'failed' => {
    const d = entry.detail;
    if (!d?.characters.docs || !d.parts.docs) return 'waiting';
    const parts = d.parts.docs;
    const questions = [];
    for (const part of parts) {
      const docs = d.questions.get(part.id)?.docs;
      if (!docs) return 'waiting';
      for (const q of docs)
        questions.push({
          id: q.id,
          partId: part.id,
          data: q.data as unknown as QuestionDocV2,
        });
    }
    if (entry.meta.partCount !== parts.length) return 'failed';
    try {
      entry.last = assembleNovel(id, entry.meta, {
        characters: asDocs<CharacterDocV2>(d.characters.docs),
        parts: asDocs<PartDocV2>(parts),
        questions,
      });
      return 'built';
    } catch (e) {
      console.error('[novels] v2 조립 실패', id, e);
      return 'failed';
    }
  };

  const stopTimer = (entry: Entry) => {
    if (entry.timer === undefined) return;
    timers.clear(entry.timer);
    entry.timer = undefined;
  };

  const refresh = (id: string, entry: Entry) => {
    const result = rebuild(id, entry);
    if (result !== 'failed') {
      stopTimer(entry);
      if (result === 'built') {
        entry.broken = false;
        entry.released = false;
      }
    } else if (!entry.broken && entry.timer === undefined) {
      entry.timer = timers.set(() => {
        entry.timer = undefined;
        entry.broken = true;
        changed();
      }, BROKEN_AFTER_MS);
    }
  };

  const emit = () => {
    scheduled = false;
    if (closed) return;
    const state: NovelsState = {
      novels: [],
      status: {},
      partCounts: {},
      versions: new Map(),
    };
    for (const id of order) {
      const entry = entries.get(id);
      if (!entry) continue;
      // 리스너마다 조립하면 한 번의 변경이 절반만 도착한 상태가 완성본으로 남을 수
      // 있어서, 알림이 다 모인 뒤 여기서 조립한다.
      if (entry.dirty) refresh(id, entry);
      entry.dirty = false;
      const failed = entry.broken || (entry.detail?.failed ?? false);
      state.versions.set(id, versionOf(entry.meta));
      if (entry.last) {
        state.novels.push(entry.last);
        if (failed) state.status[id] = 'stale';
      } else {
        state.novels.push(placeholder(id, entry.meta));
        state.status[id] = entry.detail
          ? failed
            ? 'error'
            : entry.released
              ? 'reloading'
              : 'loading'
          : entry.released
            ? 'released'
            : 'unloaded';
        const { partCount } = entry.meta;
        state.partCounts[id] = typeof partCount === 'number' ? partCount : 0;
      }
    }
    cb(state);
  };
  const changed = () => {
    if (scheduled || closed) return;
    scheduled = true;
    schedule(emit);
  };

  // 리스너 하나. 처음에는 캐시가 아닌 서버 결과만 받는다(캐시의 빈 목록은 "없음"이
  // 아니다).
  const listen = (
    id: string,
    entry: Entry,
    detail: Detail,
    start: Listen,
    onDocs?: (docs: ListedDoc[]) => void
  ): Child => {
    const child: Child = { docs: null, stop: () => {} };
    let stopped = false;
    const stop = start(
      (snapshot) => {
        if (stopped || closed || entry.detail !== detail) return;
        if (!child.docs && snapshot.fromCache) return;
        child.docs = snapshot.docs;
        onDocs?.(snapshot.docs);
        entry.dirty = true;
        changed();
      },
      (e) => {
        if (stopped || closed || entry.detail !== detail) return;
        console.error('[novels] 구독 실패', id, e);
        detail.failed = true;
        changed();
      }
    );
    child.stop = () => {
      stopped = true;
      stop();
    };
    return child;
  };

  const detach = (entry: Entry) => {
    stopTimer(entry);
    entry.broken = false;
    const d = entry.detail;
    if (!d) return;
    entry.detail = null;
    d.characters.stop();
    d.parts.stop();
    for (const q of d.questions.values()) q.stop();
  };

  const attach = (id: string, entry: Entry) => {
    const none = { docs: null, stop: () => {} };
    const detail: Detail = {
      characters: none,
      parts: none,
      questions: new Map(),
      failed: false,
    };
    entry.detail = detail;
    detail.characters = listen(id, entry, detail, source.characters(id));
    detail.parts = listen(id, entry, detail, source.parts(id), (parts) => {
      const ids = new Set(parts.map((p) => p.id));
      for (const [partId, child] of detail.questions) {
        if (ids.has(partId)) continue;
        child.stop();
        detail.questions.delete(partId);
      }
      for (const partId of ids) {
        if (detail.questions.has(partId)) continue;
        detail.questions.set(partId, { docs: null, stop: () => {} });
        const child = listen(
          id,
          entry,
          detail,
          source.questions(id, partId),
          // 등록이 끝나기 전에 결과가 와도(동기 호출) 잃지 않게 바로 담는다.
          (docs) => {
            const current = detail.questions.get(partId);
            if (current) current.docs = docs;
          }
        );
        detail.questions.set(partId, child);
      }
    });
  };

  // 선택에서 벗어난(또는 선택된 적 없는) v2 소설: 리스너를 떼고 상세를 버린다.
  const release = (entry: Entry) => {
    if (entry.detail) {
      entry.released =
        (entry.last !== null || entry.released === true) &&
        !entry.broken &&
        !entry.detail.failed;
      detach(entry);
    }
    entry.last = null;
    entry.dirty = false;
  };

  const sync = (snapshot: ListSnapshot) => {
    if (closed) return;
    // 서버 목록 전의 캐시 결과(연결이 안 되면 빈 목록)는 "소설 없음"이 아니다. 그 뒤의
    // 캐시 결과(로컬 쓰기 반영)는 받고, 메타데이터만 바뀐 알림은 다시 그리지 않는다.
    if (!listed) {
      if (snapshot.fromCache) return;
      listed = true;
    } else if (snapshot.changed === false) return;
    const seen = new Set<string>();
    order = [];
    for (const { id, data } of snapshot.docs) {
      if (data.deleting === true) continue;
      seen.add(id);
      order.push(id);
      const entry: Entry = entries.get(id) ?? {
        meta: data,
        last: null,
        detail: null,
        dirty: false,
      };
      entries.set(id, entry);
      entry.meta = data;
      if (versionOf(data) === 1) {
        detach(entry);
        entry.released = false;
        entry.last = data as unknown as Novel;
        continue;
      }
      if (id !== activeId) {
        release(entry);
        continue;
      }
      // 실패한 리스너는 죽어 있으므로 다음 목록 갱신 때 다시 붙인다.
      const retry = entry.detail?.failed ?? false;
      if (retry) detach(entry);
      if (!entry.detail) attach(id, entry);
      // 다시 붙여도 새로 조립하기 전까지는 낡은 값이다.
      if (retry) entry.broken = true;
      entry.dirty = true;
    }
    for (const [id, entry] of entries) {
      if (seen.has(id)) continue;
      detach(entry);
      entries.delete(id);
    }
    changed();
  };

  const stopNovels = source.novels(sync, (e) => {
    console.error('[novels] 소설 목록 구독 실패', e);
    if (!closed) onListError(e);
  });

  return {
    setActive(novelId) {
      if (closed || novelId === activeId) return;
      const previous = activeId;
      activeId = novelId;
      // v1은 붙이고 뗄 것이 없다. 목록을 받기 전에는 아무것도 내보내지 않는다.
      const v2 = (id: string | null) => {
        const entry = id === null ? undefined : entries.get(id);
        return entry && versionOf(entry.meta) === 2 ? entry : undefined;
      };
      const old = v2(previous);
      if (old) {
        release(old);
        changed();
      }
      const next = v2(novelId);
      if (next && novelId !== null) {
        attach(novelId, next);
        next.dirty = true;
        changed();
      }
    },
    stop() {
      closed = true;
      stopNovels();
      for (const entry of entries.values()) detach(entry);
      entries.clear();
    },
  };
}

// 자리표시 소설: meta의 제목 등만 있고 배열은 비어 있다. status와 함께만 내보낸다
// (읽는 쪽은 hasDetail로 확인한다).
function placeholder(id: string, meta: Record<string, unknown>): Novel {
  const text = (key: string) =>
    typeof meta[key] === 'string' ? (meta[key] as string) : '';
  return {
    id,
    title: text('title'),
    summary: text('summary'),
    stylePrompt: text('stylePrompt'),
    createdAt: text('createdAt'),
    characters: [],
    parts: [],
  };
}
