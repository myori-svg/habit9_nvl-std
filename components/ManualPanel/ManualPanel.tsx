'use client';
import { useEffect, useRef, useState } from 'react';
import type { Novel } from '@/types';
import CharInfoStep from './CharInfoStep';
import CompositionStep from './CompositionStep';
import DQStep from './DQStep';
import SceneStep from './SceneStep';

type ActiveStep = 'char-info' | 'dq' | 'composition' | 'scene';

// 캐릭터를 먼저 등록해 두면 구도 프롬프트가 등록된 캐릭터로만 만들어지는 순서다.
const STEPS = [
  {
    id: 'char-info',
    label: '⓪ 캐릭터 관리',
    desc: '캐릭터 추출 / 정보 수집 / 프롬프트 작성 / 이미지 업로드',
  },
  { id: 'dq', label: '① DQ 생성', desc: 'Discussion Question 생성 프롬프트' },
  {
    id: 'composition',
    label: '② 구도 프롬프트',
    desc: '장면 구도 생성 프롬프트',
  },
  {
    id: 'scene',
    label: '③ 장면 생성',
    desc: '최종 장면 이미지 생성 프롬프트 조립',
  },
] as const;

type CharSubStep = 'extract' | 'info' | 'prompt' | 'image';
const CHAR_SUB_STEPS: CharSubStep[] = ['extract', 'info', 'prompt', 'image'];

// URL ?step=, ?sub= 값을 읽는다. 유효하지 않으면 null.
function readStepsFromUrl(): {
  step: ActiveStep | null;
  sub: CharSubStep | null;
} {
  const q = new URLSearchParams(window.location.search);
  const step = q.get('step');
  const sub = q.get('sub');
  return {
    step: STEPS.find((s) => s.id === step)?.id ?? null,
    sub: CHAR_SUB_STEPS.find((v) => v === sub) ?? null,
  };
}

// 값이 null이면 파라미터를 지운다. push=false면 히스토리를 쌓지 않는다.
function writeUrlParams(params: Record<string, string | null>, push: boolean) {
  const url = new URL(window.location.href);
  for (const [k, v] of Object.entries(params)) {
    if (v === null) url.searchParams.delete(k);
    else url.searchParams.set(k, v);
  }
  if (push) window.history.pushState(null, '', url);
  else window.history.replaceState(null, '', url);
}

interface Props {
  novel: Novel;
}

