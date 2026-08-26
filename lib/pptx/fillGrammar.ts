// fill_grammar.py(habit9-automation)의 TypeScript 이식.
// 그래머 프롬프트가 실제로 뱉어내는 결과 텍스트(규칙 2세트 + Active Challenge
// Game 빈칸/정답 문장 + Answer Key)를 파싱해서, 템플릿의 그래머 편집 구간
// 7장(소단원 표지 + (규칙+빈칸+정답)×2토픽)에 채워 넣는다.
//
// 이 앱(nvl-std)에는 아직 그래머 생성 UI/API가 없어서(GR-01 미기획), 지금은
// 이 함수만 준비해두고 API 라우트에서 호출 가능하게만 열어둔다. Grammar
// Studio가 생기면 그대로 재사용하면 된다.

import type { Element } from '@xmldom/xmldom';
import type { LoadedSlide } from './pptxTemplate';
import {
  appendBr,
  buildMarkdownRuns,
  clearParagraphRuns,
  extractSampleRPrs,
  fillBlankAndAnswer,
  getBiggestTextShape,
  getTitleShape,
  setPlainText,
} from './shapeUtil';
import { directChildren } from './xml';

export interface GrammarTopic {
  title: string;
  rules: string[];
}

export interface ParsedGrammar {
  topics: GrammarTopic[];
  challenges: string[][];
  answers: string[][][];
}

export function parseGrammarOutput(raw: string): ParsedGrammar {
  let text = raw;
  const fenceMatch = text.match(/```(?:\w+)?\s*([\s\S]*?)```/);
  if (fenceMatch) text = fenceMatch[1];

  const lines = text.split('\n');

  const topics: GrammarTopic[] = [];
  const challenges: string[][] = [];
  const answers: string[][][] = [];

  let currentTopic: GrammarTopic | null = null;
  let currentChallengeTopic: string[] | null = null;
  let mode: 'rules' | 'challenge' | null = null;
  let inAnswerKey = false;

  const topicHeaderRe = /^\d+\.\s+(.+)$/;
  const ruleLineRe = /^-\s+(.+)$/;
  const challengeHeaderRe = /Active Challenge Game:\s*Topic\s*(\d+)/i;
  const answerKeyHeaderRe = /^\[Answer Key\]/i;
  const answerTopicLineRe = /^Topic\s*(\d+)\s*Game:\s*(.+)$/i;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (answerKeyHeaderRe.test(line)) {
      inAnswerKey = true;
      mode = null;
      continue;
    }

    if (inAnswerKey) {
      const m = line.match(answerTopicLineRe);
      if (m) {
        const rest = m[2];
        const groupRe = /\d+\)\s*([^\d]+?)(?=\s*\d+\)|$)/g;
        const groups: string[][] = [];
        let gm: RegExpExecArray | null = groupRe.exec(rest);
        while (gm) {
          groups.push(
            gm[1]
              .split(',')
              .map((a) => a.trim())
              .filter(Boolean)
          );
          gm = groupRe.exec(rest);
        }
        answers.push(groups);
      }
      continue;
    }

    const challengeMatch = line.match(challengeHeaderRe);
    if (challengeMatch) {
      mode = 'challenge';
      currentChallengeTopic = [];
      challenges.push(currentChallengeTopic);
      continue;
    }

    const topicMatch = line.match(topicHeaderRe);
    if (topicMatch && mode !== 'challenge') {
      mode = 'rules';
      currentTopic = { title: line, rules: [] };
      topics.push(currentTopic);
      continue;
    }

    if (mode === 'rules' && currentTopic) {
      const m = line.match(ruleLineRe);
      if (m) currentTopic.rules.push(m[1].trim());
      continue;
    }

    if (mode === 'challenge' && currentChallengeTopic) {
      const m = line.match(ruleLineRe);
      if (m) currentChallengeTopic.push(m[1].trim());
    }
  }

  return { topics, challenges, answers };
}

function fillRulesSlide(slide: LoadedSlide, topic: GrammarTopic): void {
  const titleShape = getTitleShape(slide.doc);
  if (titleShape) setPlainText(slide.doc, titleShape, topic.title);

  const bodyShape = getBiggestTextShape(slide.doc, true);
  if (!bodyShape) throw new Error('규칙 텍스트 상자를 찾지 못했습니다.');

  const txBody = bodyShape.txBody;
  const paragraphs = directChildren(txBody, 'a:p');
  if (paragraphs.length === 0) {
    throw new Error('규칙 텍스트 상자에 문단이 없습니다.');
  }

  const templateP = paragraphs[0].cloneNode(true) as Element;
  const { normalRPr, emphasisRPr } = extractSampleRPrs(templateP);
  if (!normalRPr || !emphasisRPr) {
    throw new Error('규칙 문단에서 일반/강조 스타일 샘플을 찾지 못했습니다.');
  }

  for (const p of paragraphs) txBody.removeChild(p);

  for (const ruleText of topic.rules) {
    const newP = templateP.cloneNode(true) as Element;
    clearParagraphRuns(newP);

    const exampleMarkerIdx = ruleText.search(/\(e\.g\.,/);
    if (exampleMarkerIdx >= 0) {
      const mainPart = ruleText.slice(0, exampleMarkerIdx).trimEnd();
      const examplePart = ruleText.slice(exampleMarkerIdx);
      buildMarkdownRuns(slide.doc, newP, mainPart, normalRPr, emphasisRPr);
      appendBr(slide.doc, newP, normalRPr);
      buildMarkdownRuns(slide.doc, newP, examplePart, normalRPr, emphasisRPr);
    } else {
      buildMarkdownRuns(slide.doc, newP, ruleText, normalRPr, emphasisRPr);
    }

    txBody.appendChild(newP);
  }
}

export function fillGrammarSlides(
  slides: LoadedSlide[],
  parsed: ParsedGrammar,
  challengeChoice: [number, number] = [0, 0]
): void {
  if (slides.length !== 7) {
    throw new Error(
      `그래머 슬라이드는 7장이어야 합니다 (받은 개수: ${slides.length}).`
    );
  }
  if (parsed.topics.length < 2) {
    throw new Error(
      `규칙 토픽을 2개 찾지 못했습니다 (찾은 개수: ${parsed.topics.length}).`
    );
  }
  if (parsed.challenges.length < 2) {
    throw new Error(
      `Active Challenge 토픽을 2개 찾지 못했습니다 (찾은 개수: ${parsed.challenges.length}).`
    );
  }
  if (parsed.answers.length < 2) {
    throw new Error(
      `정답 토픽을 2개 찾지 못했습니다 (찾은 개수: ${parsed.answers.length}).`
    );
  }

  for (const topicNo of [0, 1] as const) {
    const rulesSlide = slides[1 + topicNo * 3];
    const blankSlide = slides[2 + topicNo * 3];
    const answerSlide = slides[3 + topicNo * 3];

    const topic = parsed.topics[topicNo];
    const choice = challengeChoice[topicNo];
    const sentence = parsed.challenges[topicNo][choice];
    const answerWords = parsed.answers[topicNo][choice];

    fillRulesSlide(rulesSlide, topic);

    const blankShape = getBiggestTextShape(blankSlide.doc, false);
    const answerShape = getBiggestTextShape(answerSlide.doc, false);
    if (!blankShape || !answerShape) {
      throw new Error('빈칸/정답 슬라이드에서 텍스트 도형을 찾지 못했습니다.');
    }
    fillBlankAndAnswer(
      blankSlide.doc,
      blankShape.txBody,
      answerShape.txBody,
      sentence,
      answerWords
    );
  }
}
