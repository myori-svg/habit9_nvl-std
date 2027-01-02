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

// ⓪-1 캐릭터 정보의 저장 대상. name이 ''이면 아직 정해지지 않은 것이다.
export interface InfoTarget {
  name: string;
  // 저장 선택칸에서 직접 고른 대상인지.
  byUser: boolean;
  // 마지막으로 한 명짜리 프롬프트를 쓴 캐릭터. 같은 프롬프트를 다시 복사·수정해도
  // 그 뒤에 직접 고른 대상을 덮어쓰지 않으려고 기억한다.
  promptName: string;
}

export const NO_INFO_TARGET: InfoTarget = {
  name: '',
  byUser: false,
  promptName: '',
};

// 탭·단계를 옮겨 화면이 내려가도 남아야 하는 선택 값. 소설을 바꾸면 비운다.
export interface ManualPins {
  compPartId: string;
  scenePartId: string;
  charPromptName: string;
  charImageName: string;
  charInfo: InfoTarget;
}

export const NO_MANUAL_PINS: ManualPins = {
  compPartId: '',
  scenePartId: '',
  charPromptName: '',
  charImageName: '',
  charInfo: NO_INFO_TARGET,
};

// 캐릭터 정보는 고른 적이 없으면 캐릭터가 한 명뿐일 때만 대상이 정해진다.
export function effectiveInfoTarget<T>(
  items: readonly T[],
  selected: string,
  keyOf: (item: T) => string
): T | undefined {
  if (selected === '' && items.length !== 1) return undefined;
  return effectiveSelection(items, selected, keyOf);
}

// 프롬프트를 복사·수정했을 때의 저장 대상. ticked는 그 프롬프트에 담긴 캐릭터다.
// 결과를 이미 붙여넣었으면 바꾸지 않는다. 한 명이면 그 캐릭터를 따라가고, 여러
// 명이면 어느 결과를 붙여넣을지 알 수 없으므로 직접 고른 대상만 남긴다.
export function infoTargetOnPromptUse(
  current: InfoTarget,
  ticked: readonly string[],
  hasText: boolean
): InfoTarget {
  if (hasText) return current;
  if (ticked.length !== 1) {
    return current.byUser ? { ...current, promptName: '' } : NO_INFO_TARGET;
  }
  const [name] = ticked;
  return name === current.promptName
    ? current
    : { name, byUser: false, promptName: name };
}

// 소설을 지운 뒤의 선택. 선택하지 않은 소설을 지우면 그대로 둔다.
export function selectionAfterDelete(
  novels: readonly { id: string }[],
  activeId: string | null,
  deletedId: string
): string | null {
  if (activeId !== deletedId) return activeId;
  return novels.find((n) => n.id !== deletedId)?.id ?? null;
}
