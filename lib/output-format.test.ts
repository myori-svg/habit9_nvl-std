import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  assembleCompositionText,
  replaceCompositionScene,
  splitCompositionScenes,
} from './output-format.ts';

const LABELED = assembleCompositionText('[제목] 질문?', {
  characters: ['Anna'],
  problemScene: '{Anna} at home',
  optionAScene: '{Anna} runs',
  optionBScene: '{Anna} waits',
});

describe('replaceCompositionScene', () => {
  it('라벨이 있는 글에서 그 장면만 바꾸고 제목·등장인물·다른 장면은 그대로 둔다', () => {
    assert.equal(
      replaceCompositionScene(LABELED, 'optionA', ' {Anna} jumps\n\nhigh '),
      LABELED.replace('{Anna} runs', '{Anna} jumps\n\nhigh')
    );
  });

  it('같은 글로 바꾸면 원문과 같다', () => {
    for (const slot of ['main', 'optionA', 'optionB'] as const) {
      const text = splitCompositionScenes(LABELED)[slot];
      assert.equal(replaceCompositionScene(LABELED, slot, text), LABELED);
    }
  });

  it('라벨이 없는 3구간·4구간 글은 위치로 찾는다', () => {
    assert.equal(
      replaceCompositionScene('a\n---\nb\n---\nc', 'optionB', 'x'),
      'a\n---\nb\n---\nx'
    );
    assert.equal(
      replaceCompositionScene('t\n---\na\n---\nb\n---\nc', 'main', 'x'),
      't\n---\nx\n---\nb\n---\nc'
    );
  });

  it('코드블럭으로 감싼 글도 바꾼다', () => {
    const next = replaceCompositionScene(
      `\`\`\`\n${LABELED}\n\`\`\``,
      'main',
      'x'
    );
    assert.equal(splitCompositionScenes(next ?? '').main, 'x');
  });

  it('다른 장면이 깨지는 글과 빈 글은 거절한다', () => {
    assert.equal(replaceCompositionScene(LABELED, 'main', 'a\n---\nb'), null);
    assert.equal(
      replaceCompositionScene('a\n---\nb', 'main', 'x\n---\ny'),
      null
    );
    assert.equal(
      replaceCompositionScene(
        'a\n---\nb\n---\nc',
        'main',
        'Option A Prompt: x'
      ),
      null
    );
    assert.equal(replaceCompositionScene(LABELED, 'main', '  '), null);
    assert.equal(replaceCompositionScene('a', 'optionB', 'x'), null);
  });

  it("'$&' 같은 글자도 그대로 넣는다", () => {
    const next = replaceCompositionScene(LABELED, 'main', "cost $& $1 $'");
    assert.equal(splitCompositionScenes(next ?? '').main, "cost $& $1 $'");
  });
});
