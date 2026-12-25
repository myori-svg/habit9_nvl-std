// e2e 공용 상수. Playwright와 `node e2e/cleanup.ts`가 함께 쓰므로 __dirname /
// import.meta 없이 저장소 루트(process.cwd()) 기준으로 잡는다.
import { join } from 'node:path';

export const ROOT = process.cwd();
export const STATE_DIR = join(ROOT, 'e2e', '.state');
export const TITLE_PREFIX = '[E2E TEST]';
export const BASE_URL = process.env.E2E_BASE_URL || 'http://localhost:3000';

export const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// 삭제·접두사 조립에 쓰기 전에 항상 거친다. 빈 값이면 `novels/` 전체를 가리키게
// 되므로 앱이 만드는 UUID 형식만 통과시킨다.
export function assertNovelId(id: unknown): string {
  if (typeof id !== 'string' || !UUID_PATTERN.test(id)) {
    throw new Error('[e2e] 소설 id 형식이 올바르지 않아 중단합니다');
  }
  return id;
}
