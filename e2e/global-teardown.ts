// 실패·중단과 상관없이 이번 실행이 만든 테스트 소설을 지운다.
import { cleanupNovel, readState } from './support/cleanup.ts';

export default async function globalTeardown() {
  const mine = readState().filter((e) => e.runId === process.env.E2E_RUN_ID);
  const failed: string[] = [];
  for (const { id } of mine) {
    try {
      const { complete, notes } = await cleanupNovel(id);
      console.log(`[e2e 정리] ${id}: ${notes.join(', ')}`);
      if (!complete) {
        console.warn(
          `[e2e 정리] ${id}: 남은 것이 있습니다. yarn e2e:cleanup -- --delete`
        );
      }
    } catch (e) {
      console.error(`[e2e 정리] ${id} 실패: ${(e as Error).message}`);
      failed.push(id);
    }
  }
  if (failed.length > 0) {
    throw new Error(`테스트 소설 정리 실패: ${failed.join(', ')}`);
  }
}
