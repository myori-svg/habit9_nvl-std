'use client';
import { Sparkles, Square } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { NOT_READY_MESSAGE } from '@/lib/novel-persist';
import { buildCharPromptPrompt, resolvePromptTemplate } from '@/lib/prompts';
import { useStore } from '@/lib/store';
import type { Novel } from '@/types';
import {
  type AutoGenCharStatus,
  AutoGenStatusList,
  PromptBox,
  ReselectOption,
  SaveCharPromptBox,
  TemplateFallbackNotice,
  useConfirmPromptChange,
} from './shared';

interface Props {
  novel: Novel;
  charPromptName: string;
  setCharPromptName: React.Dispatch<React.SetStateAction<string>>;
  charPromptInfo: string;
  // null이면 선택된 캐릭터의 저장된 정보를 다시 따라간다.
  setCharPromptInfo: (next: string | null) => void;
}

export default function CharPromptStep({
  novel,
  charPromptName,
  setCharPromptName,
  charPromptInfo,
  setCharPromptInfo,
}: Props) {
  const { updateCharacter, promptTemplates, novelStatus, watchSave } =
    useStore();
  const confirmPromptChange = useConfirmPromptChange();
  const [autoRunning, setAutoRunning] = useState(false);
  const [charStatus, setCharStatus] = useState<
    Record<string, AutoGenCharStatus>
  >({});
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const stopRequested = useRef(false);
  // 글을 적기 시작하면 지금 보이는 캐릭터를 고른 것으로 고정한다.
  const pinTarget = () =>
    setCharPromptName((current) => current || charPromptName);

  const charPromptTemplate = resolvePromptTemplate(
    'charPrompt',
    promptTemplates.charPrompt
  );
  const charPromptPrompt = buildCharPromptPrompt(
    charPromptName,
    charPromptInfo,
    charPromptTemplate.template
  );

  // 새로 추가된 캐릭터(아직 selected에 없는 id)는 미생성 상태일 때만 기본 체크
  useEffect(() => {
    setSelected((prev) => {
      const next = { ...prev };
      let changed = false;
      for (const c of novel.characters) {
        if (!(c.id in next)) {
          next[c.id] = !c.textPrompt;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [novel.characters]);

  const selectedChars = novel.characters.filter((c) => selected[c.id]);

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
      try {
        let info = char.info;
        if (!info) {
          setCharStatus((prev) => ({
            ...prev,
            [char.id]: { state: 'running', message: '정보 생성 중…' },
          }));
          const infoRes = await fetch('/api/generate-character-info', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              novelTitle: novel.title,
              characterName: char.name,
              summary: novel.summary,
            }),
          });
          const infoData = await infoRes.json();
          if (infoData.error) throw new Error(infoData.error);
          info = infoData.info;
          await updateCharacter(novel.id, char.id, { info });
        }

        setCharStatus((prev) => ({
          ...prev,
          [char.id]: { state: 'running', message: '프롬프트 생성 중…' },
        }));
        const promptRes = await fetch('/api/generate-character-prompt', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            characterName: char.name,
            characterInfo: info,
          }),
        });
        const promptData = await promptRes.json();
        if (promptData.error) throw new Error(promptData.error);
        await updateCharacter(novel.id, char.id, {
          textPrompt: promptData.textPrompt,
        });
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
    }

    setAutoRunning(false);
  };

  const handleStop = () => {
    stopRequested.current = true;
  };

  return (
    <div>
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
                  : '정보+프롬프트 자동 생성'}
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
                  (c.textPrompt
                    ? { state: 'done', message: '생성 완료!' }
                    : { state: 'pending' }),
              ])
            )}
            selected={selected}
            onToggle={(id) =>
              setSelected((prev) => ({ ...prev, [id]: !prev[id] }))
            }
          />
        </div>
      )}

      <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
        {novel.characters.length > 0 ? (
          <select
            value={charPromptName}
            onChange={(e) => {
              if (!confirmPromptChange()) return;
              // 없어진 캐릭터를 다시 고르는 것이면 적어 둔 정보는 남긴다.
              if (charPromptName) setCharPromptInfo(null);
              setCharPromptName(e.target.value);
            }}
            className="input-field"
            style={{ fontSize: 12, flex: 1 }}
          >
            {!novel.characters.some((c) => c.name === charPromptName) && (
              <ReselectOption />
            )}
            {novel.characters.map((c) => (
              <option key={c.id} value={c.name}>
                {c.name}
              </option>
            ))}
          </select>
        ) : (
          <input
            className="input-field"
            value={charPromptName}
            onChange={(e) => setCharPromptName(e.target.value)}
            placeholder="캐릭터 이름"
            style={{ fontSize: 12, flex: 1 }}
          />
        )}
      </div>
      <textarea
        className="input-field"
        value={charPromptInfo}
        onChange={(e) => {
          setCharPromptInfo(e.target.value);
          pinTarget();
        }}
        placeholder="캐릭터 정보 (⓪-1에서 ChatGPT가 생성한 결과 붙여넣기)"
        style={{ fontSize: 12, minHeight: 80, marginBottom: 12 }}
      />
      <TemplateFallbackNotice
        templateName="캐릭터 프롬프트"
        missing={charPromptTemplate.missing}
      />
      <PromptBox
        prompt={charPromptPrompt}
        label="ChatGPT에 붙여넣을 프롬프트"
        templateKey="charPrompt"
        onUse={pinTarget}
      />
      <SaveCharPromptBox
        novel={novel}
        charName={charPromptName}
        onType={pinTarget}
      />
    </div>
  );
}
