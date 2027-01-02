// 저장 실패를 화면에 보여줄 문구로 바꾼다. (SA-06 S1)
// - 저장 대상이 서버에서 바뀌어 없어진 경우는 그 안내 문구를 그대로 쓴다.
// - 그 밖(오프라인·재시도 초과 등)은 "저장하지 못했어요 — 원인"으로 보여준다.
import { NovelFrozenError, NovelTargetMissingError } from './novel-tx';

export function describeSaveError(e: unknown): string {
  if (e instanceof NovelTargetMissingError || e instanceof NovelFrozenError)
    return e.message;
  const reason = e instanceof Error ? e.message : String(e);
  return `저장하지 못했어요 — ${reason}`;
}
