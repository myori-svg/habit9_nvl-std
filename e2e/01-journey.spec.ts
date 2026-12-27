// 해피 패스: 테스트 소설 하나로 추가 → 캐릭터 → 챕터·DQ·구도 → 이미지 → 자동 생성
// → 재생성 → 삭제까지 순서대로 진행한다. @ai는 AI를 실제로 호출한다.
import { expect, type Page } from '@playwright/test';
import {
  addCharacters,
  assertActive,
  button,
  chapter,
  chapterChip,
  charRow,
  createNovel,
  doc,
  expectImageLoaded,
  expectStoredImage,
  main,
  openCharStep,
  openNovel,
  reopenFresh,
  saveCharInfo,
  saveCharPrompt,
  saveCompositions,
  saveDQs,
  selectOnly,
  sidebarRow,
  uploadSummary,
} from './support/app.ts';
import { markHasImages } from './support/cleanup.ts';
import { readNovel } from './support/firestore-rest.ts';
import {
  blocks,
  CHARACTERS,
  composition,
  question,
  STYLE_PROMPT,
  SUMMARY_FILE,
  TINY_PNG,
} from './support/fixtures.ts';
import { newTestNovel, type TestNovel } from './support/guard.ts';
import { guardedTest } from './support/test.ts';

const novel = newTestNovel('journey');
const test = guardedTest(novel);
const SLOTS = ['main', 'optionA', 'optionB'] as const;
const SLOT_ALTS = ['본문', 'Option A', 'Option B'];
const MINUTE = 60_000;

// 챕터의 자동 생성이 끝날 때까지 문서를 확인한다. 실패·중지는 바로 알린다.
async function waitForAutoRun(target: TestNovel, label: string) {
  await expect(async () => {
    const run = (await chapter(target, label)).autoRun;
    if (run?.status === 'error' || run?.status === 'stopped') return;
    expect(run?.status).toBe('done');
  }).toPass({ timeout: 10 * MINUTE, intervals: [5000] });
  const run = (await chapter(target, label)).autoRun;
  expect(run?.status, run?.error).toBe('done');
}

async function openAutoChapter(page: Page, label: string) {
  await button(page, label).click();
  await expect(button(page, label)).toBeVisible();
}

test.describe.configure({ mode: 'serial' });

