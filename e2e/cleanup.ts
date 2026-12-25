// 남은 [E2E TEST] 소설 확인·삭제. 기본은 목록만 보여주고, --delete를 줘야 지운다.
import { cleanupNovel, readState } from './support/cleanup.ts';
import { listTestNovels } from './support/firestore-rest.ts';

async function run(remove: boolean) {
  const found = new Map<string, string>();
  for (const { id, title } of await listTestNovels()) found.set(id, title);
  for (const { id, title } of readState()) {
    if (!found.has(id)) found.set(id, `${title} (문서는 없고 기록만 남음)`);
  }
  if (found.size === 0) {
    console.log('남은 테스트 소설이 없습니다.');
    return;
  }
  for (const [id, title] of found) console.log(`${id}  ${title}`);
  if (!remove) {
    console.log(
      `\n${found.size}건. 지우려면: yarn e2e:cleanup -- --delete (실행 중인 e2e가 없을 때)`
    );
    return;
  }
  for (const id of found.keys()) {
    try {
      const { notes } = await cleanupNovel(id);
      console.log(`${id}: ${notes.join(', ')}`);
    } catch (e) {
      console.error(`${id} 실패: ${(e as Error).message}`);
      process.exitCode = 1;
    }
  }
}

run(process.argv.includes('--delete')).catch((e) => {
  console.error((e as Error).message);
  process.exitCode = 1;
});
