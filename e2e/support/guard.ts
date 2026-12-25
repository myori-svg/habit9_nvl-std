// 브라우저에서 나가는 쓰기를 네트워크 단에서 검사하는 안전장치. 이번 실행의 테스트
// 소설이 아닌 대상에 쓰는 요청은 서버에 닿기 전에 끊고 테스트를 실패시킨다.
import type { BrowserContext, Route } from '@playwright/test';
import { recordNovel } from './cleanup.ts';
import { BASE_URL, TITLE_PREFIX, UUID_PATTERN } from './env.ts';

export interface TestNovel {
  title: string;
  // 앱이 만든 id. 생성 쓰기 요청이 나가는 순간 채워진다.
  id: string | null;
}

export function newTestNovel(label: string): TestNovel {
  const suffix = Math.random().toString(36).slice(2, 6);
  return {
    title: `${TITLE_PREFIX} ${new Date().toISOString()} ${label} ${suffix}`,
    id: null,
  };
}

export interface Guard {
  violations: string[];
  goOffline(): Promise<void>;
  goOnline(): Promise<void>;
}

const DOCUMENT_NAME =
  /projects\/[^/"\\]+\/databases\/[^/"\\]+\/documents\/([^"\\]+)/g;
const READ_ONLY_PATH = /\/Listen\/|:batchGet$|:runQuery$|:runAggregationQuery$/;
// DB에 쓰지 않는 POST 라우트.
const NO_WRITE_APIS = new Set([
  '/api/parse-summary',
  '/api/generate-character-image',
  '/api/generate-character-info',
  '/api/generate-character-prompt',
]);
// 본문의 novelId 소설에 서버가 쓰는 라우트.
const NOVEL_WRITE_APIS = new Set(['/api/auto-run', '/api/generate-scene']);

export async function installGuard(
  context: BrowserContext,
  novel: TestNovel
): Promise<Guard> {
  const violations: string[] = [];
  let offline = false;

  const block = async (route: Route, reason: string) => {
    violations.push(reason);
    console.error(`[e2e guard] 차단: ${reason}`);
    await route.abort('blockedbyclient');
  };
  const pass = async (route: Route) => {
    if (offline) await route.abort('internetdisconnected');
    else await route.fallback();
  };

  const appOrigin = new URL(BASE_URL).origin;

  await context.route(
    (url) => url.hostname === 'firestore.googleapis.com',
    async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (
        request.method() === 'GET' ||
        request.method() === 'OPTIONS' ||
        READ_ONLY_PATH.test(url.pathname)
      ) {
        return pass(route);
      }
      const raw = request.postData();
      if (raw === null) {
        // SDK가 채널을 닫으며 보내는 본문 없는 요청은 아무것도 쓰지 않는다.
        if (
          url.pathname.endsWith('/Write/channel') &&
          url.searchParams.get('TYPE') === 'terminate'
        ) {
          return pass(route);
        }
        return block(route, '본문을 읽을 수 없는 쓰기 요청');
      }
      const body = url.pathname.includes('/channel')
        ? [...new URLSearchParams(raw).values()].join('\n')
        : raw;
      const names = [...body.matchAll(DOCUMENT_NAME)].map((m) => m[1]);
      if (names.length === 0) {
        if (/"(update|delete|transform)"\s*:/.test(body)) {
          return block(route, '대상을 알 수 없는 쓰기 요청');
        }
        return pass(route);
      }
      for (const name of names) {
        const [collection, id, ...rest] = name.split('/');
        const isNovelDoc =
          collection === 'novels' && rest.length === 0 && Boolean(id);
        if (
          isNovelDoc &&
          novel.id === null &&
          UUID_PATTERN.test(id) &&
          body.includes(novel.title)
        ) {
          novel.id = id;
          recordNovel({
            id,
            title: novel.title,
            runId: process.env.E2E_RUN_ID ?? 'manual',
            baseURL: BASE_URL,
          });
        }
        if (!isNovelDoc || id !== novel.id) {
          return block(route, `테스트 소설 밖 쓰기 (${collection})`);
        }
      }
      return pass(route);
    }
  );

  await context.route(
    (url) => url.origin === appOrigin && url.pathname.startsWith('/api/'),
    async (route) => {
      const request = route.request();
      if (request.method() === 'GET') return pass(route);
      const { pathname } = new URL(request.url());
      if (NO_WRITE_APIS.has(pathname)) return pass(route);
      if (NOVEL_WRITE_APIS.has(pathname)) {
        const data = request.postDataJSON() as { novelId?: string };
        if (novel.id && data?.novelId === novel.id) return pass(route);
        return block(route, `${pathname}: 테스트 소설이 아닌 novelId`);
      }
      if (pathname === '/api/blob-upload') {
        const data = request.postDataJSON() as {
          payload?: { pathname?: string };
        };
        if (
          novel.id &&
          data?.payload?.pathname?.startsWith(`novels/${novel.id}/`)
        ) {
          return pass(route);
        }
        return block(route, '테스트 소설 밖 경로로의 업로드');
      }
      return block(route, `허용하지 않은 API 호출 ${pathname}`);
    }
  );

  // 앱이 E2E_BASE_URL과 다른 주소로 옮겨 갔으면(리다이렉트) 아래 검사를 비껴가므로
  // 어떤 쓰기도 내보내지 않는다. 나중에 등록한 route가 먼저 실행된다.
  await context.route('**/*', async (route) => {
    const request = route.request();
    if (['GET', 'HEAD', 'OPTIONS'].includes(request.method())) {
      return route.fallback();
    }
    const origin = new URL(request.frame().url()).origin;
    if (origin === appOrigin) return route.fallback();
    return block(route, `E2E_BASE_URL이 아닌 화면(${origin})에서의 쓰기`);
  });

  return {
    violations,
    async goOffline() {
      offline = true;
      await context.setOffline(true);
    },
    async goOnline() {
      offline = false;
      await context.setOffline(false);
    },
  };
}
