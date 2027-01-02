// 화면의 소설 상태와 저장 사이를 잇는 규칙 (SA-06 S1·S3). lib/store.ts에서 SDK 없이
// 꺼낸 것이라 node --test로 확인할 수 있다.
import type { Novel } from '../types/index';
import {
  canSave,
  hasDetail,
  type NovelStatus,
  type NovelsState,
} from './novel-assemble.ts';
import {
  canResyncAfterWrite,
  carryStyleRefImages,
  createPendingQueue,
  type PendingHandle,
  type WriteReceipt,
} from './novel-mutations.ts';

// 완성본이 아직 없거나 구독이 끊긴 소설은 저장하지 않는다.
export const NOT_READY_MESSAGE =
  '소설을 아직 다 불러오지 못했어요. 잠시 뒤에 다시 시도하거나 새로고침해 주세요';

export interface ScreenState {
  activeNovelId: string | null;
  novels: Novel[];
  novelStatus: Record<string, NovelStatus>;
}

export interface PersistOptions<T> {
  apply?: (n: Novel) => Novel;
  revert?: boolean;
  written?: (result: T) => WriteReceipt | null;
}

export function createNovelPersister(
  read: () => ScreenState,
  update: (novels: (current: Novel[]) => Novel[]) => void,
  // 저장을 시킨 화면이 이미 사라진 실패를 알린다(v2는 선택을 바꾸면 화면이 내려간다).
  onLost: (message: string) => void = () => {}
) {
  // 서버(구독)가 마지막으로 알려준 완성본. 저장이 실패했거나 아무것도 쓰지 않았을 때
  // 화면 값을 이 값 기준으로 맞춘다.
  const lastServer = new Map<string, Novel>();
  // 저장 중(트랜잭션 진행 중)인 낙관적 변경. Firestore 트랜잭션은 SDK의 로컬 지연
  // 보정이 없어서, 저장 도중 도착한 구독 스냅샷(아직 변경이 없는 서버 값)이 화면의
  // 변경을 잠깐 덮어쓴다. 그래서 저장이 끝나기 전까지만 스냅샷 위에 다시 얹는다.
  // 끝나는 순간(성공·실패·쓴 게 없음) 항목을 지운다 — 끝난 변경을 이후 스냅샷에 다시
  // 얹으면 그 사이 다른 사람이 바꾼 같은 필드를 낡은 값으로 덮어쓰기 때문이다.
  const pending = createPendingQueue();
  let versions = new Map<string, 1 | 2>();
  let switches = 0;
  const removing = new Set<string>(); // 이 화면이 지우는 중이거나 지운 소설

  // 소설 하나의 화면 값을 "마지막 서버 값 + 저장 중인 변경"으로 맞춘다. 서버 값을
  // 아직 모르면 fallback(없으면 그대로 둔다). 상세를 버린 소설에는 옛 값을 되살리지
  // 않는다.
  const resync = (novelId: string, fallback?: Novel) => {
    if (!hasDetail(read().novelStatus[novelId])) return;
    const server = lastServer.get(novelId);
    const base = server ? pending.rebase(server) : fallback;
    if (!base) return;
    update((novels) =>
      novels.map((n) =>
        n.id === novelId ? { ...base, styleRefImages: n.styleRefImages } : n
      )
    );
  };

  const reportIfLost = (novelId: string, since: number, error: unknown) => {
    const { activeNovelId, novelStatus, novels } = read();
    if (versions.get(novelId) !== 2 || removing.has(novelId)) return;
    if (
      switches === since &&
      activeNovelId === novelId &&
      hasDetail(novelStatus[novelId])
    )
      return;
    const title = novels.find((n) => n.id === novelId)?.title ?? '';
    onLost(
      `"${title}" 소설의 저장이 끝까지 되지 않았어요. 그 소설을 다시 확인해 주세요. ${error instanceof Error ? error.message : ''}`
    );
  };

  return {
    // 선택한 소설이 바뀌었다.
    switched(): void {
      switches++;
    },

    // 여러 번 나눠 저장하는 작업은 시작할 때 부르고, 실패하면 돌려받은 함수에
    // 알린다. 그 사이 선택이 바뀌었으면(돌아와서 새로 그린 화면 포함) 안내를 띄운다.
    watch(novelId: string): (error: unknown) => void {
      const since = switches;
      return (error) => reportIfLost(novelId, since, error);
    },

    // 삭제를 시작할 때 부른다. 삭제가 실패하면 돌려받은 함수를 부른다.
    removing(novelId: string): () => void {
      removing.add(novelId);
      return () => removing.delete(novelId);
    },

    // 구독이 알려준 상태 → 화면 값.
    snapshot(
      state: NovelsState,
      current: readonly Novel[]
    ): {
      novels: Novel[];
      novelStatus: Record<string, NovelStatus>;
      partCounts: Record<string, number>;
    } {
      const { novels, status, partCounts } = state;
      versions = state.versions;
      lastServer.clear();
      for (const n of novels)
        if (hasDetail(status[n.id])) lastServer.set(n.id, n);
      return {
        novelStatus: status,
        partCounts,
        // 아직 저장 중인(끝나지 않은) 낙관적 변경만 스냅샷 위에 다시 얹는다.
        novels: carryStyleRefImages(
          novels.map((n) => (hasDetail(status[n.id]) ? pending.rebase(n) : n)),
          current
        ),
      };
    },

    // localStorage에 남겨도 되는 소설. v2는 첫 스냅샷 전의 캐시가 "다 불러온 것"으로
    // 보이지 않게 남기지 않는다.
    cacheable(novelId: string, status: NovelStatus | undefined): boolean {
      return hasDetail(status) && versions.get(novelId) !== 2;
    },

    // 화면은 낙관적으로 먼저 고치고(apply), 저장은 novel-repo가 서버 최신 문서 기준으로
    // 한다(write). 트랜잭션 쓰기는 쓴 필드를 돌려주면(written) 끝난 뒤 구독 스냅샷이
    // 그것을 이미 담고 있거나 아무것도 쓰지 않았을 때 화면을 서버 값에 맞춘다.
    // 저장이 실패하면(예: 오프라인 — 트랜잭션은 큐에 쌓이지 않고 재시도 끝에 실패한다,
    // 또는 저장 대상이 서버에서 바뀌어 없어짐) 콘솔에 남기고 화면을 서버 값으로
    // 되돌린 뒤(서버 값을 모르면 변경 직전 값으로) 오류를 그대로 던진다. 호출한
    // 컴포넌트가 try/catch로 자기 오류 표시에 보여준다.
    // apply가 없으면 화면은 건드리지 않는다(호출한 쪽이 직접 반영). 상세가 없는 소설의
    // 화면 값도 건드리지 않는다.
    async persist<T>(
      novelId: string,
      write: () => Promise<T>,
      { apply, revert = true, written }: PersistOptions<T> = {}
    ): Promise<T> {
      const since = switches;
      if (!canSave(read().novelStatus[novelId])) {
        const notReady = new Error(NOT_READY_MESSAGE);
        reportIfLost(novelId, since, notReady);
        throw notReady;
      }
      let entry: PendingHandle | null = null;
      let before: Novel | undefined;
      if (apply) {
        entry = pending.add(novelId, apply);
        if (hasDetail(read().novelStatus[novelId])) {
          update((novels) =>
            novels.map((n) => {
              if (n.id !== novelId) return n;
              before = n;
              return apply(n);
            })
          );
        }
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
        if (revert) resync(novelId, before);
        reportIfLost(novelId, since, e);
        throw e;
      }
      drop();
      if (entry && written) {
        // 쓴 게 없거나 스냅샷이 이미 담았으면 서버 값이 곧 정답이다. 아직 스냅샷이
        // 안 왔으면 낙관적 값을 그대로 두고 그 스냅샷을 기다린다.
        if (canResyncAfterWrite(lastServer.get(novelId), written(result)))
          resync(novelId);
      }
      return result;
    },

    // 구독이 끝나면 서버 값 기억과 저장 중 항목도 의미가 없다.
    reset(): void {
      lastServer.clear();
      pending.clear();
    },
  };
}
