'use client';
import { Check, Copy, RefreshCw, X } from 'lucide-react';
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import {
  normalizeCharacterNames,
  splitQuestionBlocks,
} from '@/lib/output-format';
import {
  discardEdit,
  followPrompt,
  resetEdit,
  restoreEdit,
  shownPrompt,
  startEdit,
  typePrompt,
} from '@/lib/prompt-edit';
import {
  DEFAULT_PROMPT_TEMPLATES,
  getPromptedCharacterNames,
  type PromptTemplateKey,
  TEMPLATE_VARIABLES,
  validatePromptTemplate,
} from '@/lib/prompts';
import { describeSaveError } from '@/lib/save-error';
import {
  effectiveInfoTarget,
  type InfoTarget,
  infoTargetOnPromptUse,
  NO_INFO_TARGET,
} from '@/lib/selection';
import { useStore } from '@/lib/store';
import type { Novel } from '@/types';

// ── Auto-generation per-character status list ──────────────────────
export type AutoGenState = 'pending' | 'running' | 'done' | 'error';
export interface AutoGenCharStatus {
  state: AutoGenState;
  message?: string;
}

export function AutoGenStatusList({
  chars,
  status,
  selected,
  onToggle,
  onRegenerate,
}: {
  chars: { id: string; name: string }[];
  status: Record<string, AutoGenCharStatus>;
  selected?: Record<string, boolean>;
  onToggle?: (id: string) => void;
  onRegenerate?: (id: string) => void;
}) {
  if (chars.length === 0) return null;
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 4,
        marginTop: 10,
      }}
    >
      {chars.map((c) => {
        const s = status[c.id];
        if (!s) return null;
        return (
          <div
            key={c.id}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              fontSize: 12,
              padding: '5px 8px',
              background: s.state === 'error' ? 'var(--danger-bg)' : 'white',
              border: '1px solid',
              borderColor:
                s.state === 'error' ? 'var(--danger-border)' : 'var(--border)',
            }}
          >
            {onToggle && (
              <input
                type="checkbox"
                checked={selected?.[c.id] ?? false}
                onChange={() => onToggle(c.id)}
                style={{ flexShrink: 0, cursor: 'pointer' }}
              />
            )}
            <span
              style={{
                width: 12,
                flexShrink: 0,
                display: 'flex',
                justifyContent: 'center',
              }}
            >
              {s.state === 'done' ? (
                <Check size={12} style={{ color: 'var(--sage)' }} />
              ) : s.state === 'error' ? (
                <X size={12} style={{ color: 'var(--crimson)' }} />
              ) : s.state === 'running' ? (
                <RefreshCw
                  size={12}
                  style={{
                    color: 'var(--gold)',
                    animation: 'spin 1s linear infinite',
                  }}
                />
              ) : null}
            </span>
            <span style={{ fontWeight: 500, flexShrink: 0 }}>{c.name}</span>
            <span
              style={{
                color:
                  s.state === 'error' ? 'var(--crimson)' : 'var(--ink-soft)',
                flex: 1,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {s.message ??
                (s.state === 'done'
                  ? '생성 완료!'
                  : s.state === 'running'
                    ? '생성 중…'
                    : '대기 중')}
            </span>
            {s.state === 'done' && onRegenerate && (
              <button
                type="button"
                className="btn-ghost"
                onClick={() => onRegenerate(c.id)}
                style={{ fontSize: 11, padding: '3px 8px', flexShrink: 0 }}
              >
                재생성
              </button>
            )}
          </div>
        );
      })}
      <style>{`@keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }`}</style>
    </div>
  );
}

