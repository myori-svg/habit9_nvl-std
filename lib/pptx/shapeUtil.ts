// ppt_util.py(habit9-automation)의 TypeScript 이식.
// 슬라이드 XML(<p:sld>) 안의 도형(<p:sp>)과 문단(<a:p>)을 조작한다.
// 기존 run의 서식(rPr)을 그대로 복제해서 재사용하는 방식이라, 템플릿의
// 글꼴·크기·색을 절대 어긋나지 않게 유지한다.

import type { Document, Element, Node } from '@xmldom/xmldom';
import { A_NS, directChildren, firstChild } from './xml';

export const EMPHASIS_COLOR = 'F54432';

export interface TextShape {
  spEl: Element;
  txBody: Element;
  text: string;
  isTitlePlaceholder: boolean;
  name: string;
}

function getAllText(txBody: Element): string {
  let text = '';
  const walk = (node: Node) => {
    for (let i = 0; i < node.childNodes.length; i++) {
      const child = node.childNodes.item(i);
      if (!child) continue;
      if (child.nodeType === 1 && (child as Element).tagName === 'a:t') {
        text += child.textContent ?? '';
      } else if (child.nodeType === 1) {
        walk(child);
      }
    }
  };
  walk(txBody);
  return text;
}

function getShapeName(spEl: Element): string {
  const nvSpPr = firstChild(spEl, 'p:nvSpPr');
  const cNvPr = nvSpPr ? firstChild(nvSpPr, 'p:cNvPr') : null;
  return cNvPr?.getAttribute('name') ?? '';
}

function isTitlePlaceholder(spEl: Element): boolean {
  const nvSpPr = firstChild(spEl, 'p:nvSpPr');
  const nvPr = nvSpPr ? firstChild(nvSpPr, 'p:nvPr') : null;
  const ph = nvPr ? firstChild(nvPr, 'p:ph') : null;
  if (!ph) return false;
  const idx = ph.getAttribute('idx');
  return idx === '0' || idx === null; // idx 생략 시 기본값이 0
}

function getSpShapes(slideDoc: Document): Element[] {
  const spTree = slideDoc.getElementsByTagName('p:spTree')[0];
  if (!spTree) return [];
  return directChildren(spTree, 'p:sp');
}

// 빈 도형은 제외하고, 텍스트가 있는 도형만 반환한다 (슬라이드 순서 그대로).
export function getTextShapes(slideDoc: Document): TextShape[] {
  const shapes: TextShape[] = [];
  for (const spEl of getSpShapes(slideDoc)) {
    const txBody = firstChild(spEl, 'p:txBody');
    if (!txBody) continue;
    const text = getAllText(txBody).trim();
    if (!text) continue;
    shapes.push({
      spEl,
      txBody,
      text,
      isTitlePlaceholder: isTitlePlaceholder(spEl),
      name: getShapeName(spEl),
    });
  }
  return shapes;
}

export function getTitleShape(slideDoc: Document): TextShape | null {
  const shapes = getTextShapes(slideDoc);
  return (
    shapes.find((s) => s.isTitlePlaceholder) ??
    shapes.find((s) => s.name === '제목 1') ??
    null
  );
}

export function getBiggestTextShape(
  slideDoc: Document,
  excludeTitle = true
): TextShape | null {
  let shapes = getTextShapes(slideDoc);
  if (excludeTitle) shapes = shapes.filter((s) => !s.isTitlePlaceholder);
  if (shapes.length === 0) return null;
  return shapes.reduce((a, b) => (b.text.length > a.text.length ? b : a));
}

export function extractSampleRPrs(
  paragraphEl: Element,
  emphasisColor: string = EMPHASIS_COLOR
): { normalRPr: Element | null; emphasisRPr: Element | null } {
  let normalRPr: Element | null = null;
  let emphasisRPr: Element | null = null;
  for (const r of directChildren(paragraphEl, 'a:r')) {
    const rPr = firstChild(r, 'a:rPr');
    if (!rPr) continue;
    const solidFill = firstChild(rPr, 'a:solidFill');
    const srgbClr = solidFill ? firstChild(solidFill, 'a:srgbClr') : null;
    const color = srgbClr ? srgbClr.getAttribute('val') : null;
    if (color === emphasisColor && !emphasisRPr) {
      emphasisRPr = rPr;
    } else if (color !== emphasisColor && !normalRPr) {
      normalRPr = rPr;
    }
  }
  return { normalRPr, emphasisRPr };
}

function appendRun(
  doc: Document,
  parent: Element,
  text: string,
  rPrTemplate: Element
): void {
  const r = doc.createElementNS(A_NS, 'a:r');
  r.appendChild(rPrTemplate.cloneNode(true));
  const t = doc.createElementNS(A_NS, 'a:t');
  t.appendChild(doc.createTextNode(text));
  r.appendChild(t);
  parent.appendChild(r);
}