test.describe('해피 패스', () => {
  test('소설 추가, 스타일 프롬프트 저장, 새로고침 후 유지', async ({
    page,
  }) => {
    // 요약(summary)은 지금 화면에 입력란이 없어 다루지 않는다(SetupPanel 미노출).
    await createNovel(page, novel);
    await openCharStep(page, '⓪-3 캐릭터 이미지');
    const style = main(page).getByPlaceholder(/cozy watercolor/);
    await style.fill(STYLE_PROMPT);
    await assertActive(page, novel);
    await style.blur();
    await expect
      .poll(async () => (await doc(novel)).stylePrompt)
      .toBe(STYLE_PROMPT);

    await reopenFresh(page, novel, 'tab=manual&step=char-info&sub=image');
    await expect(
      main(page).getByRole('heading', {
        name: `Manual Mode — ${novel.title}`,
      })
    ).toBeVisible();
    await expect(main(page).getByPlaceholder(/cozy watercolor/)).toHaveValue(
      STYLE_PROMPT
    );
    expect((await doc(novel)).title).toBe(novel.title);
  });

  test('캐릭터 등록, 정보·프롬프트 저장, 새로고침 후 유지', async ({
    page,
  }) => {
    await openNovel(page, novel, 'tab=manual');
    await addCharacters(page, novel, ['Pip', 'Mona']);
    await saveCharInfo(page, novel, 'Pip', 'Mona', CHARACTERS.Pip.info);
    await saveCharInfo(page, novel, 'Mona', 'Pip', CHARACTERS.Mona.info);
    await saveCharPrompt(page, novel, 'Pip', 'Mona', CHARACTERS.Pip.prompt);
    await saveCharPrompt(page, novel, 'Mona', 'Pip', CHARACTERS.Mona.prompt);

    for (const [name, expected] of Object.entries(CHARACTERS)) {
      await expect
        .poll(async () => {
          const c = (await doc(novel)).characters.find((x) => x.name === name);
          return { info: c?.info, prompt: c?.textPrompt };
        })
        .toEqual(expected);
    }

    await reopenFresh(page, novel, 'tab=manual&step=char-info&sub=info');
    await expect(main(page).getByText('정보 있음')).toHaveCount(2);
    await button(page, '⓪-2 캐릭터 프롬프트').click();
    await expect(main(page).getByText('생성 완료!')).toHaveCount(2);
  });

  test('캐릭터 이미지 파일 업로드, 새로고침 후 유지', async ({ page }) => {
    await openNovel(page, novel, 'tab=manual&step=char-info&sub=image');
    await main(page).locator('select').selectOption('Pip');
    await main(page).locator('select').selectOption('Mona');
    const chooser = page.waitForEvent('filechooser');
    await main(page).getByText('클릭해서 이미지 선택').click();
    await (await chooser).setFiles({
      name: 'e2e-mona.png',
      mimeType: 'image/png',
      buffer: TINY_PNG,
    });
    await assertActive(page, novel);
    await button(page, '이미지 저장').click();

    const imageUrl = async () =>
      (await doc(novel)).characters.find((c) => c.name === 'Mona')?.imageUrl;
    await expect
      .poll(imageUrl, { timeout: MINUTE })
      .toContain(`novels/${novel.id}/characters/`);
    markHasImages(novel.id as string);

    await reopenFresh(page, novel, 'tab=manual&step=char-info&sub=image');
    await expect(
      main(page).locator('option', { hasText: 'Mona ✓' })
    ).toHaveCount(1);
    await expectStoredImage(page, (await imageUrl()) as string);
  });

  test('챕터 업로드, DQ 저장, 구도 모두 저장, 새로고침 후 유지', async ({
    page,
  }) => {
    await openNovel(page, novel, 'tab=manual&step=dq');
    await uploadSummary(page, novel, 'e2e-summary.txt', SUMMARY_FILE);
    await saveDQs(page, novel, 'Chapter 1', question('E2E kite'));
    await saveDQs(
      page,
      novel,
      'Chapter 2',
      blocks(question('E2E sail'), question('E2E paint'))
    );
    await saveCompositions(
      page,
      novel,
      'Chapter 1',
      'Chapter 2',
      composition('E2E-COMP-1')
    );
    // 질문 2개짜리 '저장'은 updateDQ가 연달아 일어난다 — 둘 다 남아야 한다.
    await saveCompositions(
      page,
      novel,
      'Chapter 2',
      'Chapter 1',
      blocks(composition('E2E-COMP-2A'), composition('E2E-COMP-2B'))
    );

    await expect
      .poll(async () =>
        (await doc(novel)).parts.map((p) => ({
          label: p.label,
          comps: p.discussionQuestions.map(
            (d) => d.compositionPrompt.match(/E2E-COMP-\w+/)?.[0]
          ),
        }))
      )
      .toEqual([
        { label: 'Chapter 1', comps: ['E2E-COMP-1'] },
        { label: 'Chapter 2', comps: ['E2E-COMP-2A', 'E2E-COMP-2B'] },
      ]);

    await reopenFresh(page, novel, 'tab=manual&step=dq');
    await expect(chapterChip(page, 'Chapter 1')).toContainText('DQ 1개');
    await expect(chapterChip(page, 'Chapter 2')).toContainText('DQ 2개');
    await button(page, '③ 장면 생성').click();
    const selects = main(page).locator('select');
    await selects.nth(0).selectOption({ label: 'Chapter 2' });
    await selects.nth(1).selectOption({ index: 2 });
    await expect(
      main(page).getByPlaceholder(/구도 프롬프트 \(②에서/)
    ).toHaveValue(/E2E-COMP-2B/);
  });

  test('캐릭터 정보·프롬프트 AI 자동 생성', { tag: '@ai' }, async ({
    page,
  }) => {
    test.setTimeout(5 * MINUTE);
    await openNovel(page, novel, 'tab=manual');
    await addCharacters(page, novel, ['Rex']);
    await button(page, '⓪-2 캐릭터 프롬프트').click();
    await selectOnly(page, novel, 'Rex');
    await assertActive(page, novel);
    await button(page, '정보+프롬프트 자동 생성').click();
    const row = charRow(page, 'Rex');
    await expect(row).toContainText(/생성 완료!|Error/, {
      timeout: 4 * MINUTE,
    });
    await expect(row).toContainText('생성 완료!');
    await expect
      .poll(async () => {
        const rex = (await doc(novel)).characters.find((c) => c.name === 'Rex');
        return Boolean(rex?.info && rex.textPrompt);
      })
      .toBe(true);
  });

  test('캐릭터 이미지 AI 생성, 새로고침 후 유지', { tag: '@ai' }, async ({
    page,
  }) => {
    test.setTimeout(8 * MINUTE);
    await openNovel(page, novel, 'tab=manual&step=char-info&sub=image');
    await selectOnly(page, novel, 'Pip');
    await assertActive(page, novel);
    await button(page, '자동 생성 + 다운로드').click();
    const row = charRow(page, 'Pip');
    await expect(row).toContainText(/생성 완료!|Error/, {
      timeout: 6 * MINUTE,
    });
    await expect(row).toContainText('생성 완료!');

    const pip = async () =>
      (await doc(novel)).characters.find((c) => c.name === 'Pip');
    // imageGenerated 저장이 imageUrl을 지우면 안 된다.
    await expect
      .poll(async () => {
        const c = await pip();
        return Boolean(c?.imageUrl && c.imageGenerated);
      })
      .toBe(true);
    markHasImages(novel.id as string);

    await reopenFresh(page, novel, 'tab=manual&step=char-info&sub=image');
    await expect(
      main(page).locator('option', { hasText: 'Pip ✓' })
    ).toHaveCount(1);
    await expect(charRow(page, 'Pip')).toContainText('생성 완료!');
    await expectStoredImage(page, (await pip())?.imageUrl as string);
  });

  test('Auto Mode 장면 생성 중 다른 탭에서 캐릭터 수정 — 둘 다 남는다', {
    tag: '@ai',
  }, async ({ page, context }) => {
    test.setTimeout(15 * MINUTE);
    // 질문 1개의 장면 3장만 만든다(텍스트 AI 호출 없음).
    await openNovel(page, novel, 'tab=work');
    await openAutoChapter(page, 'Chapter 1');
    await assertActive(page, novel);
    await button(page, /빠진 이미지 이어서 생성 \(3장\)/).click();
    await expect(button(page, '중지')).toBeVisible({ timeout: MINUTE });

    const second = await context.newPage();
    await openNovel(second, novel, 'tab=manual&step=char-info&sub=info');
    const edited = 'A careful child who now carries a yellow notebook.';
    await saveCharInfo(second, novel, 'Mona', 'Pip', edited);
    expect(
      (await chapter(novel, 'Chapter 1')).autoRun?.status,
      '수정 저장 시점에 자동 생성이 아직 돌고 있어야 동시성 확인이 된다'
    ).toBe('running');
    await second.close();

    await waitForAutoRun(novel, 'Chapter 1');
    const images = (await chapter(novel, 'Chapter 1')).discussionQuestions[0]
      .sceneImages;
    for (const slot of SLOTS) {
      expect(images?.[slot]?.error).toBeUndefined();
      expect(images?.[slot]?.url).toContain('/api/scene-image?path=');
    }
    markHasImages(novel.id as string);
    const chars = (await doc(novel)).characters;
    expect(chars.find((c) => c.name === 'Mona')?.info).toBe(edited);
    expect(chars.find((c) => c.name === 'Pip')?.imageUrl).toBeTruthy();

    for (const alt of SLOT_ALTS) {
      await expectImageLoaded(
        main(page).getByRole('img', { name: alt, exact: true })
      );
    }
    await reopenFresh(page, novel, 'tab=work');
    await openAutoChapter(page, 'Chapter 1');
    for (const alt of SLOT_ALTS) {
      await expectImageLoaded(
        main(page).getByRole('img', { name: alt, exact: true })
      );
    }
  });

  test('장면 1장 재생성 중 같은 질문의 구도 수정 — 둘 다 남는다', {
    tag: '@ai',
  }, async ({ page, context }) => {
    test.setTimeout(10 * MINUTE);
    await openNovel(page, novel, 'tab=work');
    await openAutoChapter(page, 'Chapter 1');
    const dq = async () =>
      (await chapter(novel, 'Chapter 1')).discussionQuestions[0];
    const before = (await dq()).sceneImages;
    await assertActive(page, novel);
    await button(page, '본문 사진 크게 보기').first().click();
    const dialog = page.getByRole('dialog', { name: 'Q1 · 본문' });
    await dialog.getByText('프롬프트로 처음부터 다시 만들기').click();
    await dialog
      .getByRole('button', { name: '이 프롬프트로 다시 만들기' })
      .click();
    await dialog.getByRole('button', { name: '닫기' }).click();

    const second = await context.newPage();
    await openNovel(second, novel, 'tab=manual&step=composition');
    await saveCompositions(
      second,
      novel,
      'Chapter 1',
      'Chapter 2',
      composition('E2E-COMP-EDITED')
    );
    await second.close();

    await expect
      .poll(
        async () => {
          const image = (await dq()).sceneImages?.main;
          return Boolean(image?.requestId && (image.url || image.error));
        },
        { timeout: 8 * MINUTE, intervals: [5000] }
      )
      .toBe(true);
    const after = await dq();
    expect(after.sceneImages?.main?.error).toBeUndefined();
    expect(after.sceneImages?.main?.url).not.toBe(before?.main?.url);
    expect(after.sceneImages?.optionA?.url).toBe(before?.optionA?.url);
    expect(after.sceneImages?.optionB?.url).toBe(before?.optionB?.url);
    expect(after.compositionPrompt).toContain('E2E-COMP-EDITED');
    await expectImageLoaded(
      main(page).getByRole('img', { name: '본문', exact: true })
    );
  });

  // 질문 수를 화면에서 고를 수 없어(템플릿이 정함, 기본 2~3개 → 장면 6~9장) 비용이
  // 크다. E2E_AI_FULL=1일 때만 돌린다.
  test('Auto Mode 전체 다시 생성 (DQ+구도+장면)', { tag: '@ai' }, async ({
    page,
  }) => {
    test.skip(process.env.E2E_AI_FULL !== '1', 'E2E_AI_FULL=1일 때만 실행');
    test.setTimeout(20 * MINUTE);
    await openNovel(page, novel, 'tab=work');
    await openAutoChapter(page, 'Chapter 2');
    await assertActive(page, novel);
    await button(page, '전체 다시 생성').click();
    await expect(button(page, '중지')).toBeVisible({ timeout: MINUTE });
    await waitForAutoRun(novel, 'Chapter 2');
    const questions = (await chapter(novel, 'Chapter 2')).discussionQuestions;
    expect(questions.length).toBeGreaterThan(0);
    for (const q of questions) {
      for (const slot of SLOTS) {
        expect(q.sceneImages?.[slot]?.error).toBeUndefined();
        expect(q.sceneImages?.[slot]?.url).toBeTruthy();
      }
    }
    markHasImages(novel.id as string);
  });

  test('소설 삭제: 취소하면 남고, 확인하면 지워진다', async ({ page }) => {
    await openNovel(page, novel, 'tab=manual');
    const row = sidebarRow(page, novel);
    const trash = row.locator('button');
    await expect(trash).toHaveCount(1);
    const modal = page.getByRole('alertdialog', { name: '소설 삭제' });

    await trash.click();
    await expect(modal).toContainText(novel.title);
    await modal.getByRole('button', { name: '취소' }).click();
    await expect(modal).toBeHidden();
    expect(await readNovel(novel.id as string)).not.toBeNull();

    await trash.click();
    await expect(modal).toContainText(novel.title);
    await assertActive(page, novel);
    await modal.getByRole('button', { name: '삭제', exact: true }).click();
    await expect.poll(() => readNovel(novel.id as string)).toBeNull();
    await expect(row).toHaveCount(0);
    // 삭제 뒤에는 앱이 다른 소설을 선택하므로 더 조작하지 않는다.
    await page.close();
  });
});
