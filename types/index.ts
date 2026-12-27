import type { Timestamp } from 'firebase/firestore';

export interface StyleRefImage {
  id: string;
  base64: string;
  mime: string;
}

export interface Novel {
  id: string;
  title: string;
  summary: string;
  styleRefImages?: StyleRefImage[]; // in-memory only, multiple ref images for style consistency
  stylePrompt: string;
  characters: Character[];
  parts: NovelPart[];
  createdAt: string;
  // 저장 구조 버전(SA-06). 새 소설은 1로 만든다. 없음(옛 문서)과 1은 똑같이 v1
  // (문서 1개 + 배열)로 취급하고, 2는 서브컬렉션 구조다. 화면은 이 값을 바꾸지 않는다.
  schemaVersion?: number;
  // 마지막 쓰기의 서버 시각(firestore.rules 규칙 0). 읽기 전용 — 읽은 값을 다시 쓰지
  // 않고, 쓸 때마다 lib/novel-stamp.ts가 새로 넣는다. 도장이 찍히기 전의 옛 문서에는
  // 없고, 내 쓰기가 서버에 닿기 전의 로컬 스냅샷에서는 null이다.
  updatedAt?: Timestamp | null;
}

export interface Character {
  id: string;
  name: string;
  info: string;
  textPrompt: string;
  imageBase64?: string; // in-memory only
  imageMime?: string;
  imageUrl?: string; // Firebase Storage URL (persistent)
  imageGenerated?: boolean; // Auto pipeline: image already generated, skip regeneration
  createdAt: string;
}

export interface NovelPart {
  id: string;
  label: string;
  content: string; // 챕터 원문 (파일 업로드 파싱 결과)
  sourceFileId?: string; // 같은 업로드에서 나온 챕터끼리 공유. 파일 단위 삭제의 묶음 기준
  sourceFileName?: string;
  discussionQuestions: DiscussionQuestion[];
  autoRun?: AutoRun; // 서버 백그라운드 자동 생성의 가장 최근 실행 기록
}

export type AutoRunStatus = 'running' | 'stopped' | 'error' | 'done';

// full: 질문·구도 프롬프트를 새로 만든 뒤 모든 장면 이미지를 만든다.
// images-only: 저장된 질문은 그대로 두고 이미지가 없는 장면만 만든다.
export type AutoRunMode = 'full' | 'images-only';

// questions: 질문·구도 프롬프트 생성 중, images: 장면 이미지 생성 중
export type AutoRunStage = 'questions' | 'images';

export interface AutoRun {
  id: string; // 실행마다 새로 발급 — 중지·교체된 실행의 뒤늦은 작업을 걸러내는 표식
  status: AutoRunStatus;
  stage: AutoRunStage;
  startedAt: string;
  updatedAt: string; // 서버가 마지막으로 진행을 기록한 시각
  error?: string;
}

export type SceneSlot = 'main' | 'optionA' | 'optionB';

export interface SceneImage {
  base64?: string; // in-memory only
  mime?: string;
  url?: string; // Vercel Blob URL (persistent)
  error?: string; // 서버 백그라운드 생성 실패 시 메시지 (새로고침 후에도 보이도록)
  // 이 결과를 만든 개별 재생성 요청의 ID. 화면이 이전 결과와 이번 요청의 결과를 구분한다.
  requestId?: string;
}

// 보관한 장면 사진 한 장. prompt·feedback은 이 사진을 만든 요청이고, 처음 자동 생성한
// 사진에는 없다.
export interface SceneVersion {
  url: string;
  createdAt?: string;
  prompt?: string;
  feedback?: string;
}

export interface DiscussionQuestion {
  id: string;
  text: string;
  compositionPrompt: string;
  // 구도 프롬프트의 3분할(본문/Option A/Option B) 구조를 그대로 따라가는
  // 장면 이미지 슬롯. Auto Mode 파이프라인이 채움.
  sceneImages?: Partial<Record<SceneSlot, SceneImage>>;
  // 다시 만든 장면의 보관 기록(lib/scene-versions.ts). 오래된 것부터.
  sceneVersions?: Partial<Record<SceneSlot, SceneVersion[]>>;
  /** @deprecated sceneImages.main으로 대체됨. 기존에 저장된 문서 호환용으로만 남김. */
  sceneImage?: string; // in-memory only
  /** @deprecated sceneImages.main으로 대체됨. */
  sceneMime?: string;
  /** @deprecated sceneImages.main으로 대체됨. */
  sceneImageUrl?: string; // Firebase Storage URL (persistent)
}

export type SetupStep =
  | 'idle'
  | 'generating-dq'
  | 'generating-composition'
  | 'extracting-characters'
  | 'generating-char-info'
  | 'generating-char-prompts'
  | 'generating-char-images'
  | 'done';

export interface SetupProgress {
  step: SetupStep;
  message: string;
  current?: number;
  total?: number;
}

export interface HistoryEntry {
  id: string;
  novelId: string;
  novelTitle: string;
  type: 'scene' | 'character-image';
  label: string;
  imageUrl?: string; // Firebase Storage URL
  imageBase64?: string; // in-memory fallback
  imageMime?: string;
  prompt: string;
  createdAt: string;
}

// ── Grammar 퀴즈 ──────────────────────────────────────────────────

export type GrammarQuestionType = 'multiple-choice' | 'short-answer';

// gemini가 기본이고, 실패했을 때만 openai가 대신 만든다.
export type GrammarProvider = 'gemini' | 'openai';

export interface GrammarQuestion {
  number: number;
  type: GrammarQuestionType;
  question: string; // 번호·보기 없이 문제 문장만
  choices: string[]; // 객관식의 보기 문장(A. B. 표기 없이). 서술형은 빈 배열
  answer: string; // 객관식은 보기 글자(예: "B"), 서술형은 모범 답안만
  explanation: string;
}

export interface GrammarAnalysis {
  unitTitle: string;
  grammarScope: string;
  keyContrasts: string[];
  commonMistakes: string[];
}

export interface GrammarResult {
  provider: GrammarProvider;
  geminiFailure?: string; // provider가 openai일 때, gemini가 실패한 이유
  analysis: GrammarAnalysis;
  questions: GrammarQuestion[];
  generatedAt: string;
}

// path는 비공개 보관함 안의 경로
export interface GrammarInputFile {
  path: string;
  name: string;
  mime: string;
}

export interface GrammarJobInput {
  files: GrammarInputFile[];
  multipleChoiceCount: number;
  shortAnswerCount: number;
  extraRequest: string;
}

export type GrammarRunStatus = 'running' | 'stopped' | 'error' | 'done';

export interface GrammarRun {
  id: string; // 실행마다 새로 발급 — 중지·교체된 실행의 뒤늦은 결과를 걸러내는 표식
  status: GrammarRunStatus;
  startedAt: string;
  updatedAt: string;
  error?: string;
}

export interface GrammarJob {
  id: string;
  createdAt: string;
  input: GrammarJobInput;
  run: GrammarRun;
  // 가장 최근에 성공한 결과. 다시 생성하는 중이거나 실패해도 지우지 않는다.
  result?: GrammarResult;
}
