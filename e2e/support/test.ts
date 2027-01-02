import { test as base, expect } from '@playwright/test';
import { type Guard, installGuard, type TestNovel } from './guard.ts';

// spec 파일마다 자기 테스트 소설을 정하고, 모든 context에 안전장치를 건다.
export function guardedTest(novel: TestNovel) {
  return base.extend<{ guard: Guard }>({
    guard: [
      async ({ context }, use) => {
        const guard = await installGuard(context, novel);
        await use(guard);
        expect(guard.violations, '테스트 소설 밖 쓰기 시도').toEqual([]);
      },
      { auto: true },
    ],
  });
}