// 내용의 줄 수에 맞춰 높이가 늘고 줄어드는 텍스트 상자. 높이는 내용이 정하므로
// 끌어서 조절하는 핸들은 없다. 최소 높이는 호출하는 쪽의 style.minHeight가 정한다.
export function AutoGrowTextarea(
  props: React.TextareaHTMLAttributes<HTMLTextAreaElement>
) {
  const ref = useRef<HTMLTextAreaElement>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: value가 바뀔 때마다 높이를 다시 재려고 넣은 의존성
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // 먼저 높이를 풀어야 내용이 줄었을 때 scrollHeight가 줄어든 값으로 나온다.
    // scrollHeight에는 테두리가 빠지므로, border-box 높이에 맞게 테두리 두께를 더한다.
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
  }, [props.value]);

  return (
    <textarea
      ref={ref}
      {...props}
      style={{ ...props.style, overflow: 'hidden', resize: 'none' }}
    />
  );
}

function CopyButton({
  onCopy,
  copied,
}: {
  onCopy: () => void;
  copied: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onCopy}
      className="btn-ghost"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 6,
        fontSize: 12,
        padding: '6px 12px',
      }}
    >
      {copied ? (
        <>
          <Check size={12} style={{ color: 'var(--sage)' }} /> Copied!
        </>
      ) : (
        <>
          <Copy size={12} /> Copy
        </>
      )}
    </button>
  );
}

// 저장된 커스텀 템플릿에 필수 자리표시자가 없어서 기본 템플릿으로 대체 중임을 알린다.
export function TemplateFallbackNotice({
  templateName,
  missing,
}: {
  templateName: string;
  missing: string[];
}) {
  if (missing.length === 0) return null;
  return (
    <div
      style={{
        marginBottom: 12,
        padding: '10px 14px',
        background: 'var(--danger-bg)',
        fontSize: 12,
        lineHeight: 1.6,
        color: 'var(--crimson)',
      }}
    >
      저장된 {templateName} 템플릿에 {missing.map((m) => `{{${m}}}`).join(', ')}{' '}
      자리가 없어서, 지금은 기본 템플릿으로 대신 만들고 있어요.
    </div>
  );
}

