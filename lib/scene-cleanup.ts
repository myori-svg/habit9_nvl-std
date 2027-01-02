// 고아 장면 이미지 정리의 판단 (SA-06 S3-6). SDK·Blob 호출은 라우트가 하고, 여기서는
// 참조 경로를 모으고 지울 후보를 정하기만 한다.
//
// 원칙: 참조를 다 모으지 못했으면 아무것도 지우지 않는다. 읽지 못하거나, 일부만
// 읽었거나, 동결·삭제 중인 소설이 하나라도 있으면 던진다.
import type { NovelPart, SceneSlot } from '../types/index';
import { parseScenePathFromUrl, SCENE_SLOTS } from './novel-convert.ts';
import { versionOf } from './novel-tx.ts';
import { readNovelV2, type V2Db } from './novel-v2.ts';
import {
  SCENE_IMAGE_PATH_PATTERN,
  sceneImagePath,
} from './scene-image-storage.ts';

// 2달 — 방금 생긴 고아 파일 보호용 유예
export const ORPHAN_GRACE_MS = 60 * 24 * 60 * 60 * 1000;

// 지울 후보가 전체 장면 파일의 이 비율을 넘으면 참조 수집이 잘못됐다고 보고 멈춘다.
// 지난 실행의 참조 수를 남기는 저장소가 없어서(새 컬렉션·규칙이 필요하다) 지금 있는
// 파일 수를 기준으로 한다. 참조를 많이 놓치면 후보 비율로 드러난다. 실제 고아가 이보다
// 많으면 계속 거부하므로 그때는 사람이 확인한다.
export const MAX_CANDIDATE_RATIO = 0.5;

// 저장된 주소의 path=와, 질문 순서로 계산한 경로를 모두 담는다.
export function addScenePaths(
  into: Set<string>,
  novelId: string,
  parts: unknown
): void {
  if (!Array.isArray(parts)) throw new Error(`챕터 목록이 없어요 (${novelId})`);
  for (const part of parts as NovelPart[]) {
    const questions = part?.discussionQuestions;
    if (typeof part?.id !== 'string' || !Array.isArray(questions))
      throw new Error(`챕터 모양이 달라요 (${novelId})`);
    questions.forEach((dq, index) => {
      for (const [slot, image] of Object.entries(dq.sceneImages ?? {})) {
        if (!image?.url) continue;
        const parsed = parseScenePathFromUrl(image.url);
        if (parsed) into.add(parsed);
        if (SCENE_SLOTS.includes(slot as SceneSlot))
          into.add(sceneImagePath(novelId, part.id, index, slot as SceneSlot));
      }
      for (const version of Object.values(dq.sceneVersions ?? {}).flat()) {
        const parsed = version?.url ? parseScenePathFromUrl(version.url) : null;
        if (parsed) into.add(parsed);
      }
      const legacy = (dq as { sceneImageUrl?: unknown }).sceneImageUrl;
      const parsed =
        typeof legacy === 'string' ? parseScenePathFromUrl(legacy) : null;
      if (parsed) into.add(parsed);
    });
  }
}

// 모든 소설이 가리키는 장면 이미지 경로. v2는 하위 문서를 조립해 읽고, 문서에 남은 옛
// 배열(이전 전 값)의 참조도 함께 지킨다.
export async function readReferencedScenePaths(
  db: V2Db
): Promise<{ paths: Set<string>; novels: number }> {
  // [] = novels 컬렉션. 서버에서 읽는다.
  const list = await db.list([]);
  const paths = new Set<string>();
  for (const { id, data } of list) {
    if (data.deleting === true)
      throw new Error(`지우는 중인 소설이 있어요 (${id})`);
    if (data.migrating === true)
      throw new Error(`동결된 소설이 있어요 (${id})`);
    if (versionOf(data) !== 2) {
      addScenePaths(paths, id, data.parts);
      continue;
    }
    const novel = await readNovelV2(db, id);
    if (!novel) throw new Error(`소설을 읽지 못했어요 (${id})`);
    addScenePaths(paths, id, novel.parts);
    if (data.parts !== undefined) addScenePaths(paths, id, data.parts);
  }
  return { paths, novels: list.length };
}

