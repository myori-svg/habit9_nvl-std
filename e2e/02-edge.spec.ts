// 엣지 케이스 (AI 호출 없음). 자기 테스트 소설을 따로 만든다.
import { expect } from '@playwright/test';
import {
  addCharacters,
  assertActive,
  button,
  chapterChip,
  createNovel,
  doc,
  fillCharInfo,
  main,
  openCharStep,
  openNovel,
  saveCharInfo,
  saveDQs,
  uploadSummary,
} from './support/app.ts';
import { BASE_URL } from './support/env.ts';
import {
  CHARACTERS,
  EXTRA_FILE,
  question,
  STYLE_PROMPT,
} from './support/fixtures.ts';
import { installGuard, newTestNovel } from './support/guard.ts';
import { guardedTest } from './support/test.ts';

const novel = newTestNovel('edge');
const test = guardedTest(novel);
const MINUTE = 60_000;

const character = async (name: string) =>
  (await doc(novel)).characters.filter((c) => c.name === name);

test.beforeAll(async ({ browser }) => {
  test.setTimeout(4 * MINUTE);
  const context = await browser.newContext({ baseURL: BASE_URL });
  const guard = await installGuard(context, novel);
  const page = await context.newPage();
  await createNovel(page, novel);
  await addCharacters(page, novel, ['Pip', 'Mona']);
  await context.close();
  expect(guard.violations).toEqual([]);
});

test('두 탭에서 서로 다른 캐릭터를 수정해도 둘 다 남는다', async ({
  page,
  context,
}) => {
  const second = await context.newPage();
  await openNovel(page, novel, 'tab=manual&step=char-info&sub=info');
  await openNovel(second, novel, 'tab=manual&step=char-info&sub=info');
  const first = 'Edited in the first tab: likes red kites.';
  const other = 'Edited in the second tab: likes blue boats.';
  const boxA = await fillCharInfo(page, 'Pip', 'Mona', first);
  const boxB = await fillCharInfo(second, 'Mona', 'Pip', other);
  await assertActive(page, novel);
  await assertActive(second, novel);
  await Promise.all([
    button(page, '저장').click(),
    button(second, '저장').click(),
  ]);
  await expect(boxA).toHaveValue('');
  await expect(boxB).toHaveValue('');
  await expect
    .poll(async () => ({
      pip: (await character('Pip'))[0]?.info,
      mona: (await character('Mona'))[0]?.info,
    }))
    .toEqual({ pip: first, mona: other });
});

test('새 캐릭터 저장을 두 번 눌러도 한 명만 생긴다', async ({ page }) => {
  await openNovel(page, novel, 'tab=manual');
  await openCharStep(page, '⓪-0 캐릭터 목록 추출');
  await main(page)
    .getByPlaceholder(/캐릭터 이름을 한 줄에 하나씩/)
    .fill('Dot');
  await assertActive(page, novel);
  await button(page, '새 캐릭터 저장').dblclick();
  await expect.poll(async () => (await character('Dot')).length).toBe(1);
  // 늦게 도착하는 두 번째 쓰기가 없는지 잠시 뒤 다시 본다.
  await page.waitForTimeout(3000);
  expect(await character('Dot')).toHaveLength(1);
});

test('오프라인 저장은 성공 표시 없이 오류를 보이고 입력을 남긴다', async ({
  page,
  guard,
}) => {
  test.setTimeout(8 * MINUTE);
  await openNovel(page, novel, 'tab=manual&step=char-info&sub=info');
  const before = (await character('Pip'))[0]?.info;
  const typed = 'Typed while offline: keeps a pocket full of pebbles.';
  const box = await fillCharInfo(page, 'Pip', 'Mona', typed);
  await assertActive(page, novel);

  await guard.goOffline();
  try {
    await button(page, '저장').click();
    await expect(button(page, '저장 중…')).toBeVisible();
    const error = main(page).getByText(/저장하지 못했어요/);
    const success = button(page, 'Saved!');
    await expect(error.or(success)).toBeVisible({ timeout: 6 * MINUTE });
    await expect(success).toBeHidden();
    await expect(error).toBeVisible();
    await expect(box).toHaveValue(typed);
  } finally {
    await guard.goOnline();
  }
  // 실패한 저장이 연결 복구 뒤에 몰래 반영되지 않아야 한다.
  await page.waitForTimeout(5000);
  expect((await character('Pip'))[0]?.info).toBe(before);
});

