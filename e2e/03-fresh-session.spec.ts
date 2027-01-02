// 소설을 만든 그 화면에서 새로고침 없이 이어서 작업하는 흐름. 캐릭터·챕터를 방금
// 추가한 뒤 선택칸을 건드리지 않고 저장해도 실제로 저장돼야 한다. (AI 호출 없음)
import { expect } from '@playwright/test';
import {
  addCharacters,
  assertActive,
  button,
  createNovel,
  doc,
  main,
  saveDQs,
  uploadSummary,
} from './support/app.ts';
import { CHARACTERS, question, SUMMARY_FILE } from './support/fixtures.ts';
import { newTestNovel } from './support/guard.ts';
import { guardedTest } from './support/test.ts';

const novel = newTestNovel('fresh');
const test = guardedTest(novel);

test('방금 추가한 캐릭터·챕터가 바로 저장 대상이 된다', async ({ page }) => {
  test.setTimeout(4 * 60_000);
  await createNovel(page, novel);
  await addCharacters(page, novel, ['Pip']);

  await button(page, '⓪-2 캐릭터 프롬프트').click();
  const box = main(page).getByPlaceholder(
    'ChatGPT에서 생성된 캐릭터 프롬프트를 붙여넣기'
  );
  await box.fill(CHARACTERS.Pip.prompt);
  await assertActive(page, novel);
  await button(page, '저장').click();
  await expect(box).toHaveValue('');
  await expect
    .configure({ soft: true, timeout: 10_000 })
    .poll(async () => (await doc(novel)).characters[0]?.textPrompt, {
      message: '화면은 성공으로 보였는데 문서에 프롬프트가 없다',
    })
    .toBe(CHARACTERS.Pip.prompt);

  await uploadSummary(page, novel, 'e2e-summary.txt', SUMMARY_FILE);
  await saveDQs(page, novel, 'Chapter 1', question('E2E fresh'));
  await button(page, '② 구도 프롬프트').click();
  await expect
    .soft(
      main(page).getByPlaceholder(/ChatGPT 결과 전체 붙여넣기/),
      '첫 챕터가 보이는데 구도 저장칸이 없다'
    )
    .toBeVisible({ timeout: 10_000 });
});
