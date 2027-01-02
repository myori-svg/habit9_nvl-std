'use client';
import { Check } from 'lucide-react';
import { useRef, useState } from 'react';
import { isSameName } from '@/lib/novel-mutations';
import {
  buildCharInfoPrompt,
  parseCharacterNameLines,
  resolvePromptTemplate,
} from '@/lib/prompts';
import { describeSaveError } from '@/lib/save-error';
import { useStore } from '@/lib/store';
import type { Novel } from '@/types';
import CharImageStep from './CharImageStep';
import CharPromptStep from './CharPromptStep';
import SaveCharInfoTableBox from './SaveCharInfoTableBox';
import {
  AutoGrowTextarea,
  PromptBox,
  SaveCharInfoBox,
  TemplateFallbackNotice,
  useConfirmPromptChange,
} from './shared';

interface Props {
  novel: Novel;
  charSubStep: 'extract' | 'info' | 'prompt' | 'image';
  setCharSubStep: (next: 'extract' | 'info' | 'prompt' | 'image') => void;
  charExtractInput: string;
  setCharExtractInput: React.Dispatch<React.SetStateAction<string>>;
  extractedChars: string[];
  setExtractedChars: React.Dispatch<React.SetStateAction<string[]>>;
  charInfoNames: string[];
  setCharInfoNames: React.Dispatch<React.SetStateAction<string[]>>;
  charPromptName: string;
  setCharPromptName: React.Dispatch<React.SetStateAction<string>>;
  charPromptInfo: string;
  // null이면 선택된 캐릭터의 저장된 정보를 다시 따라간다.
  setCharPromptInfo: (next: string | null) => void;
  charImageName: string;
  setCharImageName: React.Dispatch<React.SetStateAction<string>>;
  imageFile: File | null;
  setImageFile: React.Dispatch<React.SetStateAction<File | null>>;
  imagePreview: string;
  setImagePreview: React.Dispatch<React.SetStateAction<string>>;
  uploading: boolean;
  setUploading: React.Dispatch<React.SetStateAction<boolean>>;
  uploadDone: boolean;
  setUploadDone: React.Dispatch<React.SetStateAction<boolean>>;
}

