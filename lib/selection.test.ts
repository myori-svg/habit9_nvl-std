import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  effectiveInfoTarget,
  effectiveSelection,
  infoTargetOnPromptUse,
  NO_INFO_TARGET,
  restoreSelection,
} from './selection.ts';

describe('effectiveSelection', () => {
  const items = [{ id: 'a' }, { id: 'b' }];
  const pick = (selected: string, list = items) =>
    effectiveSelection(list, selected, (i) => i.id)?.id;

  it('keeps a selection that still exists', () => {
    assert.equal(pick('b'), 'b');
  });
  it('falls back to the first item only when nothing was picked', () => {
    assert.equal(pick(''), 'a');
  });
  it('has no target when the picked item is gone', () => {
    assert.equal(pick('deleted'), undefined);
  });
  it('does not move a pinned implicit default to another item', () => {
    // 글을 적을 때 첫 항목을 고정한 뒤 그 항목이 지워진 경우
    assert.equal(pick('a', [{ id: 'b' }]), undefined);
  });
  it('has no target in an empty list', () => {
    assert.equal(pick('a', []), undefined);
  });
});

describe('restoreSelection', () => {
  it('restores when the selection is still the one the operation set', () => {
    assert.equal(restoreSelection('new', 'new', 'old'), 'old');
    assert.equal(restoreSelection(null, null, 'old'), 'old');
  });
  it('leaves a selection the user made since', () => {
    assert.equal(restoreSelection('other', 'new', 'old'), 'other');
    assert.equal(restoreSelection('other', null, 'old'), 'other');
  });
});

describe('effectiveInfoTarget', () => {
  const pick = (selected: string, list: string[]) =>
    effectiveInfoTarget(list, selected, (n) => n);

  it('needs a choice when several characters are possible', () => {
    assert.equal(pick('', ['Alice', 'Bob']), undefined);
    assert.equal(pick('', ['Alice']), 'Alice');
  });
  it('does not fall back when the picked character is gone', () => {
    assert.equal(pick('Bob', ['Alice']), undefined);
  });
});

describe('infoTargetOnPromptUse', () => {
  const bob = infoTargetOnPromptUse(NO_INFO_TARGET, ['Bob'], false);
  const chosen = { ...bob, name: 'Alice', byUser: true };

  it('follows the single character of the prompt', () => {
    assert.equal(bob.name, 'Bob');
    assert.equal(infoTargetOnPromptUse(bob, ['Carol'], false).name, 'Carol');
  });
  it('keeps a choice made after using the same prompt', () => {
    assert.equal(infoTargetOnPromptUse(chosen, ['Bob'], false), chosen);
  });
  it('does not retarget pasted text', () => {
    assert.equal(infoTargetOnPromptUse(bob, ['Carol'], true), bob);
  });
  it('requires a choice for a prompt with several characters', () => {
    assert.equal(infoTargetOnPromptUse(bob, ['Bob', 'Carol'], false).name, '');
    assert.equal(
      infoTargetOnPromptUse(chosen, ['Bob', 'Carol'], false).name,
      'Alice'
    );
  });
});
