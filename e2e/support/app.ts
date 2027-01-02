// 화면 조작 헬퍼. 저장하는 동작은 직전에 assertActive로 "지금 선택된 소설 =
// 테스트 소설"을 확인한다.
import { expect, type Locator, type Page } from '@playwright/test';
import { BASE_URL } from './env.ts';
import { readNovel, type StoredNovel } from './firestore-rest.ts';
import type { TestNovel } from './guard.ts';

export function main(page: Page): Locator {
  return page.getByRole('main');
}

export function button(page: Page, name: string | RegExp): Locator {
  return main(page).getByRole('button', { name, exact: true });
}

export function sidebarRow(page: Page, novel: TestNovel): Locator {
  return page
    .locator('aside div[role="button"]')
    .filter({ has: page.getByText(novel.title, { exact: true }) });
}

function activeNovelId(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const raw = localStorage.getItem('novel-studio-v2');
    return raw ? (JSON.parse(raw).state?.activeNovelId ?? null) : null;
  });
}

export async function assertActive(
  page: Page,
  novel: TestNovel
): Promise<void> {
  if (!novel.id) throw new Error('[e2e] 테스트 소설 id가 없어 중단합니다');
  await expect(sidebarRow(page, novel)).toHaveCount(1);
  await expect
    .poll(() => activeNovelId(page), {
      message: '선택된 소설이 테스트 소설이 아니면 저장하지 않습니다',
    })
    .toBe(novel.id);
}

export async function doc(novel: TestNovel): Promise<StoredNovel> {
  if (!novel.id) throw new Error('[e2e] 테스트 소설 id가 없습니다');
  const data = await readNovel(novel.id);
  if (!data) throw new Error(`[e2e] 테스트 소설 문서가 없습니다: ${novel.id}`);
  return data;
}

// 리다이렉트로 다른 주소에 있으면 아무것도 하기 전에 멈춘다.
function assertAppOrigin(page: Page) {
  const actual = new URL(page.url()).origin;
  const expected = new URL(BASE_URL).origin;
  if (actual !== expected) {
    throw new Error(
      `[e2e] 앱 주소가 E2E_BASE_URL과 다릅니다: ${actual} (기대 ${expected})`
    );
  }
}

export async function createNovel(page: Page, novel: TestNovel) {
  await page.goto('/?tab=manual');
  assertAppOrigin(page);
  const input = page.getByPlaceholder('Novel title…');
  const plus = page
    .locator('aside')
    .getByText('Projects', { exact: true })
    .locator('..')
    .getByRole('button');
  // 하이드레이션 전의 클릭은 무시되므로 입력칸이 열릴 때까지 다시 누른다.
  await expect(async () => {
    if (!(await input.isVisible())) await plus.click();
    await expect(input).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 60_000 });
  await input.fill(novel.title);
  await page
    .locator('aside')
    .getByRole('button', { name: 'Add', exact: true })
    .click();
  await expect(sidebarRow(page, novel)).toHaveCount(1);
  // id가 안 잡히면 안전장치가 쓰기 요청을 못 읽는 것이므로 여기서 멈춘다.
  await expect
    .poll(() => novel.id, { message: '안전장치가 생성 쓰기를 못 봤습니다' })
    .not.toBeNull();
  await assertActive(page, novel);
  await expect
    .poll(async () => (await readNovel(novel.id as string))?.title)
    .toBe(novel.title);
}

export async function openNovel(page: Page, novel: TestNovel, query: string) {
  if (!novel.id) throw new Error('[e2e] 테스트 소설 id가 없습니다');
  await page.goto(`/?${query}`);
  assertAppOrigin(page);
  const row = sidebarRow(page, novel);
  await expect(row).toHaveCount(1, { timeout: 60_000 });
  await row.getByText(novel.title, { exact: true }).click();
  await assertActive(page, novel);
}

// 브라우저 캐시(localStorage)를 비우고 다시 연다 — 보이는 값이 서버에서 온 값임을
// 확인하기 위해.
export async function reopenFresh(page: Page, novel: TestNovel, query: string) {
  // 떠나는 화면이 캐시를 다시 써 넣지 못하게, 새 문서가 뜰 때 앱보다 먼저 비운다.
  await page.evaluate(() => sessionStorage.setItem('e2e-clear', '1'));
  await page.addInitScript(() => {
    if (sessionStorage.getItem('e2e-clear')) {
      sessionStorage.removeItem('e2e-clear');
      localStorage.clear();
    }
  });
  await openNovel(page, novel, query);
}

export async function openCharStep(
  page: Page,
  sub:
    | '⓪-0 캐릭터 목록 추출'
    | '⓪-1 캐릭터 정보'
    | '⓪-2 캐릭터 프롬프트'
    | '⓪-3 캐릭터 이미지'
) {
  await button(page, '⓪ 캐릭터 관리').click();
  await button(page, sub).click();
}

export async function addCharacters(
  page: Page,
  novel: TestNovel,
  names: string[]
) {
  await openCharStep(page, '⓪-0 캐릭터 목록 추출');
  await main(page)
    .getByPlaceholder(/캐릭터 이름을 한 줄에 하나씩/)
    .fill(names.join('\n'));
  await assertActive(page, novel);
  await button(page, '새 캐릭터 저장').click();
  await expect
    .poll(async () => (await doc(novel)).characters.map((c) => c.name))
    .toEqual(expect.arrayContaining(names));
}