export default function ManualPanel({ novel }: Props) {
  const [activeStep, setActiveStep] = useState<ActiveStep>(STEPS[0].id);

  // Step 1
  const [dqChapters, setDqChapters] = useState<string[]>([]);
  const [dqCustomSummary, setDqCustomSummary] = useState('');

  // Step 2
  const [compPartId, setCompPartId] = useState(novel.parts[0]?.id ?? '');
  const [compCustomDQ, setCompCustomDQ] = useState('');

  // Step 0
  const [charSubStep, setCharSubStepState] = useState<CharSubStep>('extract');
  const [charExtractInput, setCharExtractInput] = useState('');
  const [extractedChars, setExtractedChars] = useState<string[]>([]);
  const [charInfoNames, setCharInfoNames] = useState<string[]>([]);
  const [charPromptName, setCharPromptName] = useState(
    novel.characters[0]?.name ?? ''
  );
  const [charPromptInfo, setCharPromptInfo] = useState(
    novel.characters[0]?.info ?? ''
  );
  const [charImageName, setCharImageName] = useState(
    novel.characters[0]?.name ?? ''
  );
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreview, setImagePreview] = useState('');
  const [uploading, setUploading] = useState(false);
  const [uploadDone, setUploadDone] = useState(false);

  // Step 3
  const [scenePartId, setScenePartId] = useState(novel.parts[0]?.id ?? '');
  const [sceneDQId, setSceneDQId] = useState('');
  const [sceneComposition, setSceneComposition] = useState('');
  const [sceneCharIds, setSceneCharIds] = useState<string[]>([]);

  const changeStep = (next: ActiveStep) => {
    setActiveStep(next);
    writeUrlParams({ step: next, sub: null }, true);
  };

  const setCharSubStep = (next: CharSubStep) => {
    setCharSubStepState(next);
    writeUrlParams({ step: 'char-info', sub: next }, true);
  };

  // 마운트 시 + 뒤로가기/앞으로가기 시 URL → 상태
  useEffect(() => {
    const sync = () => {
      const { step, sub } = readStepsFromUrl();
      setActiveStep(step ?? STEPS[0].id);
      setCharSubStepState(sub ?? 'extract');
    };
    sync();
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);

  // 소설을 바꾸면 처음 단계로 되돌린다 (최초 마운트에서는 URL 값을 유지)
  const prevNovelId = useRef(novel.id);
  // biome-ignore lint/correctness/useExhaustiveDependencies: intentionally resets only on novel switch
  useEffect(() => {
    if (prevNovelId.current !== novel.id) {
      prevNovelId.current = novel.id;
      setActiveStep(STEPS[0].id);
      setCharSubStepState('extract');
      writeUrlParams({ step: null, sub: null }, false);
    }
    setDqChapters([]);
    setDqCustomSummary('');
    setCompPartId(novel.parts[0]?.id ?? '');
    setCompCustomDQ('');
    setCharExtractInput('');
    setExtractedChars([]);
    setCharInfoNames([]);
    setCharPromptName(novel.characters[0]?.name ?? '');
    setCharPromptInfo(novel.characters[0]?.info ?? '');
    setCharImageName(novel.characters[0]?.name ?? '');
    setImageFile(null);
    setImagePreview('');
    setUploading(false);
    setUploadDone(false);
    setScenePartId(novel.parts[0]?.id ?? '');
    setSceneDQId('');
    setSceneComposition('');
    setSceneCharIds([]);
  }, [novel.id]);

  return (
    <div style={{ maxWidth: 800, margin: '0 auto' }}>
      <div style={{ marginBottom: 24 }}>
        <h2
          className="serif"
          style={{ fontSize: 26, fontWeight: 300, margin: '0 0 6px' }}
        >
          Manual Mode — {novel.title}
        </h2>
        <p
          style={{
            fontSize: 13,
            color: 'var(--ink-soft)',
            margin: 0,
            opacity: 0.7,
          }}
        >
          각 단계의 프롬프트를 복사해서 Gemini에 직접 붙여넣고, 결과를 다시
          저장할 수 있어요.
        </p>
      </div>

      <div
        style={{ display: 'flex', gap: 6, marginBottom: 20, flexWrap: 'wrap' }}
      >
        {STEPS.map((step) => (
          <button
            type="button"
            key={step.id}
            onClick={() => changeStep(step.id as ActiveStep)}
            style={{
              padding: '8px 14px',
              cursor: 'pointer',
              fontSize: 12,
              fontWeight: 500,
              background: activeStep === step.id ? 'var(--ink)' : 'white',
              color:
                activeStep === step.id ? 'var(--parchment)' : 'var(--ink-soft)',
              border: '1px solid',
              borderColor:
                activeStep === step.id ? 'var(--ink)' : 'var(--border)',
              transition: 'all 0.15s',
            }}
          >
            {step.label}
          </button>
        ))}
      </div>

      <div
        style={{
          padding: '10px 14px',
          background: 'rgba(201,168,76,0.08)',
          border: '1px solid rgba(201,168,76,0.2)',
          marginBottom: 20,
          fontSize: 12,
          color: 'var(--ink-soft)',
        }}
      >
        {STEPS.find((s) => s.id === activeStep)?.desc}
      </div>

      <div className="card" style={{ padding: 24 }}>
        {activeStep === 'dq' && (
          <DQStep
            novel={novel}
            dqChapters={dqChapters}
            setDqChapters={setDqChapters}
            dqCustomSummary={dqCustomSummary}
            setDqCustomSummary={setDqCustomSummary}
          />
        )}
        {activeStep === 'composition' && (
          <CompositionStep
            novel={novel}
            compPartId={compPartId}
            setCompPartId={setCompPartId}
            compCustomDQ={compCustomDQ}
            setCompCustomDQ={setCompCustomDQ}
          />
        )}
        {activeStep === 'char-info' && (
          <CharInfoStep
            novel={novel}
            charSubStep={charSubStep}
            setCharSubStep={setCharSubStep}
            charExtractInput={charExtractInput}
            setCharExtractInput={setCharExtractInput}
            extractedChars={extractedChars}
            setExtractedChars={setExtractedChars}
            charInfoNames={charInfoNames}
            setCharInfoNames={setCharInfoNames}
            charPromptName={charPromptName}
            setCharPromptName={setCharPromptName}
            charPromptInfo={charPromptInfo}
            setCharPromptInfo={setCharPromptInfo}
            charImageName={charImageName}
            setCharImageName={setCharImageName}
            imageFile={imageFile}
            setImageFile={setImageFile}
            imagePreview={imagePreview}
            setImagePreview={setImagePreview}
            uploading={uploading}
            setUploading={setUploading}
            uploadDone={uploadDone}
            setUploadDone={setUploadDone}
          />
        )}
        {activeStep === 'scene' && (
          <SceneStep
            novel={novel}
            scenePartId={scenePartId}
            setScenePartId={setScenePartId}
            sceneDQId={sceneDQId}
            setSceneDQId={setSceneDQId}
            sceneComposition={sceneComposition}
            setSceneComposition={setSceneComposition}
            sceneCharIds={sceneCharIds}
            setSceneCharIds={setSceneCharIds}
          />
        )}
      </div>
    </div>
  );
}
