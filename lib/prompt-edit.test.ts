import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  discardEdit,
  followPrompt,
  resetEdit,
  restoreEdit,
  shownPrompt,
  startEdit,
  typePrompt,
} from './prompt-edit.ts';

describe('프롬프트 상자 편집', () => {
  const edited = typePrompt(startEdit('A'), 'A2');

  it('shows the edit, and is unedited again when typed back', () => {
    assert.equal(shownPrompt(edited), 'A2');
    assert.equal(typePrompt(edited, 'A').edit, null);
    assert.equal(shownPrompt(typePrompt(edited, '')), '');
  });

  it('keeps the edit when the prompt is unchanged', () => {
    assert.equal(followPrompt(edited, 'A'), edited);
  });

  it('shows a new prompt but keeps the edit recoverable', () => {
    const next = followPrompt(edited, 'B');
    assert.equal(shownPrompt(next), 'B');
    // 이어서 여러 번 바뀌어도(위 칸에 글을 적는 중) 남아 있다.
    const later = followPrompt(next, 'C');
    assert.equal(later.lost, 'A2');
    assert.equal(shownPrompt(restoreEdit(later)), 'A2');
    assert.equal(restoreEdit(later).lost, null);
  });

  it('reset can be undone, and restoring swaps with a newer edit', () => {
    const reset = resetEdit(edited);
    assert.equal(shownPrompt(reset), 'A');
    const swapped = restoreEdit(typePrompt(reset, 'A3'));
    assert.equal(shownPrompt(swapped), 'A2');
    assert.equal(swapped.lost, 'A3');
  });

  it('discard leaves nothing for the next target', () => {
    const next = followPrompt(discardEdit(edited), 'B');
    assert.deepEqual(next, startEdit('B'));
    assert.deepEqual(discardEdit(followPrompt(edited, 'B')), startEdit('B'));
  });
});
