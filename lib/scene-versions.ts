// 장면 사진의 보관 기록 (순수 함수, AM-07 2단계).
//
// 질문 문서의 sceneVersions[slot]에 오래된 것부터 담는다. 지금 쓰는 사진은
// sceneImages[slot].url이고, 기록에서는 주소가 같은 항목이다. 처음 자동 생성한 사진은
// 기록에 없다가 다음 사진이 생길 때 함께 들어간다.
import type {
  DiscussionQuestion,
  SceneSlot,
  SceneVersion,
} from '../types/index';

export const MAX_SCENE_VERSIONS = 5;

// 기록에 지금 사진이 없으면 끝에 붙여서 돌려준다. 화면 목록과 저장이 함께 쓴다.
export function sceneVersionsOf(
  dq: DiscussionQuestion,
  slot: SceneSlot
): SceneVersion[] {
  const saved = dq.sceneVersions?.[slot] ?? [];
  const url = dq.sceneImages?.[slot]?.url;
  return url && !saved.some((v) => v.url === url) ? [...saved, { url }] : saved;
}

// 새 사진을 기록에 더한다. 한도를 넘으면 오래된 것부터 빼되, 직전까지 쓰던 사진은
// 되돌릴 수 있게 남긴다.
export function addSceneVersion(
  dq: DiscussionQuestion,
  slot: SceneSlot,
  next: SceneVersion
): { versions: SceneVersion[]; dropped: SceneVersion[] } {
  const versions = [
    ...sceneVersionsOf(dq, slot).filter((v) => v.url !== next.url),
    next,
  ];
  const inUse = dq.sceneImages?.[slot]?.url;
  const dropped: SceneVersion[] = [];
  while (versions.length > MAX_SCENE_VERSIONS) {
    const index = versions.findIndex((v) => v.url !== inUse);
    dropped.push(...versions.splice(index, 1));
  }
  return { versions, dropped };
}