// 저장된 템플릿을 {{자리표시자}}가 보이는 원본 그대로 편집한다. 화면에 조립된
// 프롬프트에서 자리표시자를 역추적하지 않고 입력한 원본을 그대로 저장하며, 필수
// 자리표시자가 빠졌거나 정의되지 않은 자리표시자가 있으면 저장하지 못한다.
export function TemplateEditor({
  templateKey,
}: {
  templateKey: PromptTemplateKey;
}) {
  const { promptTemplates, savePromptTemplate, resetPromptTemplate } =
    useStore();
  const stored = promptTemplates[templateKey];
  const base = stored ?? DEFAULT_PROMPT_TEMPLATES[templateKey];
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(base);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    setDraft(base);
  }, [base]);

  const { missing, unknown } = validatePromptTemplate(templateKey, draft);
  const canSave =
    draft.trim() !== '' &&
    draft !== base &&
    missing.length === 0 &&
    unknown.length === 0;
  const formatManagedByCode =
    templateKey === 'dq' ||
    templateKey === 'composition' ||
    templateKey === 'grammar';

  const handleSave = async () => {
    setError('');
    try {
      await savePromptTemplate(templateKey, draft);
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (e) {
      setError(String(e));
    }
  };

  const handleReset = async () => {
    if (!window.confirm('저장된 양식을 지우고 기본 양식으로 되돌릴까요?'))
      return;
    setError('');
    try {
      await resetPromptTemplate(templateKey);
    } catch (e) {
      setError(String(e));
    }
  };

  return (
    <div style={{ marginTop: 8 }}>
      <button
        type="button"
        className="btn-ghost"
        onClick={() => setOpen((v) => !v)}
        style={{ fontSize: 12, padding: '6px 12px' }}
      >
        {open ? '양식 편집 닫기' : '양식 편집'}
      </button>
      {open && (
        <div
          style={{
            marginTop: 8,
            padding: 16,
            background: 'var(--parchment)',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          <div
            style={{ fontSize: 12, lineHeight: 1.6, color: 'var(--ink-soft)' }}
          >
            여기서 저장한 양식은 모든 소설에 공통으로 적용돼요.
            {formatManagedByCode &&
              ' 출력 형식(구분선·코드블럭 등)은 코드가 프롬프트 뒤에 자동으로 붙이니 여기에는 적지 않아도 돼요.'}
          </div>
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 2,
              fontSize: 12,
              color: 'var(--ink-soft)',
            }}
          >
            {TEMPLATE_VARIABLES[templateKey].map((v) => (
              <div key={v.name}>
                <code>{`{{${v.name}}}`}</code> — {v.label}
                {v.required && (
                  <span style={{ color: 'var(--crimson)' }}> · 필수</span>
                )}
              </div>
            ))}
          </div>
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            className="input-field"
            style={{
              fontSize: 12,
              lineHeight: 1.7,
              height: 260,
              width: '100%',
              resize: 'vertical',
              fontFamily: 'DM Sans, sans-serif',
              boxSizing: 'border-box',
            }}
          />
          {missing.length > 0 && (
            <div style={{ fontSize: 12, color: 'var(--crimson)' }}>
              필수 자리표시자가 빠졌어요:{' '}
              {missing.map((m) => `{{${m}}}`).join(', ')}
            </div>
          )}
          {unknown.length > 0 && (
            <div style={{ fontSize: 12, color: 'var(--crimson)' }}>
              알 수 없는 자리표시자예요 (오타인지 확인해주세요):{' '}
              {unknown.map((m) => `{{${m}}}`).join(', ')}
            </div>
          )}
          {error && (
            <div style={{ fontSize: 12, color: 'var(--crimson)' }}>{error}</div>
          )}
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className="btn-primary btn-sm"
              onClick={handleSave}
              disabled={!canSave}
            >
              {saved ? 'Saved!' : '양식 저장'}
            </button>
            {stored !== undefined && (
              <button
                type="button"
                className="btn-ghost btn-sm"
                onClick={handleReset}
              >
                기본 양식으로 되돌리기
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// 화면에 떠 있는 프롬프트 상자(한 번에 하나)의 편집 상태. 선택이나 단계를 바꾸는 곳에서
// 고친 내용을 버려도 되는지 물어볼 때 쓴다.
export interface PromptEditGuard {
  edited: boolean;
  discard: () => void;
  message?: string;
}

export const PromptEditContext = createContext<
  React.RefObject<PromptEditGuard | null>
>({ current: null });

// 버려도 되면(고친 것이 없거나 사용자가 확인하면) true.
export function confirmPromptChange(
  guard: React.RefObject<PromptEditGuard | null>
): boolean {
  if (
    guard.current?.edited &&
    !window.confirm(
      guard.current.message ??
        '고친 프롬프트가 있어요. 계속하면 고친 내용이 사라져요. 계속할까요?'
    )
  )
    return false;
  guard.current?.discard();
  return true;
}

export function useConfirmPromptChange() {
  const guard = useContext(PromptEditContext);
  return () => confirmPromptChange(guard);
}

// popstate는 등록한 순서대로 전달된다(capture도 소용없다). 탭·단계를 바꾸는 리스너는
// 컴포넌트가 뜬 뒤에 등록되므로, 모듈을 읽을 때 먼저 등록해 두어야 막을 수 있다.
let beforePopState: ((e: PopStateEvent) => void) | null = null;
if (typeof window !== 'undefined') {
  window.addEventListener('popstate', (e) => beforePopState?.(e));
}

// 고친 내용이 있는 동안 새로고침·창 닫기와 뒤로가기·앞으로가기 전에 묻는다.
// 새로고침의 안내 문구는 브라우저가 정한다.
export function useAskBeforeLeaving(
  edited: boolean,
  guard: React.RefObject<PromptEditGuard | null>
) {
  useEffect(() => {
    if (!edited) return;
    const url = window.location.href;
    // 아직 없는 브라우저도 있다(없으면 아래에서 pushState로 돌아온다).
    const nav = (
      window as {
        navigation?: {
          currentEntry: { key: string } | null;
          traverseTo: (key: string) => { finished: Promise<unknown> };
        };
      }
    ).navigation;
    const key = nav?.currentEntry?.key;

    const onUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    // popstate는 주소가 이미 바뀐 뒤에 온다. 취소하면 탭·단계를 바꾸는 다른 리스너가
    // 받지 못하게 막고 원래 주소로 돌아온다.
    beforePopState = (e) => {
      if (window.location.href === url || confirmPromptChange(guard)) return;
      e.stopImmediatePropagation();
      if (nav && key) nav.traverseTo(key).finished.catch(() => {});
      else window.history.pushState(null, '', url);
    };
    window.addEventListener('beforeunload', onUnload);
    return () => {
      window.removeEventListener('beforeunload', onUnload);
      beforePopState = null;
    };
  }, [edited, guard]);
}

export function PromptBox({
  prompt,
  label,
  templateKey,
  appendix,
  onUse,
}: {
  prompt: string;
  label?: string;
  // 지정하면 프롬프트 아래에 해당 템플릿의 원본 편집 화면이 붙는다. 위 텍스트 상자의
  // 수정은 이번 복사에만 쓰이고 템플릿에는 저장되지 않는다.
  templateKey?: PromptTemplateKey;
  // 템플릿과 별개로 코드가 소유하는 출력 형식 안내. 복사할 때 프롬프트 뒤에
  // 붙고, 편집·템플릿 저장 대상이 아니다.
  appendix?: string;
  // 프롬프트를 복사·수정할 때 부른다. 결과를 저장할 대상을 고정하는 데 쓴다.
  onUse?: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const [state, setState] = useState(() => startEdit(prompt));

  // 원본 prompt가 바뀌면 새 프롬프트를 보여준다. 고친 내용은 다시 불러올 수 있다.
  const current = followPrompt(state, prompt);
  if (current !== state) setState(current);
  const value = shownPrompt(current);
  const edited = current.edit !== null;
  const fullText = appendix ? `${value}\n\n${appendix}` : value;

  const guard = useContext(PromptEditContext);
  useEffect(() => {
    guard.current = { edited, discard: () => setState(discardEdit) };
    return () => {
      guard.current = null;
    };
  }, [guard, edited]);
  useAskBeforeLeaving(edited, guard);

  const handleCopy = async () => {
    onUse?.();
    try {
      await navigator.clipboard.writeText(fullText);
    } catch {
      setCopied(false);
      setCopyFailed(true);
      return;
    }
    setCopyFailed(false);
    setCopied(true);
    setTimeout(() => setCopied(false), 3000);
  };

  return (
    <div style={{ marginBottom: 16 }}>
      {label && (
        <div
          style={{
            fontSize: 11,
            letterSpacing: '0.07em',
            textTransform: 'uppercase',
            color: 'var(--ink-soft)',
            marginBottom: 6,
          }}
        >
          {label}
        </div>
      )}
      <div style={{ position: 'relative' }}>
        <textarea
          value={value}
          onChange={(e) => {
            const text = e.target.value;
            setState((s) => typePrompt(s, text));
            onUse?.();
          }}
          onCopy={onUse}
          className="input-field"
          style={{
            background: 'var(--parchment)',
            padding: '14px 16px',
            fontSize: 12,
            lineHeight: 1.7,
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
            margin: 0,
            height: 300,
            width: '100%',
            resize: 'vertical',
            fontFamily: 'DM Sans, sans-serif',
            boxSizing: 'border-box',
          }}
        />
        <div
          style={{
            position: 'absolute',
            top: 8,
            right: 8,
            display: 'flex',
            gap: 6,
          }}
        >
          <CopyButton onCopy={handleCopy} copied={copied} />
        </div>
      </div>

      {edited && (
        <div style={editNoticeStyle}>
          <span>
            수정됨 — 고친 내용은 이번 복사에만 쓰이고 저장되지 않아요.
          </span>
          <button
            type="button"
            className="btn-ghost btn-sm"
            onClick={() => setState(resetEdit)}
          >
            원래대로
          </button>
        </div>
      )}
      {current.lost !== null && (
        <div style={editNoticeStyle}>
          <span>프롬프트를 새로 만들었어요. 전에 고친 내용은 남아 있어요.</span>
          <button
            type="button"
            className="btn-ghost btn-sm"
            onClick={() => {
              setState(restoreEdit);
              onUse?.();
            }}
          >
            고친 내용 다시 불러오기
          </button>
        </div>
      )}
      {copyFailed && (
        <div role="alert" className="alert-error" style={{ marginTop: 8 }}>
          <div style={{ marginBottom: 8 }}>
            복사하지 못했어요. 아래 글을 눌러 전체 선택한 뒤 직접 복사해주세요
            (Ctrl+C, 맥은 ⌘C).
          </div>
          <textarea
            readOnly
            aria-label="직접 복사할 프롬프트"
            value={fullText}
            onFocus={(e) => e.currentTarget.select()}
            onCopy={onUse}
            className="input-field"
            style={{ fontSize: 12, height: 120, width: '100%' }}
          />
        </div>
      )}

      {appendix && (
        <div style={{ marginTop: 8 }}>
          <div
            style={{
              fontSize: 11,
              color: 'var(--ink-soft)',
              marginBottom: 4,
            }}
          >
            출력 형식 — 복사할 때 프롬프트 뒤에 자동으로 함께 들어가요
          </div>
          <pre
            style={{
              margin: 0,
              padding: '12px 16px',
              background: 'var(--cream)',
              color: 'var(--ink-soft)',
              fontSize: 11,
              lineHeight: 1.6,
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              fontFamily: 'DM Sans, sans-serif',
            }}
          >
            {appendix}
          </pre>
        </div>
      )}

      {templateKey && <TemplateEditor templateKey={templateKey} />}

      {copied && (
        // biome-ignore lint/a11y/noStaticElementInteractions: backdrop dismiss overlay, not a keyboard-operable widget
        // biome-ignore lint/a11y/useKeyWithClickEvents: backdrop dismiss overlay, not a keyboard-operable widget
        <div
          onClick={() => setCopied(false)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 200,
            background: 'var(--overlay-strong)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            animation: 'fadeIn 0.2s ease',
          }}
        >
          {/* biome-ignore lint/a11y/noStaticElementInteractions: stops backdrop click from bubbling, not itself interactive */}
          {/* biome-ignore lint/a11y/useKeyWithClickEvents: stops backdrop click from bubbling, not itself interactive */}
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              background: 'var(--parchment)',
              border: '1px solid var(--border)',
              padding: '40px 48px',
              maxWidth: 420,
              width: '90%',
              textAlign: 'center',
              boxShadow: '0 20px 60px rgba(0,0,0,0.3)',
              animation: 'slideUp 0.2s ease',
            }}
          >
            <div
              style={{
                width: 48,
                height: 48,
                borderRadius: '50%',
                background: 'var(--sage-tint)',
                border: '1px solid var(--sage)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                margin: '0 auto 20px',
              }}
            >
              <Check size={22} style={{ color: 'var(--sage)' }} />
            </div>
            <p
              className="serif"
              style={{ fontSize: 22, fontWeight: 300, margin: '0 0 8px' }}
            >
              클립보드에 복사됐어요!
            </p>
            <p
              style={{
                fontSize: 13,
                color: 'var(--ink-soft)',
                margin: '0 0 28px',
              }}
            >
              ChatGPT에 붙여넣고 결과를 받아오세요.
            </p>
            <button
              type="button"
              onClick={() => setCopied(false)}
              className="btn-primary"
              style={{ fontSize: 13, padding: '10px 28px' }}
            >
              확인
            </button>
          </div>
        </div>
      )}
      <style>{`
				@keyframes fadeIn { from { opacity: 0; } to { opacity: 1; } }
				@keyframes slideUp { from { opacity: 0; transform: translateY(16px); } to { opacity: 1; transform: translateY(0); } }
			`}</style>
    </div>
  );
}

const editNoticeStyle = {
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: 8,
  marginTop: 8,
  fontSize: 12,
  color: 'var(--ink-soft)',
} as const;

const saveBoxStyle = {
  marginTop: 20,
  padding: 16,
  background: 'var(--parchment)',
  border: '1px solid var(--border)',
} as const;

export const saveLabelStyle = {
  fontSize: 11,
  letterSpacing: '0.08em',
  textTransform: 'uppercase' as const,
  color: 'var(--ink-soft)',
  marginBottom: 10,
};

function SaveButton({
  saved,
  saving = false,
}: {
  saved: boolean;
  saving?: boolean;
}) {
  if (saving) return <>저장 중…</>;
  return saved ? (
    <>
      <Check size={12} /> Saved!
    </>
  ) : (
    <>저장</>
  );
}

// ② 구도 프롬프트 결과 일괄 저장
export function SaveCompositionBox({
  novel,
  compPartId,
  onType,
}: {
  novel: Novel;
  compPartId: string;
  onType: () => void;
}) {
  const { updateDQ, watchSave } = useStore();
  const [value, setValue] = useState('');
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');

  const part = novel.parts.find((p) => p.id === compPartId);
  const dqs = part?.discussionQuestions ?? [];
  // 붙여넣은 글이 있으면 챕터가 없어져도 상자를 남겨 둔다.
  if (dqs.length === 0 && !value) return null;

  // === 구분자로 자동 파싱. 프롬프트가 등록된 캐릭터는 등록된 이름 그대로 저장한다.
  const promptedNames = getPromptedCharacterNames(novel.characters);
  const parsed = splitQuestionBlocks(value).map((item) =>
    normalizeCharacterNames(item, promptedNames)
  );

  const countMatch = parsed.length === dqs.length;

  const handleSaveAll = async () => {
    if (saving) return;
    const submitted = value;
    setSaving(true);
    setSaveError('');
    let done = 0;
    const reportLost = watchSave(novel.id);
    try {
      for (let i = 0; i < dqs.length; i++) {
        if (!parsed[i]) continue;
        try {
          await updateDQ(novel.id, compPartId, dqs[i].id, {
            compositionPrompt: parsed[i],
          });
          done++;
        } catch (e) {
          // 입력은 그대로 두어 다시 시도할 수 있게 한다. 앞 항목은 이미 저장됐다.
          reportLost(e);
          setSaveError(
            `Q${i + 1}번 저장에 실패했어요 (앞서 ${done}개는 저장됨). ${describeSaveError(e)}`
          );
          return;
        }
      }
      setSaved(true);
      setTimeout(() => {
        setSaved(false);
        setValue((current) => (current === submitted ? '' : current));
      }, 1500);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={saveBoxStyle}>
      <div style={saveLabelStyle}>구도 프롬프트 일괄 저장</div>
      <p
        style={{
          fontSize: 11,
          color: 'var(--ink-soft)',
          margin: '0 0 10px',
          lineHeight: 1.6,
        }}
      >
        ChatGPT 결과 전체를 붙여넣으면 <code>===</code> 구분자 기준으로 자동
        분할해서 각 DQ에 저장합니다.
      </p>
      <textarea
        className="input-field"
        value={value}
        onChange={(e) => {
          setValue(e.target.value);
          onType();
        }}
        placeholder={`ChatGPT 결과 전체 붙여넣기\n(=== 구분선 포함)`}
        style={{ fontSize: 12, minHeight: 120, marginBottom: 10 }}
      />

      {!part && (
        <div className="alert-error" style={{ marginBottom: 8 }}>
          저장할 챕터가 선택되지 않았어요. 챕터를 다시 선택해 주세요
        </div>
      )}

      {part && parsed.length > 0 && (
        <div style={{ marginBottom: 12 }}>
          {!countMatch && (
            <div className="alert-error" style={{ marginBottom: 8 }}>
              ⚠ 분할된 항목 {parsed.length}개 / DQ {dqs.length}개 — 수가 맞지
              않아요
            </div>
          )}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {dqs.map((dq, i) => (
              <div
                key={dq.id}
                style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}
              >
                <div
                  style={{
                    flexShrink: 0,
                    fontSize: 11,
                    fontWeight: 600,
                    color: parsed[i] ? 'var(--sage)' : 'var(--ink-soft)',
                    paddingTop: 5,
                    width: 28,
                  }}
                >
                  Q{i + 1}
                </div>
                <div
                  style={{
                    flex: 1,
                    padding: '5px 8px',
                    fontSize: 11,
                    lineHeight: 1.5,
                    color: 'var(--ink-soft)',
                    background: parsed[i] ? 'var(--sage-tint)' : 'white',
                    border: '1px solid',
                    borderColor: parsed[i] ? 'var(--sage)' : 'var(--border)',
                    maxHeight: 56,
                    overflow: 'hidden',
                  }}
                >
                  {parsed[i] ? (
                    parsed[i].slice(0, 100) +
                    (parsed[i].length > 100 ? '…' : '')
                  ) : (
                    <span style={{ opacity: 0.4 }}>(매칭 없음)</span>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {saveError && (
        <div className="alert-error" style={{ marginBottom: 8 }}>
          {saveError}
        </div>
      )}

      {parsed.length > 0 && (
        <button
          type="button"
          className="btn-primary btn-sm"
          onClick={handleSaveAll}
          disabled={!countMatch || saved || saving}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
          }}
        >
          <SaveButton saved={saved} saving={saving} />
        </button>
      )}
    </div>
  );
}

const NO_TARGET_MESSAGE =
  '저장할 캐릭터가 선택되지 않았어요. 캐릭터를 다시 선택해 주세요 (없으면 ⓪-0에서 등록)';

// 고른 항목이 없어졌을 때 선택칸이 "선택 안 됨"을 보여 주는 자리.
export function ReselectOption() {
  return (
    <option value="" disabled>
      — 다시 선택해 주세요 —
    </option>
  );
}

// ⓪-1 캐릭터 정보 결과 저장
export function SaveCharInfoBox({
  novel,
  pinRef,
}: {
  novel: Novel;
  // 위 프롬프트를 복사할 때 저장 대상을 정할 수 있게 함수를 넘겨 둔다. 인자는 그
  // 프롬프트에 담긴 캐릭터 이름이다.
  pinRef: React.RefObject<(ticked: string[]) => void>;
}) {
  const { updateCharacter, manualPins, setManualPin } = useStore();
  const pin = manualPins.charInfo;
  const setPin = (next: React.SetStateAction<InfoTarget>) =>
    setManualPin('charInfo', next);
  const target = effectiveInfoTarget(novel.characters, pin.name, (c) => c.name);
  const charName = target?.name ?? '';
  const [value, setValue] = useState('');
  pinRef.current = (ticked) =>
    setPin((current) =>
      infoTargetOnPromptUse(current, ticked, value.trim() !== '')
    );
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');

  if (novel.characters.length === 0) return null;

  const handleSave = async () => {
    if (!value.trim() || saving) return;
    const submitted = value;
    const submittedPin = pin;
    const char = novel.characters.find((c) => c.name === charName);
    if (!char) {
      setSaveError(
        pin.name ? NO_TARGET_MESSAGE : '저장할 캐릭터를 선택해 주세요'
      );
      return;
    }
    setSaving(true);
    setSaveError('');
    try {
      await updateCharacter(novel.id, char.id, { info: value.trim() });
      setSaved(true);
      setTimeout(() => {
        setSaved(false);
        // 다음 결과가 방금 저장한 캐릭터를 덮어쓰지 않도록 대상을 비운다. 그 사이
        // 직접 고른 것이 있으면 둔다.
        setPin((current) =>
          current === submittedPin ? NO_INFO_TARGET : current
        );
        setValue((current) => (current === submitted ? '' : current));
      }, 1500);
    } catch (e) {
      setSaveError(describeSaveError(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={saveBoxStyle}>
      <div style={saveLabelStyle}>캐릭터 정보 저장</div>
      <select
        value={charName}
        onChange={(e) => {
          const name = e.target.value;
          setPin((current) => ({ ...current, name, byUser: true }));
          setSaveError('');
        }}
        className="input-field"
        style={{ fontSize: 12, marginBottom: 8 }}
      >
        {!target &&
          (pin.name ? (
            <ReselectOption />
          ) : (
            <option value="" disabled>
              — 저장할 캐릭터를 선택해 주세요 —
            </option>
          ))}
        {novel.characters.map((c) => (
          <option key={c.id} value={c.name}>
            {c.name}
          </option>
        ))}
      </select>
      <textarea
        className="input-field"
        value={value}
        onChange={(e) => {
          setValue(e.target.value);
          // 캐릭터가 한 명뿐이라 정해진 대상은 고정해 둔다(그 캐릭터가 지워졌을 때
          // 다른 캐릭터로 옮겨 가지 않게).
          if (!pin.name && charName) {
            setPin((current) => ({ ...current, name: charName }));
          }
        }}
        placeholder="ChatGPT에서 생성된 캐릭터 정보를 붙여넣기"
        style={{ fontSize: 12, minHeight: 80, marginBottom: 8 }}
      />
      <button
        type="button"
        className="btn-primary btn-sm"
        onClick={handleSave}
        disabled={!value.trim() || saved || saving}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
        }}
      >
        <SaveButton saved={saved} saving={saving} />
      </button>
      {saveError && (
        <div className="alert-error" style={{ marginTop: 8 }}>
          {saveError}
        </div>
      )}
    </div>
  );
}

// ⓪-2 캐릭터 프롬프트 결과 저장
export function SaveCharPromptBox({
  novel,
  charName,
  onType,
}: {
  novel: Novel;
  charName: string;
  onType: () => void;
}) {
  const { updateCharacter } = useStore();
  const [value, setValue] = useState('');
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');

  const handleSave = async () => {
    if (!value.trim() || saving) return;
    const submitted = value;
    const char = novel.characters.find((c) => c.name === charName);
    if (!char) {
      setSaveError(NO_TARGET_MESSAGE);
      return;
    }
    setSaving(true);
    setSaveError('');
    try {
      await updateCharacter(novel.id, char.id, { textPrompt: value.trim() });
      setSaved(true);
      setTimeout(() => {
        setSaved(false);
        setValue((current) => (current === submitted ? '' : current));
      }, 1500);
    } catch (e) {
      setSaveError(describeSaveError(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={saveBoxStyle}>
      <div style={saveLabelStyle}>캐릭터 프롬프트 저장</div>
      <textarea
        className="input-field"
        value={value}
        onChange={(e) => {
          setValue(e.target.value);
          onType();
        }}
        placeholder="ChatGPT에서 생성된 캐릭터 프롬프트를 붙여넣기"
        style={{ fontSize: 12, minHeight: 80, marginBottom: 8 }}
      />
      <button
        type="button"
        className="btn-primary btn-sm"
        onClick={handleSave}
        disabled={!value.trim() || saving}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
        }}
      >
        <SaveButton saved={saved} saving={saving} />
      </button>
      {saveError && (
        <div className="alert-error" style={{ marginTop: 8 }}>
          {saveError}
        </div>
      )}
    </div>
  );
}
