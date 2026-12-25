import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { effectiveSelection, restoreSelection } from './selection.ts';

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
