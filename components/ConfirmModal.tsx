'use client';
import { useEffect } from 'react';
import { createPortal } from 'react-dom';

interface Props {
  title: string;
  message: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

// 사이드바는 모바일에서 transform이 걸려 있어 fixed 기준이 어긋나므로 body에 포탈한다.
export default function ConfirmModal({
  title,
  message,
  confirmLabel = '확인',
  cancelLabel = '취소',
  danger = false,
  onConfirm,
  onCancel,
}: Props) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);

  return createPortal(
    // biome-ignore lint/a11y/noStaticElementInteractions: backdrop dismiss overlay, not a keyboard-operable widget
    // biome-ignore lint/a11y/useKeyWithClickEvents: backdrop dismiss overlay (Escape handled on window)
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
      className="modal-overlay"
      style={{ zIndex: 200 }}
    >
      <div
        className="card fade-up"
        role="alertdialog"
        aria-modal="true"
        aria-label={title}
        style={{
          width: '100%',
          maxWidth: 400,
          padding: 24,
          maxHeight: '100%',
          overflow: 'auto',
        }}
      >
        <h2
          className="serif"
          style={{ fontSize: 20, fontWeight: 400, margin: '0 0 12px' }}
        >
          {title}
        </h2>
        <div
          style={{
            fontSize: 13,
            lineHeight: 1.6,
            color: 'var(--ink-soft)',
            marginBottom: 22,
            wordBreak: 'keep-all',
            overflowWrap: 'anywhere',
          }}
        >
          {message}
        </div>
        <div
          style={{
            display: 'flex',
            gap: 8,
            justifyContent: 'flex-end',
            flexWrap: 'wrap',
          }}
        >
          <button
            type="button"
            className="btn-ghost"
            onClick={onCancel}
            style={{ flex: '1 1 120px', minHeight: 40 }}
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            className="btn-primary"
            onClick={onConfirm}
            style={{
              flex: '1 1 120px',
              minHeight: 40,
              ...(danger ? { background: 'var(--crimson)' } : {}),
            }}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