export default function CharInfoStep({
  novel,
  charSubStep,
  setCharSubStep,
  charExtractInput,
  setCharExtractInput,
  extractedChars,
  setExtractedChars,
  charInfoNames,
  setCharInfoNames,
  charPromptName,
  setCharPromptName,
  charPromptInfo,
  setCharPromptInfo,
  charImageName,
  setCharImageName,
  imageFile,
  setImageFile,
  imagePreview,
  setImagePreview,
  uploading,
  setUploading,
  uploadDone,
  setUploadDone,
}: Props) {
  const { changeCharacters, promptTemplates } = useStore();
  const confirmPromptChange = useConfirmPromptChange();
  const [addingChars, setAddingChars] = useState(false);
  const [addCharsError, setAddCharsError] = useState('');
  const pinInfoTarget = useRef((_ticked: string[]) => {});
  const charInfoTemplateResolved = resolvePromptTemplate(
    'charInfo',
    promptTemplates.charInfo
  );
  const charInfoTemplate = charInfoTemplateResolved.template;

  // 저장할 때 중복으로 보는 기준(isSameName — 대소문자·따옴표 무시)과 같게 판정한다.
  const isRegistered = (name: string) =>
    novel.characters.some((c) => isSameName(c.name, name));

  const charInfoPrompts = charInfoNames.map((name) => ({
    name,
    prompt: buildCharInfoPrompt(novel.title, name, charInfoTemplate),
  }));

  return (
    <div>
      <div style={{ display: 'flex', gap: 6, marginBottom: 16 }}>
        {(['extract', 'info', 'prompt', 'image'] as const).map((t) => (
          <button
            type="button"
            key={t}
            onClick={() => setCharSubStep(t)}
            style={{
              padding: '6px 14px',
              cursor: 'pointer',
              fontSize: 12,
              background: charSubStep === t ? 'var(--gold)' : 'white',
              color: charSubStep === t ? 'var(--ink)' : 'var(--ink-soft)',
              border: '1px solid',
              borderColor: charSubStep === t ? 'var(--gold)' : 'var(--border)',
              transition: 'all 0.15s',
            }}
          >
            {t === 'extract'
              ? '⓪-0 캐릭터 목록 추출'
              : t === 'info'
                ? '⓪-1 캐릭터 정보'
                : t === 'prompt'
                  ? '⓪-2 캐릭터 프롬프트'
                  : '⓪-3 캐릭터 이미지'}
          </button>
        ))}
      </div>

      {/* ⓪-0 */}
      {charSubStep === 'extract' && (
        <div>
          <div
            style={{
              fontSize: 11,
              color: 'var(--ink-soft)',
              marginBottom: 6,
              letterSpacing: '0.07em',
              textTransform: 'uppercase',
            }}
          >
            캐릭터 이름 입력 (줄바꿈으로 구분)
          </div>
          <AutoGrowTextarea
            className="input-field"
            value={charExtractInput}
            onChange={(e) => {
              setCharExtractInput(e.target.value);
              setExtractedChars(parseCharacterNameLines(e.target.value));
            }}
            placeholder={
              '캐릭터 이름을 한 줄에 하나씩 입력하세요\n예)\nAlice\nBob'
            }
            style={{ fontSize: 12, minHeight: 120, marginBottom: 12 }}
          />

          {extractedChars.length > 0 && (
            <div style={{ marginBottom: 16 }}>
              <div
                style={{
                  fontSize: 11,
                  color: 'var(--ink-soft)',
                  marginBottom: 8,
                  letterSpacing: '0.07em',
                  textTransform: 'uppercase',
                }}
              >
                추출된 캐릭터
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {extractedChars.map((name) => {
                  const exists = isRegistered(name);
                  return (
                    <div
                      key={name}
                      style={{
                        padding: '5px 12px',
                        fontSize: 12,
                        border: '1px solid',
                        borderColor: exists ? 'var(--sage)' : 'var(--gold)',
                        background: exists
                          ? 'var(--sage-tint)'
                          : 'var(--gold-tint-weak)',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                      }}
                    >
                      {exists ? (
                        <Check size={10} style={{ color: 'var(--sage)' }} />
                      ) : null}
                      {name}
                      <span style={{ fontSize: 10, opacity: 0.6 }}>
                        {exists ? '이미 있음' : '새 캐릭터'}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {extractedChars.some((name) => !isRegistered(name)) && (
            <button
              type="button"
              className="btn-primary"
              disabled={addingChars}
              onClick={async () => {
                const newChars = extractedChars
                  .filter((name) => !isRegistered(name))
                  .map((name) => ({
                    id: crypto.randomUUID(),
                    name,
                    info: '',
                    textPrompt: '',
                    createdAt: new Date().toISOString(),
                  }));
                setAddingChars(true);
                setAddCharsError('');
                try {
                  await changeCharacters(novel.id, { additions: newChars });
                } catch (e) {
                  setAddCharsError(describeSaveError(e));
                } finally {
                  setAddingChars(false);
                }
              }}
              style={{
                fontSize: 12,
                padding: '7px 16px',
                display: 'flex',
                alignItems: 'center',
                gap: 6,
              }}
            >
              <Check size={12} /> {addingChars ? '저장 중…' : '새 캐릭터 저장'}
            </button>
          )}
          {addCharsError && (
            <div className="alert-error" style={{ marginTop: 8 }}>
              {addCharsError}
            </div>
          )}

          <SaveCharInfoTableBox key={novel.id} novel={novel} />
        </div>
      )}

      {/* ⓪-1 */}
      {charSubStep === 'info' && (
        <div>
          <div
            style={{
              fontSize: 11,
              color: 'var(--ink-soft)',
              marginBottom: 8,
              letterSpacing: '0.07em',
              textTransform: 'uppercase',
            }}
          >
            캐릭터 선택 (정보 미생성 캐릭터만 선택 가능)
          </div>
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
              marginBottom: 16,
            }}
          >
            {novel.characters.length === 0 && (
              <p
                style={{
                  fontSize: 12,
                  color: 'var(--ink-soft)',
                  opacity: 0.5,
                }}
              >
                ⓪-0에서 먼저 캐릭터를 추출해주세요
              </p>
            )}
            {novel.characters.map((c) => {
              const hasInfo = !!c.info;
              const selected = charInfoNames.includes(c.name);
              return (
                // biome-ignore lint/a11y/noStaticElementInteractions: internal tool
                // biome-ignore lint/a11y/useKeyWithClickEvents: internal tool
                <div
                  key={c.id}
                  onClick={() => {
                    // 저장해서 정보가 생긴 캐릭터는 선택 해제만 할 수 있다.
                    if (hasInfo && !selected) return;
                    if (!confirmPromptChange()) return;
                    setCharInfoNames((prev) =>
                      selected
                        ? prev.filter((n) => n !== c.name)
                        : [...prev, c.name]
                    );
                  }}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    padding: '8px 12px',
                    border: '1px solid',
                    borderColor: selected ? 'var(--gold)' : 'var(--border)',
                    background: hasInfo
                      ? 'var(--parchment)'
                      : selected
                        ? 'var(--gold-tint-weak)'
                        : 'white',
                    cursor: hasInfo && !selected ? 'not-allowed' : 'pointer',
                    opacity: hasInfo ? 0.5 : 1,
                    transition: 'all 0.15s',
                  }}
                >
                  <div
                    style={{
                      width: 16,
                      height: 16,
                      border: '1px solid',
                      borderColor: selected ? 'var(--gold)' : 'var(--border)',
                      background: selected ? 'var(--gold)' : 'white',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                    }}
                  >
                    {selected && (
                      <Check size={10} style={{ color: 'var(--ink)' }} />
                    )}
                  </div>
                  <span style={{ fontSize: 13, flex: 1 }}>{c.name}</span>
                  {hasInfo && (
                    <span style={{ fontSize: 10, color: 'var(--sage)' }}>
                      정보 있음
                    </span>
                  )}
                </div>
              );
            })}
          </div>
          <TemplateFallbackNotice
            templateName="캐릭터 정보"
            missing={charInfoTemplateResolved.missing}
          />
          {charInfoPrompts.length === 1 && (
            <PromptBox
              label="ChatGPT에 붙여넣을 프롬프트"
              prompt={charInfoPrompts[0].prompt}
              templateKey="charInfo"
              onUse={() => pinInfoTarget.current(charInfoNames)}
            />
          )}
          {charInfoPrompts.length > 1 && (
            <PromptBox
              label="ChatGPT에 붙여넣을 프롬프트"
              prompt={charInfoPrompts
                .map(({ name, prompt }) => `[${name}]\n${prompt}`)
                .join('\n\n===\n\n')}
              onUse={() => pinInfoTarget.current(charInfoNames)}
            />
          )}
          <SaveCharInfoBox
            key={novel.id}
            novel={novel}
            pinRef={pinInfoTarget}
          />
        </div>
      )}

      {/* ⓪-2 */}
      {charSubStep === 'prompt' && (
        <CharPromptStep
          novel={novel}
          charPromptName={charPromptName}
          setCharPromptName={setCharPromptName}
          charPromptInfo={charPromptInfo}
          setCharPromptInfo={setCharPromptInfo}
        />
      )}

      {/* ⓪-3 */}
      {charSubStep === 'image' && (
        <CharImageStep
          novel={novel}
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
    </div>
  );
}
