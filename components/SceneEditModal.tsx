'use client';
import { Download, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { pickMentionedCharacters } from '@/lib/prompts';
import { MAX_SCENE_VERSIONS, sceneVersionsOf } from '@/lib/scene-versions';
import type {
  Character,
  DiscussionQuestion,
  SceneSlot,
  SceneVersion,
} from '@/types';
import {
  confirmPromptChange,
  type PromptEditGuard,
  useAskBeforeLeaving,
} from './ManualPanel/shared';

interface Props {
  title: string;
  dq: DiscussionQuestion;
  slot: SceneSlot;
  // 저장된 이 장면의 프롬프트
  prompt: string;
  characters: Character[];
  running: boolean;
  failure?: string;
  // 전체 자동 생성 중이거나 소설을 다 읽지 못해 새 요청을 받을 수 없다.
  disabled: boolean;
  onFeedback: (baseImageUrl: string, feedback: string) => void;
  // 저장하지 못하면 이유를 담아 던진다.
  onPrompt: (text: string) => Promise<void>;
  onSelect: (url: string) => Promise<void>;
  onClose: () => void;
}

const originOf = (v: SceneVersion) =>
  v.feedback
    ? `피드백: ${v.feedback}`
    : v.prompt
      ? '프롬프트로 새로 만든 사진'
      : '처음 만든 사진';

// 장면 사진 한 장을 크게 보며 고치는 창. 보고 있는 사진에 피드백을 주는 것이 기본이고,
// 프롬프트를 바꿔 처음부터 다시 만들기는 접어 둔다. 부모에 transform이 걸린 곳이
// 있을 수 있어 body에 포탈한다.
export default function SceneEditModal({
  title,
  dq,
  slot,
  prompt,
  characters,
  running,
  failure,
  disabled,
  onFeedback,
  onPrompt,
  onSelect,
  onClose,
}: Props) {
  const versions = sceneVersionsOf(dq, slot);
  const currentUrl = dq.sceneImages?.[slot]?.url;
  const newestUrl = versions.at(-1)?.url;

  const [viewUrl, setViewUrl] = useState<string | null>(null);
  const [feedback, setFeedback] = useState('');
  // 마지막으로 보낸 피드백
  const [sent, setSent] = useState('');
  // 고치지 않았으면 null — 저장된 프롬프트를 그대로 보여준다.
  const [promptEdit, setPromptEdit] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  // 새 사진이 도착하면 그 사진을 보여주고, 보낸 피드백은 비운다(새로 적던 글은 둔다).
  const [seenUrl, setSeenUrl] = useState(newestUrl);
  if (seenUrl !== newestUrl) {
    setSeenUrl(newestUrl);
    setViewUrl(null);
    if (feedback.trim() === sent) setFeedback('');
  }

  const shown =
    versions.find((v) => v.url === viewUrl) ??
    versions.find((v) => v.url === currentUrl);
  const promptText = promptEdit ?? prompt;
  const blocked = disabled || running || saving;
  const names = pickMentionedCharacters(promptText, characters).map(
    (c) => c.name
  );

  // 보낸 피드백은 결과를 기다리는 동안 묻지 않고 닫을 수 있다.
  const edited =
    promptEdit !== null ||
    (feedback.trim() !== '' && !(running && feedback.trim() === sent));
  const guard = useRef<PromptEditGuard | null>(null);
  useEffect(() => {
    guard.current = {
      edited,
      discard: onClose,
      message: '적던 내용이 있어요. 닫으면 사라져요. 닫을까요?',
    };
  });
  useAskBeforeLeaving(edited, guard);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing) confirmPromptChange(guard);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const save = async (action: () => Promise<void>) => {
    setError('');
    setSaving(true);
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  return createPortal(
    // biome-ignore lint/a11y/noStaticElementInteractions: backdrop dismiss overlay, not a keyboard-operable widget
    // biome-ignore lint/a11y/useKeyWithClickEvents: backdrop dismiss overlay (Escape handled on window)
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) confirmPromptChange(guard);
      }}
      className="modal-overlay"
      style={{ zIndex: 200 }}
    >
      <div
        className="card fade-up"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        style={{
          width: '100%',
          maxWidth: 760,
          maxHeight: '100%',
          padding: 20,
          overflow: 'auto',
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: 12,
          }}
        >
          <h2
            className="serif"
            style={{ fontSize: 18, fontWeight: 400, margin: 0 }}
          >
            {title}
          </h2>
          <button
            type="button"
            className="btn-ghost"
            aria-label="닫기"
            onClick={() => confirmPromptChange(guard)}
            style={{ display: 'flex', padding: 8 }}
          >
            <X size={14} />
          </button>
        </div>

        {(shown || running) && (
          <div style={{ position: 'relative' }}>
            {shown ? (
              // biome-ignore lint/performance/noImgElement: dynamic Blob URL, not eligible for next/image optimization
              <img
                src={shown.url}
                alt={`${title} 크게 보기`}
                style={{
                  width: '100%',
                  aspectRatio: '16/9',
                  objectFit: 'contain',
                  display: 'block',
                  background: 'var(--parchment)',
                  border: '1px solid var(--border)',
                  opacity: running ? 0.4 : 1,
                }}
              />
            ) : (
              <div
                className="loading-shimmer"
                style={{ width: '100%', aspectRatio: '16/9' }}
              />
            )}
            {running && (
              <div role="status" style={runningNoticeStyle}>
                새 사진을 만드는 중… 창을 닫아도 계속돼요.
              </div>
            )}
          </div>
        )}

        {shown && (
          <div style={rowStyle}>
            <span
              style={{ flex: '1 1 200px', wordBreak: 'break-word' }}
              title={shown.prompt}
            >
              {originOf(shown)}
            </span>
            {shown.url !== currentUrl && (
              <button
                type="button"
                className="btn-primary btn-sm"
                disabled={blocked}
                onClick={() =>
                  save(async () => {
                    await onSelect(shown.url);
                    setViewUrl(null);
                  })
                }
              >
                이 사진으로 되돌리기
              </button>
            )}
            <a
              href={shown.url}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-ghost btn-sm"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 4,
                textDecoration: 'none',
              }}
            >
              <Download size={11} /> 원본 열기
            </a>
          </div>
        )}

        {versions.length > 1 && (
          <>
            <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
              {versions.map((v, i) => (
                <button
                  type="button"
                  key={v.url}
                  aria-label={`${i + 1}번째 사진 보기${v.url === currentUrl ? ' (사용 중)' : ''}`}
                  aria-pressed={v.url === shown?.url}
                  title={originOf(v)}
                  onClick={() => setViewUrl(v.url)}
                  style={{
                    flex: `0 1 ${100 / MAX_SCENE_VERSIONS}%`,
                    minWidth: 0,
                    padding: 0,
                    background: 'none',
                    cursor: 'pointer',
                    border: '2px solid',
                    borderColor:
                      v.url === shown?.url ? 'var(--gold)' : 'var(--border)',
                  }}
                >
                  {/* biome-ignore lint/performance/noImgElement: dynamic Blob URL, not eligible for next/image optimization */}
                  <img
                    src={v.url}
                    alt=""
                    style={{
                      width: '100%',
                      aspectRatio: '16/9',
                      objectFit: 'cover',
                      display: 'block',
                    }}
                  />
                  <span
                    style={{
                      display: 'block',
                      padding: '3px 0',
                      fontSize: 10,
                      color: 'var(--ink-soft)',
                    }}
                  >
                    {v.url === currentUrl ? '사용 중' : i + 1}
                  </span>
                </button>
              ))}
            </div>
            <p style={hintStyle}>
              최근 {MAX_SCENE_VERSIONS}장까지 보관하고, 오래된 사진부터
              지워져요.
            </p>
          </>
        )}

        {(error || (!running && failure)) && (
          <div className="alert-error" style={{ marginTop: 12 }}>
            {error || failure}
          </div>
        )}

        {shown && (
          <div style={{ marginTop: 16 }}>
            <label htmlFor="scene-feedback" style={labelStyle}>
              {shown.url === currentUrl
                ? '이 사진을 어떻게 고칠까요?'
                : '지금 보고 있는 이전 사진을 어떻게 고칠까요?'}
            </label>
            <textarea
              id="scene-feedback"
              className="input-field"
              value={feedback}
              disabled={running}
              placeholder="예: Anna 표정을 더 밝게, 배경은 밤으로"
              onChange={(e) => setFeedback(e.target.value)}
              style={{ ...textareaStyle, height: 80 }}
            />
            <button
              type="button"
              className="btn-gold btn-sm"
              disabled={blocked || !feedback.trim()}
              onClick={() => {
                setError('');
                setSent(feedback.trim());
                onFeedback(shown.url, feedback.trim());
              }}
            >
              이 사진 고치기
            </button>
          </div>
        )}

        <details
          open={!shown && !running ? true : undefined}
          style={{ marginTop: 16 }}
        >
          <summary style={{ ...labelStyle, cursor: 'pointer' }}>
            프롬프트로 처음부터 다시 만들기
          </summary>
          <textarea
            aria-label="장면 프롬프트"
            className="input-field"
            value={promptText}
            disabled={running || saving}
            onChange={(e) =>
              setPromptEdit(e.target.value === prompt ? null : e.target.value)
            }
            style={{ ...textareaStyle, height: 160 }}
          />
          <p style={{ ...hintStyle, margin: '0 0 10px' }}>
            함께 보낼 캐릭터: {names.length > 0 ? names.join(', ') : '없음'} —
            이름을 {'{이름}'}처럼 중괄호로 감싸야 캐릭터 그림이 함께 들어가요.
            피드백으로 고친 내용은 프롬프트에 들어 있지 않아요.
          </p>
          <button
            type="button"
            className="btn-ghost btn-sm"
            disabled={blocked || !promptText.trim()}
            onClick={() =>
              save(async () => {
                await onPrompt(promptText);
                setPromptEdit(null);
              })
            }
          >
            {saving ? '저장 중…' : '이 프롬프트로 다시 만들기'}
          </button>
        </details>
      </div>
    </div>,
    document.body
  );
}

const labelStyle = { fontSize: 12, color: 'var(--ink-soft)' } as const;

const hintStyle = {
  fontSize: 11,
  color: 'var(--ink-soft)',
  margin: '6px 0 0',
} as const;

const rowStyle = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  flexWrap: 'wrap',
  marginTop: 8,
  fontSize: 12,
  color: 'var(--ink-soft)',
} as const;

const textareaStyle = {
  margin: '6px 0 8px',
  fontSize: 13,
  lineHeight: 1.6,
  resize: 'vertical',
  boxSizing: 'border-box',
} as const;

const runningNoticeStyle = {
  position: 'absolute',
  inset: 0,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  fontSize: 13,
  color: 'var(--ink)',
} as const;
