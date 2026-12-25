'use client';
import { BookOpen, Plus, Trash2, X } from 'lucide-react';
import { useRef, useState } from 'react';
import ConfirmModal from '@/components/ConfirmModal';
import { createInflightByKey } from '@/lib/inflight';
import { describeSaveError } from '@/lib/save-error';
import { useStore } from '@/lib/store';
import { withTimeout } from '@/lib/withTimeout';

const ADD_TIMEOUT_MS = 15000;

// 시간 초과 안내의 앞부분. 어느 생성의 안내인지 구분하려고 제목을 넣는다.
const addLabel = (name: string) => `"${name}" 소설 저장`;

interface Props {
  open: boolean;
  onNavigate: () => void;
}

// 선택하지 않은 v2 소설은 parts가 비어 있어 partCounts의 수를 받는다.
const partLabel = (count: number) => (count > 0 ? `${count}pts` : 'setup');

export default function Sidebar({ open, onNavigate }: Props) {
  const {
    novels,
    partCounts,
    listStatus,
    activeNovelId,
    deleteNovel,
    setActiveNovel,
    addNovel,
  } = useStore();
  const [showAdd, setShowAdd] = useState(false);
  const [title, setTitle] = useState('');
  // 늦게 끝난 생성이 그때의 입력값을 볼 수 있게 둔다.
  const titleRef = useRef(title);
  titleRef.current = title;
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState('');
  // 제목별로 아직 끝나지 않은 생성. 다시 눌러도 새 소설을 또 만들지 않는다.
  const [creating] = useState(() => createInflightByKey<void>());
  const [deleteTarget, setDeleteTarget] = useState<{
    id: string;
    title: string;
  } | null>(null);

  // 결과 처리는 생성 작업 자체에 붙인다 — 기다림을 포기한 뒤 늦게 끝나도 반영된다.
  const createNovel = async (name: string) => {
    try {
      await addNovel({
        id: crypto.randomUUID(),
        title: name,
        summary: '',
        stylePrompt: '',
        characters: [],
        parts: [],
        createdAt: new Date().toISOString(),
      });
      // 이 생성의 시간 초과 안내만 지운다(다른 작업의 오류는 남긴다).
      setError((current) =>
        current.startsWith(addLabel(name)) ? '' : current
      );
      // 그 사이 다른 제목을 적고 있으면 입력칸을 그대로 둔다.
      if (titleRef.current.trim() === name) {
        setTitle('');
        setShowAdd(false);
      }
    } catch (e) {
      // 입력한 제목은 남겨 두어 다시 시도할 수 있게 한다.
      setError(describeSaveError(e));
      throw e;
    }
  };

  const handleAdd = async () => {
    const name = title.trim();
    if (!name || adding) return;
    setAdding(true);
    setError('');
    try {
      // 오프라인에서는 setDoc이 끝나지 않으므로 기다림에 한도를 둔다.
      await withTimeout(
        creating.run(name, () => createNovel(name)),
        ADD_TIMEOUT_MS,
        addLabel(name),
        '연결되면 나중에 저장될 수 있어요. 새로고침하지 말고 기다려 주세요'
      );
    } catch (e) {
      // 아직 진행 중이면 시간 초과다. 실패한 경우는 createNovel이 이미 표시했다.
      if (creating.has(name) && e instanceof Error) setError(e.message);
    } finally {
      setAdding(false);
    }
  };

  return (
    <aside
      className={`sidebar${open ? ' open' : ''}`}
      style={{
        borderRight: '1px solid var(--border)',
        background: 'var(--parchment)',
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
      }}
    >
      <div
        style={{
          padding: '18px 16px 14px',
          borderBottom: '1px solid var(--border)',
          background: 'var(--ink)',
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
        }}
      >
        <div>
          <h1
            className="serif"
            style={{
              color: 'var(--gold)',
              fontSize: 20,
              fontWeight: 300,
              margin: 0,
              letterSpacing: '0.06em',
            }}
          >
            Novel Studio
          </h1>
          <p
            style={{
              color: 'var(--parchment)',
              fontSize: 10,
              margin: '3px 0 0',
              opacity: 0.5,
              letterSpacing: '0.1em',
            }}
          >
            AI SCENE GENERATOR
          </p>
        </div>
        <button
          type="button"
          className="sidebar-close-btn"
          onClick={onNavigate}
          aria-label="사이드바 닫기"
          style={{
            background: 'none',
            border: 'none',
            cursor: 'pointer',
            color: 'var(--parchment)',
            opacity: 0.7,
            padding: 2,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <X size={18} />
        </button>
      </div>

      <div style={{ flex: 1, overflow: 'auto', padding: 10 }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '8px 6px 4px',
          }}
        >
          <span
            style={{
              fontSize: 10,
              fontWeight: 500,
              letterSpacing: '0.1em',
              color: 'var(--ink-soft)',
              textTransform: 'uppercase',
            }}
          >
            Projects
          </span>
          <button
            type="button"
            onClick={() => setShowAdd(!showAdd)}
            style={{
              background: 'none',
              border: 'none',
              cursor: 'pointer',
              color: 'var(--gold-dim)',
              padding: 2,
            }}
          >
            <Plus size={14} />
          </button>
        </div>

        {showAdd && (
          <div style={{ padding: '8px 6px', display: 'flex', gap: 6 }}>
            <input
              className="input-field"
              placeholder="Novel title…"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleAdd()}
              style={{ fontSize: 12, flex: 1 }}
            />
            <button
              type="button"
              className="btn-primary"
              onClick={handleAdd}
              disabled={adding}
              style={{ padding: '6px 10px', fontSize: 12 }}
            >
              {adding ? '…' : 'Add'}
            </button>
          </div>
        )}

        {error && (
          <div className="alert-error" style={{ margin: '8px 10px' }}>
            {error}
          </div>
        )}

        {novels.map((novel) => (
          // biome-ignore lint/a11y/useSemanticElements: contains a nested delete <button>, can't be a <button> itself
          <div
            key={novel.id}
            role="button"
            tabIndex={0}
            onClick={() => {
              setActiveNovel(novel.id);
              onNavigate();
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                setActiveNovel(novel.id);
                onNavigate();
              }
            }}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              padding: '8px 10px',
              cursor: 'pointer',
              background:
                activeNovelId === novel.id ? 'var(--gold-tint)' : 'transparent',
              borderLeft:
                activeNovelId === novel.id
                  ? '2px solid var(--gold)'
                  : '2px solid transparent',
              transition: 'all 0.15s',
            }}
          >
            <BookOpen
              size={13}
              style={{ color: 'var(--gold-dim)', flexShrink: 0 }}
            />
            <span
              style={{
                fontSize: 13,
                flex: 1,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {novel.title}
            </span>
            <div
              style={{
                display: 'flex',
                gap: 4,
                alignItems: 'center',
                flexShrink: 0,
              }}
            >
              <span
                style={{ fontSize: 10, color: 'var(--ink-soft)', opacity: 0.5 }}
              >
                {partLabel(partCounts[novel.id] ?? novel.parts.length)}
              </span>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setDeleteTarget({ id: novel.id, title: novel.title });
                }}
                style={{
                  background: 'none',
                  border: 'none',
                  cursor: 'pointer',
                  color: 'var(--crimson)',
                  opacity: 0.4,
                  padding: 2,
                }}
              >
                <Trash2 size={11} />
              </button>
            </div>
          </div>
        ))}

        {novels.length === 0 && (
          <p
            style={{
              fontSize: 12,
              color: 'var(--ink-soft)',
              opacity: 0.5,
              padding: '8px 10px',
            }}
          >
            {listStatus === 'ready'
              ? 'No projects yet'
              : listStatus === 'loading'
                ? '불러오는 중…'
                : '목록을 불러오지 못했어요'}
          </p>
        )}
      </div>
      {deleteTarget && (
        <ConfirmModal
          title="소설 삭제"
          danger
          confirmLabel="삭제"
          message={
            <>
              <strong>{deleteTarget.title}</strong> 프로젝트를 삭제할까요?
              <br />
              파트, 캐릭터 등 모든 데이터가 함께 삭제되며 되돌릴 수 없어요.
            </>
          }
          onCancel={() => setDeleteTarget(null)}
          onConfirm={async () => {
            const target = deleteTarget;
            setDeleteTarget(null);
            setError('');
            try {
              await deleteNovel(target.id);
            } catch (e) {
              setError(describeSaveError(e));
            }
          }}
        />
      )}
    </aside>
  );
}