export function appendBr(
  doc: Document,
  parent: Element,
  rPrTemplate: Element
): void {
  const br = doc.createElementNS(A_NS, 'a:br');
  br.appendChild(rPrTemplate.cloneNode(true));
  parent.appendChild(br);
}

export function buildMarkdownRuns(
  doc: Document,
  parent: Element,
  text: string,
  normalRPr: Element,
  emphasisRPr: Element
): void {
  const pattern = /\*\*(.+?)\*\*/g;
  let lastIndex = 0;
  let m: RegExpExecArray | null = pattern.exec(text);
  while (m) {
    if (m.index > lastIndex) {
      appendRun(doc, parent, text.slice(lastIndex, m.index), normalRPr);
    }
    appendRun(doc, parent, m[1], emphasisRPr);
    lastIndex = m.index + m[0].length;
    m = pattern.exec(text);
  }
  if (lastIndex < text.length) {
    appendRun(doc, parent, text.slice(lastIndex), normalRPr);
  }
}

export function clearParagraphRuns(paragraphEl: Element): void {
  const toRemove: Element[] = [];
  for (let i = 0; i < paragraphEl.childNodes.length; i++) {
    const node = paragraphEl.childNodes.item(i);
    if (
      node &&
      node.nodeType === 1 &&
      ['a:r', 'a:br', 'a:endParaRPr'].includes((node as Element).tagName)
    ) {
      toRemove.push(node as Element);
    }
  }
  for (const el of toRemove) paragraphEl.removeChild(el);
}

// txBody의 기존 문단을 모두 지우고, texts 배열의 각 항목을 새 문단으로 채운다.
// 문단 서식(글머리표 등)은 기존 첫 문단에서 그대로 복제해서 재사용한다.
export function replaceParagraphs(
  doc: Document,
  txBody: Element,
  texts: string[],
  useMarkdown = true
): { normalRPr: Element | null; emphasisRPr: Element | null } {
  const paragraphs = directChildren(txBody, 'a:p');
  if (paragraphs.length === 0) {
    throw new Error('도형에 문단이 없습니다.');
  }

  const templateP = paragraphs[0].cloneNode(true) as Element;
  const sample = extractSampleRPrs(templateP);
  let normalRPr = sample.normalRPr;
  const emphasisRPr = sample.emphasisRPr;
  if (!normalRPr) {
    const firstR = firstChild(templateP, 'a:r');
    normalRPr = firstR ? firstChild(firstR, 'a:rPr') : null;
  }
  if (!normalRPr) {
    throw new Error('도형에서 기본 글자 스타일을 찾지 못했습니다.');
  }

  for (const p of paragraphs) txBody.removeChild(p);

  for (const text of texts) {
    const newP = templateP.cloneNode(true) as Element;
    clearParagraphRuns(newP);
    if (useMarkdown && emphasisRPr) {
      buildMarkdownRuns(doc, newP, text, normalRPr, emphasisRPr);
    } else {
      appendRun(doc, newP, text, normalRPr);
    }
    txBody.appendChild(newP);
  }

  return { normalRPr, emphasisRPr };
}

export function setPlainText(
  doc: Document,
  shape: TextShape,
  text: string
): void {
  replaceParagraphs(doc, shape.txBody, [text], false);
}

// 빈칸 문장을 blankTxBody에, 정답이 강조색으로 채워진 문장을 answerTxBody에 넣는다.
export function fillBlankAndAnswer(
  doc: Document,
  blankTxBody: Element,
  answerTxBody: Element,
  sentence: string,
  answerWords: string[]
): void {
  replaceParagraphs(doc, blankTxBody, [sentence], false);

  const paragraphs = directChildren(answerTxBody, 'a:p');
  if (paragraphs.length === 0) {
    throw new Error('정답 도형에 문단이 없습니다.');
  }
  const templateP = paragraphs[0].cloneNode(true) as Element;
  const { normalRPr, emphasisRPr } = extractSampleRPrs(templateP);
  if (!emphasisRPr) {
    throw new Error(
      '정답 도형에서 강조색 스타일 샘플을 찾지 못했습니다 (기존 정답 슬라이드 형식과 다른 것 같습니다).'
    );
  }
  if (!normalRPr) {
    throw new Error('정답 도형에서 기본 스타일 샘플을 찾지 못했습니다.');
  }

  for (const p of paragraphs) answerTxBody.removeChild(p);

  const newP = templateP.cloneNode(true) as Element;
  clearParagraphRuns(newP);

  const parts = sentence.split('_____');
  if (parts.length - 1 !== answerWords.length) {
    console.warn(
      `[경고] 빈칸 개수(${parts.length - 1})와 정답 개수(${answerWords.length})가 일치하지 않습니다. 문장: ${sentence}`
    );
  }

  parts.forEach((part, i) => {
    if (part) appendRun(doc, newP, part, normalRPr);
    if (i < parts.length - 1 && i < answerWords.length) {
      appendRun(doc, newP, answerWords[i], emphasisRPr);
    }
  });

  answerTxBody.appendChild(newP);
}
