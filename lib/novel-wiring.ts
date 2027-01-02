// 스토어의 선택과 소설 구독을 잇는 부분 (SA-06 S3). lib/store.ts는 SDK를 import해
// node --test로 불러올 수 없어 여기에 둔다.
import type { NovelSubscription, NovelsState } from './novel-assemble.ts';

export type ListStatus = 'loading' | 'ready' | 'error';

interface StepWindow {
  location: { href: string };
  history: { replaceState(data: unknown, unused: string, url: URL): void };
}

export function connectNovels(
  subscribe: (
    cb: (state: NovelsState) => void,
    onListError: () => void
  ) => NovelSubscription,
  activeNovelId: string | null,
  onState: (state: NovelsState, listStatus: ListStatus) => void,
  onListError: () => void
): NovelSubscription {
  // 목록 구독이 실패하면 다시 구독하기 전까지 error다(상세 갱신은 계속 올 수 있다).
  let listStatus: ListStatus = 'ready';
  const subscription = subscribe(
    (state) => onState(state, listStatus),
    () => {
      listStatus = 'error';
      onListError();
    }
  );
  subscription.setActive(activeNovelId);
  return subscription;
}

// 선택이 바뀔 때마다 부른다. 다른 소설에서 옮겨 온 것이면 URL의 단계 값을 지운다
// (v2 소설은 화면이 새로 붙어 URL 값을 다시 읽는다). 새로고침 때의 복원(null → id)은
// 그대로 둔다.
export function followSelection(
  subscription: NovelSubscription | null,
  activeNovelId: string | null,
  previousId: string | null,
  win: StepWindow | undefined
): void {
  subscription?.setActive(activeNovelId);
  if (!win || previousId === null) return;
  const url = new URL(win.location.href);
  if (!url.searchParams.has('step') && !url.searchParams.has('sub')) return;
  url.searchParams.delete('step');
  url.searchParams.delete('sub');
  win.history.replaceState(null, '', url);
}
