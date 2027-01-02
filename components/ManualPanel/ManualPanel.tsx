'use client';
import { useEffect, useRef, useState } from 'react';
import { effectiveSelection } from '@/lib/selection';
import { useStore } from '@/lib/store';
import type { Novel } from '@/types';
import CharInfoStep from './CharInfoStep';
import CompositionStep from './CompositionStep';
import DQStep from './DQStep';
import SceneStep from './SceneStep';
import {
  confirmPromptChange,
  PromptEditContext,
  type PromptEditGuard,
} from './shared';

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

  // 선택 값(compPartId, charPromptName, charImageName, scenePartId)은 사용자가 고른
  // 것만 담는다. 실제 적용 값은 렌더할 때 목록에서 계산한다(effectiveSelection).
  // 탭을 옮겨 이 화면이 내려가도 남도록 스토어에 둔다(소설을 바꾸면 비워진다).
  const { manualPins, setManualPin } = useStore();
  const { compPartId, charPromptName, charImageName, scenePartId } = manualPins;
  const setCompPartId = (next: React.SetStateAction<string>) =>
    setManualPin('compPartId', next);
  const setCharPromptName = (next: React.SetStateAction<string>) =>
    setManualPin('charPromptName', next);
  const setCharImageName = (next: React.SetStateAction<string>) =>
    setManualPin('charImageName', next);
  const setScenePartId = (next: React.SetStateAction<string>) =>
    setManualPin('scenePartId', next);

  // Step 2
  const [compCustomDQ, setCompCustomDQ] = useState('');

  // Step 0
  const [charSubStep, setCharSubStepState] = useState<CharSubStep>('extract');
  const [charExtractInput, setCharExtractInput] = useState('');
  const [extractedChars, setExtractedChars] = useState<string[]>([]);
  const [charInfoNames, setCharInfoNames] = useState<string[]>([]);
  // null이면 아직 직접 입력하지 않은 것 — 선택된 캐릭터의 정보를 따라간다.
  const [charPromptInfo, setCharPromptInfo] = useState<string | null>(null);
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreview, setImagePreview] = useState('');
  const [uploading, setUploading] = useState(false);
  const [uploadDone, setUploadDone] = useState(false);

  // Step 3
  const [sceneDQId, setSceneDQId] = useState('');
  const [sceneComposition, setSceneComposition] = useState('');
  const [sceneCharIds, setSceneCharIds] = useState<string[]>([]);

  const promptEdit = useRef<PromptEditGuard | null>(null);

  const changeStep = (next: ActiveStep) => {
    if (next === activeStep || !confirmPromptChange(promptEdit)) return;
    setActiveStep(next);
    writeUrlParams({ step: next, sub: null }, true);
  };

  const setCharSubStep = (next: CharSubStep) => {
    if (next === charSubStep || !confirmPromptChange(promptEdit)) return;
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
  useEffect(() => {
    if (prevNovelId.current !== novel.id) {
      prevNovelId.current = novel.id;
      setActiveStep(STEPS[0].id);
      setCharSubStepState('extract');
      writeUrlParams({ step: null, sub: null }, false);
    }
    setDqChapters([]);
    setDqCustomSummary('');
    setCompCustomDQ('');
    setCharExtractInput('');
    setExtractedChars([]);
    setCharInfoNames([]);
    setCharPromptInfo(null);
    setImageFile(null);
    setImagePreview('');
    setUploading(false);
    setUploadDone(false);
    setSceneDQId('');
    setSceneComposition('');
    setSceneCharIds([]);
  }, [novel.id]);

  const promptChar = effectiveSelection(
    novel.characters,
    charPromptName,
    (c) => c.name
  );
  const imageChar = effectiveSelection(
    novel.characters,
    charImageName,
    (c) => c.name
  );
  const partId = (selected: string) =>
    effectiveSelection(novel.parts, selected, (p) => p.id)?.id ?? '';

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
          각 단계의 프롬프트를 복사해서 ChatGPT에 직접 붙여넣고, 결과를 다시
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
          background: 'var(--gold-tint-weak)',
          border: '1px solid var(--gold-border)',
          marginBottom: 20,
          fontSize: 12,
          color: 'var(--ink-soft)',
        }}
      >
        {STEPS.find((s) => s.id === activeStep)?.desc}
      </div>

      <PromptEditContext.Provider value={promptEdit}>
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
              compPartId={partId(compPartId)}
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
              // 캐릭터가 없으면 이름 입력칸에 직접 적은 값을 쓴다.
              charPromptName={
                novel.characters.length > 0
                  ? (promptChar?.name ?? '')
                  : charPromptName
              }
              setCharPromptName={setCharPromptName}
              charPromptInfo={charPromptInfo ?? promptChar?.info ?? ''}
              setCharPromptInfo={setCharPromptInfo}
              charImageName={imageChar?.name ?? ''}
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
              scenePartId={partId(scenePartId)}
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
      </PromptEditContext.Provider>
    </div>
  );
}
