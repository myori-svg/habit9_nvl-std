// 테스트 검증·정리용 Firestore REST 접근. 문서는 id로만 읽고, 목록 조회는 제목이
// [E2E TEST]로 시작하는 것만 가져온다(다른 소설 내용은 내려받지 않는다).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Novel } from '../../types/index.ts';
import { assertNovelId, ROOT, TITLE_PREFIX } from './env.ts';

export type StoredNovel = Novel & { updatedAt?: string };

type Fields = Record<string, unknown>;

// lib/firebase.ts의 공개 웹 설정을 그대로 읽는다(값은 출력하지 않는다).
function config(): { apiKey: string; projectId: string } {
  const source = readFileSync(join(ROOT, 'lib', 'firebase.ts'), 'utf8');
  const apiKey = source.match(/apiKey:\s*'([^']+)'/)?.[1];
  const projectId = source.match(/projectId:\s*'([^']+)'/)?.[1];
  if (!apiKey || !projectId) {
    throw new Error('[e2e] lib/firebase.ts에서 설정을 읽지 못했습니다');
  }
  return { apiKey, projectId };
}

// 키는 URL이 아니라 헤더로 보낸다 — 오류 메시지·로그에 남지 않게.
async function call(
  suffix: string,
  init: { method?: string; body?: string } = {}
): Promise<Response> {
  const { apiKey, projectId } = config();
  return fetch(
    `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents${suffix}`,
    {
      ...init,
      headers: {
        'x-goog-api-key': apiKey,
        'content-type': 'application/json',
      },
    }
  );
}

function decodeValue(value: Fields): unknown {
  if ('stringValue' in value) return value.stringValue;
  if ('booleanValue' in value) return value.booleanValue;
  if ('integerValue' in value) return Number(value.integerValue);
  if ('doubleValue' in value) return value.doubleValue;
  if ('timestampValue' in value) return value.timestampValue;
  if ('arrayValue' in value) {
    const array = value.arrayValue as { values?: Fields[] };
    return (array.values ?? []).map(decodeValue);
  }
  if ('mapValue' in value) {
    const map = value.mapValue as { fields?: Record<string, Fields> };
    return decodeFields(map.fields ?? {});
  }
  return null;
}

function decodeFields(fields: Record<string, Fields>): Fields {
  return Object.fromEntries(
    Object.entries(fields).map(([k, v]) => [k, decodeValue(v)])
  );
}

export async function readNovel(novelId: string): Promise<StoredNovel | null> {
  const res = await call(`/novels/${assertNovelId(novelId)}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`[e2e] Firestore 읽기 실패: HTTP ${res.status}`);
  const body = (await res.json()) as { fields?: Record<string, Fields> };
  return decodeFields(body.fields ?? {}) as unknown as StoredNovel;
}

export async function listTestNovels(): Promise<
  { id: string; title: string }[]
> {
  const bound = (op: string, value: string) => ({
    fieldFilter: {
      field: { fieldPath: 'title' },
      op,
      value: { stringValue: value },
    },
  });
  const res = await call(':runQuery', {
    method: 'POST',
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: 'novels' }],
        select: { fields: [{ fieldPath: 'title' }] },
        where: {
          compositeFilter: {
            op: 'AND',
            filters: [
              bound('GREATER_THAN_OR_EQUAL', TITLE_PREFIX),
              bound('LESS_THAN', `${TITLE_PREFIX}\uf8ff`),
            ],
          },
        },
      },
    }),
  });
  if (!res.ok) throw new Error(`[e2e] Firestore 조회 실패: HTTP ${res.status}`);
  const rows = (await res.json()) as {
    document?: { name: string; fields?: Record<string, Fields> };
  }[];
  return rows.flatMap(({ document }) => {
    if (!document) return [];
    const title = String(decodeFields(document.fields ?? {}).title ?? '');
    const id = document.name.split('/').pop() ?? '';
    return title.startsWith(TITLE_PREFIX) ? [{ id, title }] : [];
  });
}

// 삭제 직전에 다시 읽어 제목이 테스트 소설일 때만 지우고, 없어졌는지 확인한다.
export async function deleteTestNovelDoc(novelId: string): Promise<void> {
  const novel = await readNovel(novelId);
  if (!novel) return;
  if (!String(novel.title).startsWith(TITLE_PREFIX)) {
    throw new Error(`[e2e] 테스트 소설이 아니라 삭제를 거부합니다: ${novelId}`);
  }
  const res = await call(`/novels/${assertNovelId(novelId)}`, {
    method: 'DELETE',
  });
  if (!res.ok) throw new Error(`[e2e] Firestore 삭제 실패: HTTP ${res.status}`);
  if (await readNovel(novelId)) {
    throw new Error(`[e2e] 삭제 후에도 문서가 남아 있습니다: ${novelId}`);
  }
}