export interface BlobFile {
  pathname: string;
  uploadedAt: Date;
}

export interface CleanupPlan<T extends BlobFile> {
  sceneFiles: number;
  candidates: T[];
  refused: 'no-references' | 'too-many-candidates' | null;
}

// 지울 후보 = 장면 이미지 경로 모양이고, 참조되지 않고, 유예가 지난 파일. 캐릭터
// 이미지 등 다른 파일은 후보가 되지 않는다. refused면 아무것도 지우지 않는다.
export function planSceneCleanup<T extends BlobFile>(
  files: readonly T[],
  referenced: ReadonlySet<string>,
  now: number
): CleanupPlan<T> {
  const scenes = files.filter((f) => SCENE_IMAGE_PATH_PATTERN.test(f.pathname));
  const candidates = scenes.filter(
    (f) =>
      !referenced.has(f.pathname) &&
      f.uploadedAt.getTime() < now - ORPHAN_GRACE_MS
  );
  const refused =
    referenced.size === 0
      ? 'no-references'
      : candidates.length > scenes.length * MAX_CANDIDATE_RATIO
        ? 'too-many-candidates'
        : null;
  return { sceneFiles: scenes.length, candidates, refused };
}

export interface ListedBlob extends BlobFile {
  url: string;
  etag: string;
}

export interface CleanupIO<T extends ListedBlob> {
  references(): Promise<{ paths: Set<string>; novels: number }>;
  list(): Promise<T[]>;
  head(url: string): Promise<{ uploadedAt: Date; etag: string }>;
  // 그 etag일 때만 지운다.
  del(url: string, options: { ifMatch: string }): Promise<unknown>;
  // 그 사이 파일이 바뀌었거나 없어진 오류.
  isChanged(error: unknown): boolean;
  now(): number;
}

// 참조를 먼저 읽고 파일 목록을 나중에 읽는다. 그 사이에 같은 경로에 다시 올라온
// 파일은 올린 시각이 새것이라 유예에 걸린다. 지울 때는 하나씩, 방금 다시 확인한
// 파일이 목록의 것과 같을 때만 지우고 아니면 건너뛴다.
export class CleanupStoppedError extends Error {
  deletedCount: number;
  skippedCount: number;
  constructor(deletedCount: number, skippedCount: number, cause: unknown) {
    super('삭제 중에 오류가 나서 멈췄어요', { cause });
    this.deletedCount = deletedCount;
    this.skippedCount = skippedCount;
  }
}

export async function runSceneCleanup<T extends ListedBlob>(
  io: CleanupIO<T>,
  apply: boolean
) {
  const referenced = await io.references();
  const files = await io.list();
  const plan = planSceneCleanup(files, referenced.paths, io.now());
  const counts = {
    novels: referenced.novels,
    referenced: referenced.paths.size,
    sceneFiles: plan.sceneFiles,
    candidates: plan.candidates.length,
  };
  let deletedCount = 0;
  let skippedCount = 0;
  if (apply && !plan.refused) {
    for (const file of plan.candidates) {
      try {
        const current = await io.head(file.url);
        if (
          !file.etag ||
          current.etag !== file.etag ||
          current.uploadedAt.getTime() >= io.now() - ORPHAN_GRACE_MS
        ) {
          skippedCount++;
          continue;
        }
        await io.del(file.url, { ifMatch: file.etag });
        deletedCount++;
      } catch (e) {
        if (!io.isChanged(e))
          throw new CleanupStoppedError(deletedCount, skippedCount, e);
        skippedCount++;
      }
    }
  }
  return {
    ...counts,
    refused: plan.refused,
    dryRun: !apply,
    deletedCount,
    skippedCount,
  };
}
