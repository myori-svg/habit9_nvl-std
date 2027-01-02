// 프롬프트 상자의 편집 상태 (순수 함수, MM-18).
//
// 프롬프트가 새로 만들어지면 상자는 늘 새 프롬프트를 보여준다(다른 대상의 글을 복사하지
// 않게). 그때 고친 내용은 버리지 않고 lost에 남겨 다시 불러올 수 있게 한다.
export interface PromptEdit {
  base: string; // 이 편집이 기준으로 삼은 프롬프트
  edit: string | null; // 고친 글. null이면 base를 그대로 보여준다
  lost: string | null; // 상자에서 빠진 고친 글
}

export const startEdit = (prompt: string): PromptEdit => ({
  base: prompt,
  edit: null,
  lost: null,
});

export const shownPrompt = (s: PromptEdit) => s.edit ?? s.base;

export const typePrompt = (s: PromptEdit, text: string): PromptEdit => ({
  ...s,
  edit: text === s.base ? null : text,
});

export const followPrompt = (s: PromptEdit, prompt: string): PromptEdit =>
  prompt === s.base ? s : { base: prompt, edit: null, lost: s.edit ?? s.lost };

// 원래대로. 잘못 눌러도 다시 불러올 수 있다.
export const resetEdit = (s: PromptEdit): PromptEdit => ({
  ...s,
  edit: null,
  lost: s.edit ?? s.lost,
});

// 다시 불러오기. 그 사이 새로 고친 글이 있으면 서로 바꾼다.
export const restoreEdit = (s: PromptEdit): PromptEdit =>
  s.lost === null ? s : { ...typePrompt(s, s.lost), lost: s.edit };

// 다른 대상으로 옮길 때. 이전 대상의 글이 새 대상에 남지 않게 모두 비운다.
export const discardEdit = (s: PromptEdit): PromptEdit => startEdit(s.base);