test('지워진 챕터에 옛 화면에서 저장하면 오류이고 되살아나지 않는다', async ({
  page,
  context,
}) => {
  test.setTimeout(4 * MINUTE);
  await openNovel(page, novel, 'tab=manual&step=dq');
  await uploadSummary(page, novel, 'e2e-extra.txt', EXTRA_FILE);

  // 두 번째 탭은 실시간 구독(Listen)을 멈출 수 있게 열어, 삭제를 아직 못 받은
  // 화면을 만든다. 저장(트랜잭션) 요청은 그대로 나간다.
  const stale = await context.newPage();
  await stale.addInitScript(() => {
    const original = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const res = await original(input, init);
      const url = input instanceof Request ? input.url : String(input);
      if (!url.includes('/Listen/channel') || !res.body) return res;
      const gate = new TransformStream({
        async transform(chunk, controller) {
          while ((window as { e2eFreeze?: boolean }).e2eFreeze) {
            await new Promise((r) => setTimeout(r, 200));
          }
          controller.enqueue(chunk);
        },
      });
      return new Response(res.body.pipeThrough(gate), {
        status: res.status,
        statusText: res.statusText,
        headers: res.headers,
      });
    };
  });
  await openNovel(stale, novel, 'tab=manual&step=dq');
  await chapterChip(stale, 'Chapter 9').click();
  const box = main(stale).getByPlaceholder('ChatGPT 결과 붙여넣기');
  await box.fill(question('E2E stale'));
  await stale.evaluate(() => {
    (window as { e2eFreeze?: boolean }).e2eFreeze = true;
  });

  const group = main(page)
    .locator('div')
    .filter({ has: page.getByRole('button', { name: '삭제' }) })
    .filter({ hasText: 'e2e-extra.txt' })
    .last();
  await expect(group).toContainText('챕터 1개');
  page.once('dialog', (dialog) => {
    if (dialog.message().includes('e2e-extra.txt')) dialog.accept();
    else dialog.dismiss();
  });
  await assertActive(page, novel);
  await group.getByRole('button', { name: '삭제' }).click();
  const hasChapter = async () =>
    (await doc(novel)).parts.some((p) => p.label === 'Chapter 9');
  await expect.poll(hasChapter).toBe(false);
  // 구독이 안 멈췄다면 이 사이에 두 번째 탭에도 삭제가 도착한다.
  await stale.waitForTimeout(3000);

  await expect(
    chapterChip(stale, 'Chapter 9'),
    '전제: 두 번째 탭은 아직 삭제를 모른다(구독 멈춤 실패 시 여기서 걸림)'
  ).toBeVisible();
  await assertActive(stale, novel);
  await button(stale, '저장').click();
  await expect(main(stale).getByText(/대상이 서버에서 바뀌었어요/)).toBeVisible(
    { timeout: MINUTE }
  );
  await expect(box).toHaveValue(question('E2E stale'));
  expect(await hasChapter()).toBe(false);

  await stale.evaluate(() => {
    (window as { e2eFreeze?: boolean }).e2eFreeze = false;
  });
  await expect(chapterChip(stale, 'Chapter 9')).toHaveCount(0);
  expect(await hasChapter()).toBe(false);
});

test('URL의 탭·단계가 새로고침과 뒤로가기에서 복원된다', async ({ page }) => {
  await openNovel(page, novel, 'tab=manual');
  await button(page, '② 구도 프롬프트').click();
  await expect(page).toHaveURL(/step=composition/);
  await page.reload();
  await expect(
    main(page).getByText('장면 구도 생성 프롬프트', { exact: true })
  ).toBeVisible();

  await openCharStep(page, '⓪-3 캐릭터 이미지');
  await expect(page).toHaveURL(/step=char-info&sub=image/);
  await page.reload();
  await expect(button(page, '이미지 저장')).toBeVisible();

  await page.getByRole('button', { name: 'Auto Mode', exact: true }).click();
  await expect(page).toHaveURL(/tab=work/);
  await expect(page).not.toHaveURL(/step=|sub=/);
  await page.reload();
  // 챕터가 없는 소설이면 안내 문구만 나온다.
  await expect(
    main(page).getByText(/자동 생성 — DQ|챕터를 선택하세요/)
  ).toBeVisible();

  await page.goBack();
  await expect(button(page, '이미지 저장')).toBeVisible();
});

// 작업 규칙(CLAUDE.md): 소설 문서를 쓰는 모든 곳은 updatedAt 도장을 함께 찍는다.
test('저장할 때마다 updatedAt 도장이 갱신된다', async ({ page }) => {
  const stamp = async () => Date.parse((await doc(novel)).updatedAt ?? '');
  await openNovel(page, novel, 'tab=manual&step=char-info&sub=info');

  let last = await stamp();
  expect(last, '문서에 updatedAt이 있어야 한다').not.toBeNaN();

  await saveCharInfo(page, novel, 'Pip', 'Mona', CHARACTERS.Pip.info);
  await expect.poll(stamp).toBeGreaterThan(last);
  last = await stamp();

  await openCharStep(page, '⓪-3 캐릭터 이미지');
  const style = main(page).getByPlaceholder(/cozy watercolor/);
  await style.fill(STYLE_PROMPT);
  await assertActive(page, novel);
  await style.blur();
  await expect.poll(stamp).toBeGreaterThan(last);
  last = await stamp();

  await button(page, '① DQ 생성').click();
  await uploadSummary(page, novel, 'e2e-stamp.txt', 'Chapter 7\nPip hums.');
  await expect.poll(stamp).toBeGreaterThan(last);
  last = await stamp();

  await saveDQs(page, novel, 'Chapter 7', question('E2E stamp'));
  await expect.poll(stamp).toBeGreaterThan(last);
});
