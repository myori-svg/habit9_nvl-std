import type { Timestamp } from 'firebase/firestore';
import type { AutoRun, SceneImage, SceneSlot } from './index';

// ── Firestore 저장 구조 v2 (SA-06) ────────────────────────────────
// novels/{novelId}                       NovelMetaV2
//   ├─ characters/{charId}               CharacterDocV2
//   ├─ parts/{partId}                    PartDocV2
//   │    └─ questions/{dqId}             QuestionDocV2
//   ├─ sceneVersions/{versionId}         SceneVersionDoc (후속 기능, 지금은 자리만)
//   └─ feedbackBatches/{id}              (후속)
//
// 문서 ID는 옛 배열 원소의 id를 그대로 쓴다. data에도 id를 남겨 옛 문서와 같은
// 모양을 유지한다(조회 결과만으로 id를 알 수 있게).
//
// updatedAt(쓰기 시각 도장, firestore.rules 규칙 0)은 meta와 characters·parts·questions
// 문서의 모든 생성·수정에 찍는다. 변환 데이터가 아니라 "쓸 때 찍는 값"이라 toV2는
// 옮기지도 만들지도 않고, 쓰는 쪽(이행·롤백 스크립트, v2 저장소)이 stampNovelWrite로
// 넣는다. 조립할 때는 무시한다.

// 디스크에 저장되는 슬롯 필드 — base64·mime(메모리 전용)은 저장하지 않는다.
export type PersistedSceneImage = Pick<
  SceneImage,
  'url' | 'error' | 'requestId'
>;

export interface NovelMetaV2 {
  id: string;
  title: string;
  summary: string;
  stylePrompt: string;
  createdAt: string;
  partCount: number; // parts 서브컬렉션 문서 수(검증·ready 판정용)
  schemaVersion: 2;
  migrating?: boolean; // 이행 중 동결 표식
  // 아래 둘은 v2 저장소(lib/novel-v2.ts)의 관리용 필드. toV2는 만들지 않는다.
  structureRev?: number; // 하위 문서를 만들거나 지울 때·버전을 바꿀 때 증가(없으면 0). 줄이거나 지우지 않는다
  deleting?: boolean; // 여러 번에 나눠 지우는 중 — 화면에서 숨기고 쓰기를 거부한다
  updatedAt?: Timestamp | null; // 저장된 문서를 읽었을 때만 있다(toV2 결과에는 없다)
}

export interface CharacterDocV2 {
  id: string;
  name: string;
  info: string;
  textPrompt: string;
  imageUrl?: string;
  imageGenerated?: boolean;
  createdAt: string;
  order: number; // (원래 배열 인덱스 + 1) * 1000
}

export interface PartDocV2 {
  id: string;
  label: string;
  content: string;
  order: number;
  sourceFileId?: string;
  sourceFileName?: string;
  autoRun?: AutoRun;
}

export interface QuestionDocV2 {
  id: string;
  text: string;
  compositionPrompt: string;
  order: number;
  sceneImages?: Partial<Record<SceneSlot, PersistedSceneImage>>;
  // 슬롯별로 사용자가 고른 버전(후속 버전 기능). toV2는 만들지 않는다.
  selectedVersionId?: Partial<Record<SceneSlot, string>>;
  /** @deprecated 옛 문서의 sceneImageUrl을 잃지 않으려고 그대로 옮긴다. */
  sceneImageUrl?: string;
}

// 후속 버전 기능용 자리. 이번 단계에서는 읽고 쓰지 않는다.
export interface SceneVersionDoc {
  id: string;
  partId: string;
  questionId: string;
  slot: SceneSlot;
  url: string;
  createdAt: string;
}

export interface V2Doc<T> {
  id: string;
  data: T;
}

// questions는 서브컬렉션 경로(parts/{partId}/questions)를 알아야 하므로 partId를 함께 가진다.
export interface V2QuestionDoc extends V2Doc<QuestionDocV2> {
  partId: string;
}

export interface NovelV2Docs {
  meta: V2Doc<NovelMetaV2>;
  characters: V2Doc<CharacterDocV2>[];
  parts: V2Doc<PartDocV2>[];
  questions: V2QuestionDoc[];
}
