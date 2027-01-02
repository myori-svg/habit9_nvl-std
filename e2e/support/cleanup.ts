// 테스트 소설의 기록(.state)과 정리. 기록한 id의 문서와 `novels/<id>/` 아래
// Blob만 지운다.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { del, list } from '@vercel/blob';
import { assertNovelId, ROOT, STATE_DIR, TITLE_PREFIX } from './env.ts';
import { deleteTestNovelDoc, readNovel } from './firestore-rest.ts';

export interface StateEntry {
  id: string;
  title: string;
  runId: string;
  baseURL: string;
  // 이미지를 만든 것을 확인한 소설. Blob이 하나도 안 보이면 토큰이 다른 저장소를
  // 가리키는 것이므로 기록을 남긴다.
  hasImages?: boolean;
}

function stateFile(id: string): string {
  return join(STATE_DIR, `${assertNovelId(id)}.json`);
}

export function recordNovel(entry: StateEntry): void {
  mkdirSync(STATE_DIR, { recursive: true });
  writeFileSync(stateFile(entry.id), `${JSON.stringify(entry, null, 2)}\n`);
}

export function readState(): StateEntry[] {
  if (!existsSync(STATE_DIR)) return [];
  return readdirSync(STATE_DIR)
    .filter((name) => name.endsWith('.json'))
    .map(
      (name) =>
        JSON.parse(readFileSync(join(STATE_DIR, name), 'utf8')) as StateEntry
    );
}

export function markHasImages(id: string): void {
  const entry = readState().find((e) => e.id === id);
  if (entry) recordNovel({ ...entry, hasImages: true });
}

function blobToken(): string | undefined {
  if (process.env.BLOB_READ_WRITE_TOKEN) {
    return process.env.BLOB_READ_WRITE_TOKEN;
  }
  for (const name of ['.env.local', '.env']) {
    const path = join(ROOT, name);
    if (!existsSync(path)) continue;
    const token = parseEnv(readFileSync(path, 'utf8')).BLOB_READ_WRITE_TOKEN;
    if (token) return token;
  }
  return undefined;
}

async function deleteBlobs(novelId: string, token: string): Promise<number> {
  const prefix = `novels/${assertNovelId(novelId)}/`;
  const urls: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await list({ prefix, cursor, token });
    for (const blob of page.blobs) {
      if (blob.pathname.startsWith(prefix)) urls.push(blob.url);
    }
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);
  if (urls.length > 0) await del(urls, { token });
  return urls.length;
}

export interface CleanupResult {
  // false면 .state 기록을 남겨 둔다(나중에 `e2e:cleanup -- --delete`).
  complete: boolean;
  notes: string[];
}

export async function cleanupNovel(novelId: string): Promise<CleanupResult> {
  const id = assertNovelId(novelId);
  const entry = readState().find((e) => e.id === id);
  const novel = await readNovel(id);
  if (novel && !String(novel.title).startsWith(TITLE_PREFIX)) {
    throw new Error(`[e2e] 테스트 소설이 아니라 정리를 거부합니다: ${id}`);
  }
  const notes: string[] = [];
  let complete = true;
  const stillRunning = (novel?.parts ?? []).some(
    (p) => p.autoRun?.status === 'running'
  );

  await deleteTestNovelDoc(id);
  notes.push(novel ? '문서 삭제 확인' : '문서 없음');

  const token = blobToken();
  if (!token) {
    complete = false;
    notes.push('BLOB_READ_WRITE_TOKEN이 없어 Blob 정리를 건너뜀');
  } else {
    const count = await deleteBlobs(id, token);
    notes.push(`Blob ${count}개 삭제`);
    if (count === 0 && entry?.hasImages) {
      complete = false;
      notes.push(
        '이미지를 만들었는데 Blob이 안 보임 — 대상 배포의 저장소 토큰인지 확인'
      );
    }
  }
  if (stillRunning) {
    complete = false;
    notes.push(
      '자동 생성이 돌던 중 — 늦게 올라온 파일이 있을 수 있어 몇 분 뒤 다시 정리'
    );
  }
  if (complete) rmSync(stateFile(id), { force: true });
  return { complete, notes };
}
