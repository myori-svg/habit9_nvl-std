import {
  BlobNotFoundError,
  BlobPreconditionFailedError,
  del,
  head,
  list,
} from '@vercel/blob';
import { NextResponse } from 'next/server';
import { v2Db } from '@/lib/novel-store-v2';
import {
  CleanupStoppedError,
  type ListedBlob,
  readReferencedScenePaths,
  runSceneCleanup,
} from '@/lib/scene-cleanup';

export const maxDuration = 300;

async function listFiles() {
  const files: ListedBlob[] = [];
  let cursor: string | undefined;
  do {
    const page = await list({ prefix: 'novels/', cursor });
    files.push(...page.blobs);
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);
  return files;
}

// 고아 장면 이미지 정리. 기본은 dry-run(개수만 알림)이고 ?delete=true일 때만 지운다.
// 판단 기준과 거부 조건은 lib/scene-cleanup.ts. 응답에는 개수만 담는다.
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  const apply = new URL(request.url).searchParams.get('delete') === 'true';

  try {
    const result = await runSceneCleanup(
      {
        references: () => readReferencedScenePaths(v2Db),
        list: listFiles,
        head,
        del,
        isChanged: (e) =>
          e instanceof BlobPreconditionFailedError ||
          e instanceof BlobNotFoundError,
        now: Date.now,
      },
      apply
    );
    return NextResponse.json(result, { status: result.refused ? 409 : 200 });
  } catch (e) {
    console.error('[cleanup-scene-images] 중단', e);
    if (e instanceof CleanupStoppedError) {
      const { message, deletedCount, skippedCount } = e;
      return NextResponse.json(
        { error: message, deletedCount, skippedCount },
        { status: 500 }
      );
    }
    return NextResponse.json(
      { error: '참조를 다 확인하지 못해 중단했어요. 서버 로그를 확인하세요' },
      { status: 500 }
    );
  }
}
