import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DiscussionQuestion, NovelPart } from '../types/index';
import { fromV2, toV2 } from './novel-convert.ts';
import {
  applySceneRegeneration,
  applySceneSlotWrite,
  applyUpdateDQ,
} from './novel-mutations.ts';
import { planSelectSceneVersion } from './novel-tx.ts';
import { mentionsName } from './prompts.ts';
import { addScenePaths } from './scene-cleanup.ts';
import {
  SCENE_IMAGE_PATH_PATTERN,
  sceneImagePath,
} from './scene-image-storage.ts';
import { sceneVersionsOf } from './scene-versions.ts';

const partOf = (q: Partial<DiscussionQuestion> = {}): NovelPart => ({
  id: 'p',
  label: 'l',
  content: '',
  discussionQuestions: [
    { id: 'q', text: 't', compositionPrompt: 'c', ...q },
    { id: 'other', text: 't', compositionPrompt: 'c' },
  ],
});
const regen = (
  part: NovelPart,
  result: Parameters<typeof applySceneRegeneration>[4],
  request = 'r'
) => {
  const next = applySceneRegeneration(part, 'q', 'main', request, result);
  assert.ok(next);
  return next;
};
const urls = (part: NovelPart) =>
  sceneVersionsOf(part.discussionQuestions[0], 'main').map((v) => v.url);
const withFirst = () => partOf({ sceneImages: { main: { url: 'first' } } });

describe('장면 사진 보관', () => {
  it('처음 다시 만들 때 원래 사진도 기록에 들어간다', () => {
    const before = withFirst();
    const { part, dropped } = regen(before, { url: 'v1', feedback: 'f' });
    const [q, other] = part.discussionQuestions;
    assert.deepEqual(q.sceneVersions, {
      main: [{ url: 'first' }, { url: 'v1', feedback: 'f' }],
    });
    assert.deepEqual(q.sceneImages, { main: { url: 'v1', requestId: 'r' } });
    assert.deepEqual(dropped, []);
    assert.equal(other, before.discussionQuestions[1]);
  });

  it('5장을 넘으면 오래된 것부터 뺀다', () => {
    let part = withFirst();
    for (const url of ['v1', 'v2', 'v3', 'v4'])
      part = regen(part, { url }).part;
    assert.deepEqual(urls(part), ['first', 'v1', 'v2', 'v3', 'v4']);
    const next = regen(part, { url: 'v5' });
    assert.deepEqual(urls(next.part), ['v1', 'v2', 'v3', 'v4', 'v5']);
    assert.deepEqual(next.dropped, [{ url: 'first' }]);
  });

  it('가장 오래된 사진으로 되돌려 쓰던 중이면 그 사진은 빼지 않는다', () => {
    let part = withFirst();
    for (const url of ['v1', 'v2', 'v3', 'v4'])
      part = regen(part, { url }).part;
    [part] = applyUpdateDQ([part], 'p', 'q', {
      sceneImages: { main: { url: 'first', requestId: undefined } },
    }).parts;
    assert.deepEqual(part.discussionQuestions[0].sceneImages?.main, {
      url: 'first',
    });
    const next = regen(part, { url: 'v5' });
    assert.deepEqual(urls(next.part), ['first', 'v2', 'v3', 'v4', 'v5']);
    assert.deepEqual(next.dropped, [{ url: 'v1' }]);
  });

  it('실패하면 쓰던 사진과 기록은 그대로 두고 이유만 남기며, 다음 성공에서 지운다', () => {
    const failed = regen(regen(withFirst(), { url: 'v1' }).part, {
      error: 'no',
    });
    const [q] = failed.part.discussionQuestions;
    assert.deepEqual(q.sceneImages?.main, {
      url: 'v1',
      error: 'no',
      requestId: 'r',
    });
    assert.deepEqual(urls(failed.part), ['first', 'v1']);
    const ok = regen(failed.part, { url: 'v2' }, 'r2').part;
    assert.deepEqual(ok.discussionQuestions[0].sceneImages?.main, {
      url: 'v2',
      requestId: 'r2',
    });
  });

  it('기록에 남은 사진으로만 되돌린다', () => {
    const failed = regen(regen(withFirst(), { url: 'v1' }).part, {
      error: 'no',
    });
    const select = (url: string) =>
      planSelectSceneVersion(
        { parts: [failed.part] } as never,
        'p',
        'q',
        'main',
        url
      );
    const plan = select('first');
    assert.ok(plan.kind === 'write');
    assert.deepEqual(
      plan.update.parts?.[0].discussionQuestions[0].sceneImages?.main,
      { url: 'first' }
    );
    assert.equal(select('dropped').kind, 'missing');
  });

  it('늦게 온 자동 생성 실패는 그 사이 채워진 사진을 지우지 않는다', () => {
    const opts = { isCurrentRun: () => false, nowIso: 'now' };
    const write = (part: NovelPart) =>
      applySceneSlotWrite(part, 'q', 'main', { error: 'late' }, opts)
        ?.discussionQuestions[0].sceneImages?.main;
    assert.deepEqual(write(withFirst()), { url: 'first' });
    assert.deepEqual(write(partOf()), { error: 'late' });
  });

  it('피드백에 나온 캐릭터 이름을 찾는다', () => {
    assert.ok(mentionsName('anna를 웃게', 'Anna'));
    assert.ok(mentionsName('철수가 뛰게', '철수'));
    assert.ok(mentionsName('Mr. Kim만 크게', 'Mr. Kim'));
    assert.ok(!mentionsName('Anna를 웃게', 'Ann'));
    assert.ok(!mentionsName('아무나', ' '));
  });

  it('질문이 사라졌으면 쓰지 않는다', () => {
    assert.equal(
      applySceneRegeneration(partOf(), 'gone', 'main', 'r', { url: 'x' }),
      null
    );
  });

  it('저장 구조 변환과 정리의 참조 목록이 기록을 잃지 않는다', () => {
    const view = (path: string) =>
      `/api/scene-image?path=${encodeURIComponent(path)}&v=1`;
    const kept = sceneImagePath('n', 'p', 0, 'main', 'old-1');
    const now = sceneImagePath('n', 'p', 0, 'main', 'new-1');
    assert.match(kept, SCENE_IMAGE_PATH_PATTERN);
    const part = regen(partOf({ sceneImages: { main: { url: view(kept) } } }), {
      url: view(now),
      prompt: 'p',
    }).part;
    const { warnings, ...docs } = toV2({
      id: 'n',
      title: 't',
      summary: '',
      stylePrompt: '',
      createdAt: 'c',
      characters: [],
      parts: [part],
    } as never);
    assert.deepEqual(warnings, []);
    const back = fromV2(docs);
    assert.deepEqual(
      back.parts[0].discussionQuestions[0].sceneVersions,
      part.discussionQuestions[0].sceneVersions
    );
    const paths = new Set<string>();
    addScenePaths(paths, 'n', back.parts);
    assert.ok(paths.has(kept) && paths.has(now));
  });
});
