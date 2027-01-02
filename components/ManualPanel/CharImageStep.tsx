'use client';
import { Check, Sparkles, Square } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { downloadBase64File } from '@/lib/download';
import { NOT_READY_MESSAGE } from '@/lib/novel-persist';
import {
  buildCharImagePrompt,
  getStyleRef,
  resolvePromptTemplate,
} from '@/lib/prompts';
import { useStore } from '@/lib/store';
import { useFileDrop } from '@/lib/useFileDrop';
import { withTimeout } from '@/lib/withTimeout';
import type { Character, Novel } from '@/types';
import { StyleReferenceFields } from '../StyleReferencePanel';

// 실제 이미지(저장된 주소 또는 이번 세션에서 만든 것)가 있는지. 예전에 저장 없이 남은
// imageGenerated 표시는 신뢰하지 않는다.
const hasCharImage = (c: Character) => Boolean(c.imageUrl || c.imageBase64);

import {
  type AutoGenCharStatus,
  AutoGenStatusList,
  PromptBox,
  ReselectOption,
  TemplateFallbackNotice,
  useConfirmPromptChange,
} from './shared';

const SAVE_TIMEOUT_MS = 45000;

interface Props {
  novel: Novel;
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

export default function CharImageStep({
  novel,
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
  const {
    saveCharImage,
    updateCharacter,
    promptTemplates,
    novelStatus,
    watchSave,
  } = useStore();
  const confirmPromptChange = useConfirmPromptChange();
  const fileRef = useRef<HTMLInputElement>(null);
  const [uploadError, setUploadError] = useState('');
  // 프롬프트를 복사하거나 파일을 고르면 지금 보이는 캐릭터를 고른 것으로 고정한다.
  const pinTarget = () =>
    setCharImageName((current) => current || charImageName);
  const chooseFile = (file: File) => {
    setImageFile(file);
    setImagePreview(URL.createObjectURL(file));
    pinTarget();
  };
  const charImageDrop = useFileDrop((files) => {
    const file = files.find((f) => f.type.startsWith('image/'));
    if (file) chooseFile(file);
  });

  const [autoRunning, setAutoRunning] = useState(false);
  const [charStatus, setCharStatus] = useState<
    Record<string, AutoGenCharStatus>
  >({});
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const stopRequested = useRef(false);

  // 새로 추가된 캐릭터(아직 selected에 없는 id)는 미생성 상태일 때만 기본 체크
  useEffect(() => {
    setSelected((prev) => {
      const next = { ...prev };
      let changed = false;
      for (const c of novel.characters) {
        if (!(c.id in next)) {
          next[c.id] = !hasCharImage(c);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [novel.characters]);

  const selectedChars = novel.characters.filter((c) => selected[c.id]);

  const generateImageForChar = async (
    char: Character,
    label: string,
    reportLost = watchSave(novel.id)
  ) => {
    setCharStatus((prev) => ({
      ...prev,
      [char.id]: { state: 'running', message: `${char.name} ${label}` },
    }));
    try {
      const res = await fetch('/api/generate-character-image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          styleRefImages: novel.styleRefImages,
          stylePrompt: novel.stylePrompt,
          textPrompt: char.textPrompt,
        }),
      });
      const data = await res.json();
      if (data.error) throw new Error(data.error);

      downloadBase64File(data.imageBase64, data.imageMime, char.name);
      // Firebase Storage에 업로드해서 imageUrl로 영구 저장 (updateCharacter만
      // 쓰면 base64는 Firestore 저장 시 걸러지고 imageGenerated 플래그만 남아,
      // 새로고침하면 이미지가 사라지는 문제가 있었음). 업로드가 무한 재시도에
      // 빠지는 경우가 있어 타임아웃을 걸어둔다.
      await withTimeout(
        saveCharImage(novel.id, char.id, data.imageBase64, data.imageMime),
        SAVE_TIMEOUT_MS,
        '이미지 저장',
        '저장이 실패한 게 아니라 늦어지는 것일 수 있어요. 잠시 뒤 새로고침해서 이미지가 보이는지 확인한 다음, 없으면 다시 시도해주세요'
      );
      await updateCharacter(novel.id, char.id, { imageGenerated: true });
      setCharStatus((prev) => ({
        ...prev,
        [char.id]: { state: 'done', message: '생성 완료!' },
      }));
    } catch (e) {
      reportLost(e);
      setCharStatus((prev) => ({
        ...prev,
        [char.id]: { state: 'error', message: String(e) },
      }));
    }
  };

  const handleAutoGenerate = async () => {
    stopRequested.current = false;
    // 구독이 끊긴 소설은 낡은 값으로 생성을 시작하지 않는다.
    if (novelStatus[novel.id]) {
      setCharStatus(
        Object.fromEntries(
          selectedChars.map((c) => [
            c.id,
            { state: 'error', message: NOT_READY_MESSAGE },
          ])
        )
      );
      return;
    }
    setAutoRunning(true);
    setCharStatus(
      Object.fromEntries(selectedChars.map((c) => [c.id, { state: 'pending' }]))
    );
    const reportLost = watchSave(novel.id);
    for (const char of selectedChars) {
      if (stopRequested.current) {
        setCharStatus((prev) =>
          prev[char.id]?.state === 'pending'
            ? { ...prev, [char.id]: { state: 'error', message: '중지됨' } }
            : prev
        );
        continue;
      }
      await generateImageForChar(char, '생성 중…', reportLost);
    }
    setAutoRunning(false);
  };

  const handleStop = () => {
    stopRequested.current = true;
  };

  const handleRegenerate = (charId: string) => {
    const char = novel.characters.find((c) => c.id === charId);
    if (char) generateImageForChar(char, '재생성 중…');
  };

  const style = getStyleRef(novel.stylePrompt);
  const charImageTextPrompt =
    novel.characters.find((c) => c.name === charImageName)?.textPrompt ?? '';
  const charImageTemplate = resolvePromptTemplate(
    'charImage',
    promptTemplates.charImage
  );
  const charImagePrompt = buildCharImagePrompt(
    style,
    charImageName,
    charImageTextPrompt,
    charImageTemplate.template
  );

  const handleImageUpload = () => {
    if (!imageFile) return;
    const char = novel.characters.find((c) => c.name === charImageName);
    if (!char) {
      setUploadError('저장할 캐릭터가 없어요. 캐릭터를 선택해 주세요');
      return;
    }
    setUploading(true);
    setUploadError('');
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const result = reader.result as string;
        const [header, base64] = result.split(',');
        const mime = header.match(/:(.*?);/)?.[1] || 'image/jpeg';
        await saveCharImage(novel.id, char.id, base64, mime);
        setUploadDone(true);
        setTimeout(() => {
          setUploadDone(false);
          // 그 사이 다른 파일을 골랐으면 남겨 둔다.
          setImageFile((current) => (current === imageFile ? null : current));
          setImagePreview((current) =>
            current === imagePreview ? '' : current
          );
        }, 1500);
      } catch (e) {
        setUploadError(String(e));
      } finally {
        setUploading(false);
      }
    };
    reader.onerror = () => {
      setUploadError('파일 읽기 실패');
      setUploading(false);
    };
    reader.readAsDataURL(imageFile);
  };

  return (
    <div>
      <div
        style={{
          border: '1px solid var(--border)',
          padding: '14px 16px',
          marginBottom: 16,
          background: 'var(--cream)',
        }}
      >
        <StyleReferenceFields novel={novel} />
      </div>

      {novel.characters.length > 0 && (
        <div
          style={{
            border: '1px solid var(--border)',
            padding: '14px 16px',
            marginBottom: 20,
            background: 'var(--cream)',
          }}
        >
          <div
            style={{
              fontSize: 11,
              color: 'var(--ink-soft)',
              marginBottom: 10,
              letterSpacing: '0.07em',
              textTransform: 'uppercase',
            }}
          >
            전체 캐릭터 자동 생성 ({selectedChars.length}명 선택됨)
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className="btn-primary btn-sm"
              onClick={handleAutoGenerate}
              disabled={autoRunning || selectedChars.length === 0}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
              }}
            >
              <Sparkles size={12} />
              {autoRunning
                ? '생성 중…'
                : selectedChars.length === 0
                  ? '캐릭터를 선택하세요'
                  : '자동 생성 + 다운로드'}
            </button>
            {autoRunning && (
              <button
                type="button"
                className="btn-ghost btn-sm"
                onClick={handleStop}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                <Square size={12} />
                중지
              </button>
            )}
          </div>
          <AutoGenStatusList
            chars={novel.characters}
            status={Object.fromEntries(
              novel.characters.map((c) => [
                c.id,
                charStatus[c.id] ??
                  (hasCharImage(c)
                    ? { state: 'done', message: '생성 완료!' }
                    : { state: 'pending' }),
              ])
            )}
            selected={selected}
            onToggle={(id) =>
              setSelected((prev) => ({ ...prev, [id]: !prev[id] }))
            }
            onRegenerate={handleRegenerate}
          />
        </div>
      )}

      <div
        style={{
          fontSize: 11,
          color: 'var(--ink-soft)',
          marginBottom: 8,
          letterSpacing: '0.07em',
          textTransform: 'uppercase',
        }}
      >
        캐릭터 선택
      </div>
      {novel.characters.length > 0 ? (
        <select
          value={charImageName}
          onChange={(e) => {
            if (confirmPromptChange()) setCharImageName(e.target.value);
          }}
          className="input-field"
          style={{ fontSize: 12, marginBottom: 16 }}
        >
          {!novel.characters.some((c) => c.name === charImageName) && (
            <ReselectOption />
          )}
          {novel.characters.map((c) => (
            <option key={c.id} value={c.name}>
              {c.name} {hasCharImage(c) ? '✓' : ''}
            </option>
          ))}
        </select>
      ) : (
        <p
          style={{
            fontSize: 12,
            color: 'var(--ink-soft)',
            opacity: 0.5,
            marginBottom: 16,
          }}
        >
          ⓪-0에서 먼저 캐릭터를 추출해주세요
        </p>
      )}

      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        style={{ display: 'none' }}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) chooseFile(file);
        }}
      />

      {/* biome-ignore lint/a11y/noStaticElementInteractions: internal tool */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: internal tool */}
      <div
        onClick={() => fileRef.current?.click()}
        onDragOver={charImageDrop.onDragOver}
        onDragLeave={charImageDrop.onDragLeave}
        onDrop={charImageDrop.onDrop}
        style={{
          border: '2px dashed var(--border)',
          padding: '24px',
          textAlign: 'center',
          cursor: 'pointer',
          marginBottom: 12,
          background: 'white',
          transition: 'border-color 0.2s',
          borderColor: charImageDrop.isDragging
            ? 'var(--gold)'
            : 'var(--border)',
        }}
        onMouseEnter={(e) =>
          (e.currentTarget.style.borderColor = 'var(--gold)')
        }
        onMouseLeave={(e) =>
          (e.currentTarget.style.borderColor = 'var(--border)')
        }
      >
        {imagePreview ? (
          // biome-ignore lint/performance/noImgElement: preview only
          <img
            src={imagePreview}
            alt="preview"
            style={{
              maxHeight: 160,
              maxWidth: '100%',
              objectFit: 'contain',
            }}
          />
        ) : (
          <span style={{ fontSize: 12, color: 'var(--ink-soft)' }}>
            클릭해서 이미지 선택
          </span>
        )}
      </div>

      <TemplateFallbackNotice
        templateName="캐릭터 이미지"
        missing={charImageTemplate.missing}
      />
      <PromptBox
        prompt={charImagePrompt}
        label="ChatGPT에 붙여넣을 프롬프트"
        templateKey="charImage"
        onUse={pinTarget}
      />

      {uploadError && (
        <div className="alert-error" style={{ marginBottom: 8 }}>
          {uploadError}
        </div>
      )}

      <button
        type="button"
        className="btn-primary btn-sm"
        onClick={handleImageUpload}
        disabled={!imageFile || uploading || novel.characters.length === 0}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
        }}
      >
        {uploadDone ? (
          <>
            <Check size={12} /> 저장됨!
          </>
        ) : uploading ? (
          '업로드 중…'
        ) : (
          '이미지 저장'
        )}
      </button>
    </div>
  );
}