// 목록 선택칸에서 대상을 명시적으로 고른다(다른 항목을 거쳐 change가 반드시
// 일어나게). 고르지 않으면 첫 항목이 적용된다.
export async function pick(select: Locator, label: string, other: string) {
  await select.selectOption({ label: other });
  await select.selectOption({ label });
}

export async function fillCharInfo(
  page: Page,
  name: string,
  other: string,
  info: string
): Promise<Locator> {
  await openCharStep(page, '⓪-1 캐릭터 정보');
  await pick(main(page).locator('select'), name, other);
  const box = main(page).getByPlaceholder(
    'ChatGPT에서 생성된 캐릭터 정보를 붙여넣기'
  );
  await box.fill(info);
  return box;
}

export async function saveCharInfo(
  page: Page,
  novel: TestNovel,
  name: string,
  other: string,
  info: string
) {
  const box = await fillCharInfo(page, name, other, info);
  await assertActive(page, novel);
  await button(page, '저장').click();
  // 저장에 성공하면 입력칸이 비워진다.
  await expect(box).toHaveValue('');
}

export async function saveCharPrompt(
  page: Page,
  novel: TestNovel,
  name: string,
  other: string,
  prompt: string
) {
  await openCharStep(page, '⓪-2 캐릭터 프롬프트');
  await pick(main(page).locator('select'), name, other);
  const box = main(page).getByPlaceholder(
    'ChatGPT에서 생성된 캐릭터 프롬프트를 붙여넣기'
  );
  await box.fill(prompt);
  await assertActive(page, novel);
  await button(page, '저장').click();
  await expect(box).toHaveValue('');
}

// 자동 생성 목록에서 캐릭터 한 명의 줄(체크박스 + 이름 + 상태).
export function charRow(page: Page, name: string): Locator {
  return main(page)
    .locator('div')
    .filter({ has: page.locator('input[type="checkbox"]') })
    .filter({ has: page.getByText(name, { exact: true }) })
    .last();
}

export async function selectOnly(
  page: Page,
  novel: TestNovel,
  target: string
): Promise<void> {
  for (const { name } of (await doc(novel)).characters) {
    await charRow(page, name)
      .getByRole('checkbox')
      .setChecked(name === target);
  }
  await expect(main(page).getByText('(1명 선택됨)')).toBeVisible();
}

export async function uploadSummary(
  page: Page,
  novel: TestNovel,
  fileName: string,
  text: string
) {
  await button(page, '① DQ 생성').click();
  const chooser = page.waitForEvent('filechooser');
  await assertActive(page, novel);
  await button(page, '서머리 파일 업로드 (.docx / .txt)').click();
  await (await chooser).setFiles({
    name: fileName,
    mimeType: 'text/plain',
    buffer: Buffer.from(text, 'utf8'),
  });
  await expect(main(page).getByText(fileName)).toBeVisible();
  await expect
    .poll(async () =>
      (await doc(novel)).parts.some((p) => p.sourceFileName === fileName)
    )
    .toBe(true);
}

export function chapterChip(page: Page, label: string): Locator {
  return main(page)
    .locator('div')
    .filter({ hasText: new RegExp(`^${label}(DQ \\d+개)?$`) })
    .last();
}

export async function saveDQs(
  page: Page,
  novel: TestNovel,
  label: string,
  raw: string
) {
  await button(page, '① DQ 생성').click();
  await chapterChip(page, label).click();
  const box = main(page).getByPlaceholder('ChatGPT 결과 붙여넣기');
  await box.fill(raw);
  await assertActive(page, novel);
  await button(page, '저장').click();
  await expect(box).toHaveValue('');
  await chapterChip(page, label).click(); // 선택 해제
}

export async function saveCompositions(
  page: Page,
  novel: TestNovel,
  label: string,
  other: string,
  raw: string
) {
  await button(page, '② 구도 프롬프트').click();
  await pick(main(page).locator('select'), label, other);
  const box = main(page).getByPlaceholder(/ChatGPT 결과 전체 붙여넣기/);
  await box.fill(raw);
  await assertActive(page, novel);
  await button(page, '저장').click();
  await expect(box).toHaveValue('');
}

export async function chapter(novel: TestNovel, label: string) {
  const part = (await doc(novel)).parts.find((p) => p.label === label);
  if (!part) throw new Error(`[e2e] 챕터가 없습니다: ${label}`);
  return part;
}

export async function expectImageLoaded(image: Locator) {
  await expect(image).toBeVisible();
  await expect
    .poll(() => image.evaluate((el) => (el as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0);
}

// 저장된 캐릭터 이미지를 앱의 읽기 라우트로 받아 본다.
export async function expectStoredImage(page: Page, imageUrl: string) {
  const path = new URL(imageUrl).pathname.slice(1);
  const res = await page.request.get(
    `/api/character-image?path=${encodeURIComponent(path)}`
  );
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toMatch(/^image\//);
}
