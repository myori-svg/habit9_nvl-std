'use client';
import { Menu, Settings } from 'lucide-react';
import { useEffect, useState } from 'react';
import GrammarPanel from '@/components/GrammarPanel/GrammarPanel';
import HistoryPanel from '@/components/HistoryPanel';
import ManualPanel from '@/components/ManualPanel/ManualPanel';
import SettingsModal from '@/components/SettingsModal';
import SetupPanel from '@/components/SetupPanel';
import Sidebar from '@/components/Sidebar';
import WorkPanel from '@/components/WorkPanel';
import { hasDetail } from '@/lib/novel-assemble';
import { useStore } from '@/lib/store';

type Tab = 'work' | 'manual' | 'history' | 'grammar';

const TAB_IDS: Tab[] = ['manual', 'work', 'history', 'grammar'];

function readTabFromUrl(): Tab | null {
  const v = new URLSearchParams(window.location.search).get('tab');
  return TAB_IDS.find((id) => id === v) ?? null;
}

export default function Home() {
  const {
    activeNovelId,
    novels,
    novelStatus,
    listStatus,
    lostSaveError,
    clearLostSaveError,
  } = useStore();
  const [tab, setTab] = useState<Tab>('manual');
  // URL ?tab= 과 동기화 (새로고침·공유·뒤로가기 지원)
  useEffect(() => {
    const sync = () => setTab(readTabFromUrl() ?? 'manual');
    sync();
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);

  const changeTab = (next: Tab) => {
    setTab(next);
    const url = new URL(window.location.href);
    url.searchParams.set('tab', next);
    // 단계 파라미터는 Manual Mode 전용이므로 탭 전환 시 제거
    url.searchParams.delete('step');
    url.searchParams.delete('sub');
    window.history.pushState(null, '', url);
  };

  const [showSettings, setShowSettings] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const novel = novels.find((n) => n.id === activeNovelId);
  const status = novel ? novelStatus[novel.id] : undefined;
  const isSetup = false;

  // Grammar는 소설과 무관하므로 소설을 고르지 않아도 항상 쓸 수 있다.
  const NOVEL_TABS: { id: Tab; label: string }[] = [
    { id: 'manual', label: 'Manual Mode' },
    { id: 'work', label: 'Auto Mode' },
    { id: 'history', label: 'Archive' },
  ];
  const GRAMMAR_TAB: { id: Tab; label: string } = {
    id: 'grammar',
    label: 'Grammar',
  };
  const TABS = novel ? [...NOVEL_TABS, GRAMMAR_TAB] : [GRAMMAR_TAB];
  // 소설이 없을 때 Grammar가 아닌 탭이면 아래 main에서 EmptyState를 보여준다.
  const activeTab: Tab = tab;

  return (
    <div style={{ display: 'flex', height: '100vh', overflow: 'hidden' }}>
      <Sidebar open={sidebarOpen} onNavigate={() => setSidebarOpen(false)} />
      <button
        type="button"
        className={`sidebar-backdrop${sidebarOpen ? ' open' : ''}`}
        onClick={() => setSidebarOpen(false)}
        aria-label="사이드바 닫기"
      />

      <div
        style={{
          flex: 1,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        <header
          style={{
            height: 52,
            borderBottom: '1px solid var(--border)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '0 24px',
            background: 'white',
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center' }}>
            <button
              type="button"
              className="mobile-menu-btn"
              onClick={() => setSidebarOpen(true)}
              aria-label="사이드바 열기"
              style={{
                background: 'none',
                border: 'none',
                cursor: 'pointer',
                color: 'var(--ink-soft)',
                padding: '6px 10px 6px 0',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Menu size={18} />
            </button>
            {!isSetup &&
              TABS.map((t) => (
                <button
                  type="button"
                  key={t.id}
                  onClick={() => changeTab(t.id)}
                  style={{
                    background: 'none',
                    border: 'none',
                    cursor: 'pointer',
                    height: 52,
                    padding: '0 18px',
                    fontSize: 12,
                    fontWeight: 500,
                    letterSpacing: '0.07em',
                    textTransform: 'uppercase',
                    color:
                      activeTab === t.id ? 'var(--ink)' : 'var(--ink-soft)',
                    borderBottom:
                      activeTab === t.id
                        ? '2px solid var(--gold)'
                        : '2px solid transparent',
                    transition: 'all 0.2s',
                  }}
                >
                  {t.label}
                </button>
              ))}
          </div>

          <button
            type="button"
            onClick={() => setShowSettings(true)}
            style={{
              background: 'none',
              border: '1px solid var(--border)',
              cursor: 'pointer',
              padding: '6px 12px',
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              fontSize: 12,
              color: 'var(--ink-soft)',
              transition: 'all 0.2s',
            }}
            onMouseEnter={(e) =>
              (e.currentTarget.style.borderColor = 'var(--gold)')
            }
            onMouseLeave={(e) =>
              (e.currentTarget.style.borderColor = 'var(--border)')
            }
          >
            <Settings size={13} /> Settings
          </button>
        </header>

        <main style={{ flex: 1, overflow: 'auto', padding: 28 }}>
          {status === 'stale' && activeTab !== 'grammar' && (
            <div className="alert-error" style={{ marginBottom: 16 }}>
              최신 내용을 받지 못해 저장할 수 없어요. 새로고침해 주세요
            </div>
          )}
          {listStatus === 'error' && activeTab !== 'grammar' && (
            <div className="alert-error" style={{ marginBottom: 16 }}>
              소설 목록을 불러오지 못했어요. 새로고침해 주세요
            </div>
          )}
          {lostSaveError && (
            <div className="alert-error" style={{ marginBottom: 16 }}>
              {lostSaveError}{' '}
              <button type="button" onClick={clearLostSaveError}>
                닫기
              </button>
            </div>
          )}
          {activeTab === 'grammar' ? (
            <GrammarPanel />
          ) : !novel ? (
            listStatus === 'ready' ? (
              <EmptyState />
            ) : listStatus === 'loading' ? (
              <p style={{ textAlign: 'center', opacity: 0.6 }}>
                소설을 불러오는 중…
              </p>
            ) : null
          ) : !hasDetail(status) ? (
            <p style={{ textAlign: 'center', opacity: 0.6 }}>
              {status === 'error'
                ? '소설을 불러오지 못했어요. 새로고침해 주세요'
                : '소설을 불러오는 중…'}
            </p>
          ) : isSetup ? (
            <SetupPanel novel={novel} />
          ) : activeTab === 'work' ? (
            <WorkPanel novel={novel} />
          ) : activeTab === 'manual' ? (
            <ManualPanel novel={novel} />
          ) : (
            <HistoryPanel />
          )}
        </main>
      </div>

      {showSettings && <SettingsModal onClose={() => setShowSettings(false)} />}
    </div>
  );
}

function EmptyState() {
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        height: '60vh',
        gap: 10,
        opacity: 0.45,
        textAlign: 'center',
      }}
    >
      <div style={{ fontSize: 48 }}>📚</div>
      <p className="serif" style={{ fontSize: 22, fontWeight: 300, margin: 0 }}>
        Add a novel to get started
      </p>
      <p style={{ fontSize: 13, margin: 0 }}>
        Use the sidebar to create your first novel project
      </p>
    </div>
  );
}
