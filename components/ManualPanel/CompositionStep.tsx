'use client';
import { QUESTION_DELIMITER } from '@/lib/output-format';
import {
  buildCompositionPrompt,
  COMPOSITION_OUTPUT_FORMAT_INSTRUCTION,
  getPromptedCharacterNames,
  resolvePromptTemplate,
} from '@/lib/prompts';
import { useStore } from '@/lib/store';
import type { Novel } from '@/types';
import {
  PromptBox,
  ReselectOption,
  SaveCompositionBox,
  TemplateFallbackNotice,
  useConfirmPromptChange,
} from './shared';

interface Props {
  novel: Novel;
  compPartId: string;
  setCompPartId: React.Dispatch<React.SetStateAction<string>>;
  compCustomDQ: string;
  setCompCustomDQ: React.Dispatch<React.SetStateAction<string>>;
}

export default function CompositionStep({
  novel,
  compPartId,
  setCompPartId,
  compCustomDQ,
  setCompCustomDQ,
}: Props) {
  const { promptTemplates } = useStore();
  const confirmPromptChange = useConfirmPromptChange();
  const compPart = novel.parts.find((p) => p.id === compPartId);
  const questionItems = (() => {
    if (novel.parts.length > 0 && compPart) {
      return compPart.discussionQuestions
        .map((dq) => dq.text)
        .join(`\n${QUESTION_DELIMITER}\n`);
    }
    if (compCustomDQ) return compCustomDQ;
    return '(질문을 선택하거나 입력해주세요)';
  })();
  const characterNames = novel.characters.map((c) => c.name);
  const compositionTemplate = resolvePromptTemplate(
    'composition',
    promptTemplates.composition
  );
  const compositionPrompt = buildCompositionPrompt(
    questionItems,
    compositionTemplate.template,
    characterNames,
    getPromptedCharacterNames(novel.characters)
  );

  // 복사하거나 글을 적으면 지금 보이는 챕터를 고른 것으로 고정한다.
  const pinPart = () => setCompPartId((current) => current || compPartId);

  return (
    <div>
      {novel.parts.length > 0 ? (
        <div style={{ marginBottom: 16 }}>
          <select
            value={compPartId}
            onChange={(e) => {
              if (confirmPromptChange()) setCompPartId(e.target.value);
            }}
            className="input-field"
            style={{ flex: 1, fontSize: 12 }}
          >
            {!compPart && <ReselectOption />}
            {novel.parts.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </div>
      ) : (
        <textarea
          className="input-field"
          value={compCustomDQ}
          onChange={(e) => setCompCustomDQ(e.target.value)}
          placeholder="Discussion Question을 입력하세요"
          style={{ fontSize: 12, minHeight: 60, marginBottom: 16 }}
        />
      )}
      <TemplateFallbackNotice
        templateName="구도 프롬프트"
        missing={compositionTemplate.missing}
      />
      <PromptBox
        prompt={compositionPrompt}
        label="ChatGPT에 붙여넣을 프롬프트"
        templateKey="composition"
        appendix={COMPOSITION_OUTPUT_FORMAT_INSTRUCTION}
        onUse={pinPart}
      />
      <SaveCompositionBox
        novel={novel}
        compPartId={compPartId}
        onType={pinPart}
      />
    </div>
  );
}
