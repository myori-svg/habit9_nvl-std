// 화면의 "선택" 값 계산 (순수 함수).

// 선택칸에 실제로 적용되는 항목. 고른 적이 없으면('') 첫 항목, 고른 것이 있으면 그
// 항목. 고른 항목이 없어졌으면(지워짐·이름 바뀜) 대상 없음이다 — 다른 항목으로 옮기면
// 그 항목을 보고 적은 글이 엉뚱한 곳에 저장된다. 기본 첫 항목에 대고 글을 적기
// 시작하면 화면이 그 항목을 고른 것으로 고정한다.
export function effectiveSelection<T>(
  items: readonly T[],
  selected: string,
  keyOf: (item: T) => string
): T | undefined {
  return selected === ''
    ? items[0]
    : items.find((item) => keyOf(item) === selected);
}

// 늦게 실패한 작업이 선택을 되돌릴 때 쓴다. 그 작업이 바꿔 둔 선택이 그대로일
// 때만 previous로 되돌리고, 그 사이 사용자가 다른 것을 골랐으면 그대로 둔다.
export function restoreSelection(
  current: string | null,
  setByOperation: string | null,
  previous: string | null
): string | null {
  return current === setByOperation ? previous : current;
}
