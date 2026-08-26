// fill_novel.py(habit9-automation)의 DQ(토론 질문) 부분 TypeScript 이식.
//
// 입력 형식은 app/api/generate-dq가 실제로 반환하는 DiscussionQuestion.text
// 형식 그대로다 (선택지는 정확히 A/B 2개 — lib/prompts.ts의 dq 템플릿에서
// 이미 강제해뒀다):
//
//   1. [The Great Moral Choice] Eat Nasty Snozzcumbers or Follow the Evil Giant Crowd?
//   In Giant Land, the BFG refuses to eat human beans like the other nine giants do...
//   If you were a giant living in Giant Land, which lifestyle would you choose?
//   Pick one option and explain your reasons:
//   Option A: Stand for Kindness (Snozzcumbers): "I will choose to eat the gross snozzcumbers..."
//   Option B: Fit in with Others (Human Beans): "I will live like the other normal giants..."

import type { LoadedSlide } from './pptxTemplate';
import { getTextShapes, replaceParagraphs } from './shapeUtil';

export interface DqOption {
  label: string;
  keyword: string;
  answer: string;
}

export interface ParsedDq {
  title: string;
  question: string;
  scenario: string;
  optionA: DqOption;
  optionB: DqOption;
}

export function parseDqText(raw: string): ParsedDq {
  let text = raw.trim();
  const fenceMatch = text.match(/```(?:\w+)?\s*([\s\S]*?)```/);
  if (fenceMatch) text = fenceMatch[1].trim();

  const lines = text.split('\n');
  if (lines.length === 0 || !lines[0].trim()) {
    throw new Error('빈 DQ 텍스트입니다.');
  }

  const firstLine = lines[0].trim();
  const titleMatch = firstLine.match(/^(\d+\.\s*\[[^\]]+\])\s*(.*)$/);
  if (!titleMatch) {
    throw new Error(
      `DQ 첫 줄에서 '번호. [제목] 질문' 형식을 찾지 못했습니다: ${firstLine}`
    );
  }
  const [, bracketTitle, question] = titleMatch;

  const optionRe = /^Option\s+([A-Za-z]):\s*(.+?)\s*\((.+?)\):\s*(.+)$/;
  const scenarioLines: string[] = [];
  const options: Record<string, DqOption> = {};

  for (const rawLine of lines.slice(1)) {
    const line = rawLine.trim();
    if (!line) continue;
    const m = line.match(optionRe);
    if (m) {
      const [, letter, label, keyword, answer] = m;
      options[letter.toUpperCase()] = {
        label: label.trim(),
        keyword: keyword.trim(),
        answer: answer.trim(),
      };
    } else {
      scenarioLines.push(line);
    }
  }

  if (!options.A || !options.B) {
    throw new Error(
      `Option A/B를 둘 다 찾지 못했습니다 (찾은 것: ${Object.keys(options).sort().join(', ') || '없음'}). 3개 이상 나온 DQ라면 A/B 두 개만 남기고 다시 넘겨주세요.`
    );
  }

  const scenario = scenarioLines.join(' ').replace(/\s+/g, ' ').trim();

  return {
    title: bracketTitle,
    question: question.trim(),
    scenario,
    optionA: options.A,
    optionB: options.B,
  };
}

function fillTitleSlide(slide: LoadedSlide, dq: ParsedDq): void {
  const shape = getTextShapes(slide.doc)[0];
  if (!shape) throw new Error('DQ 제목 슬라이드에 텍스트 도형이 없습니다.');
  replaceParagraphs(slide.doc, shape.txBody, [dq.title, dq.question]);
}

function fillScenarioSlide(slide: LoadedSlide, dq: ParsedDq): void {
  const shape = getTextShapes(slide.doc)[0];
  if (!shape) throw new Error('DQ 상황설명 슬라이드에 텍스트 도형이 없습니다.');
  replaceParagraphs(slide.doc, shape.txBody, [dq.scenario]);
}

function fillOptionSlide(slide: LoadedSlide, option: DqOption): void {
  const shapes = getTextShapes(slide.doc);
  if (shapes.length !== 2) {
    throw new Error(
      `선택지 슬라이드에 텍스트 도형이 2개가 아닙니다 (찾은 개수: ${shapes.length}).`
    );
  }
  const labelShape = shapes.find((s) => s.text.trim().startsWith('[Option'));
  const answerShape = shapes.find((s) => s !== labelShape);
  if (!labelShape || !answerShape) {
    throw new Error('선택지 라벨/답변 도형을 구분하지 못했습니다.');
  }

  const letterMatch = labelShape.text.match(/\[Option\s+([A-Za-z])\]/);
  const optionLetter = letterMatch ? letterMatch[1] : '?';
  replaceParagraphs(slide.doc, labelShape.txBody, [
    `[Option ${optionLetter}]`,
    option.label,
    `(${option.keyword})`,
  ]);
  replaceParagraphs(slide.doc, answerShape.txBody, [option.answer]);
}

export function fillDqSlides(slides: LoadedSlide[], dq: ParsedDq): void {
  if (slides.length !== 4) {
    throw new Error(
      `DQ 슬라이드는 4장이어야 합니다 (받은 개수: ${slides.length}).`
    );
  }
  fillTitleSlide(slides[0], dq);
  fillScenarioSlide(slides[1], dq);
  fillOptionSlide(slides[2], dq.optionA);
  fillOptionSlide(slides[3], dq.optionB);
}
