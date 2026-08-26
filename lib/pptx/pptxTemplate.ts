// pptx(zip 컨테이너) 로드/저장 + "구간(Section)"에 속한 슬라이드 XML을
// 파싱된 Document로 불러오는 오케스트레이션 레이어.

import type { Document } from '@xmldom/xmldom';
import JSZip from 'jszip';
import { getSectionSlideFiles } from './sections';
import { parseXml, serializeXml } from './xml';

export interface LoadedSlide {
  path: string;
  doc: Document;
}

export async function loadPptxZip(buffer: Buffer): Promise<JSZip> {
  return JSZip.loadAsync(buffer);
}

export async function loadSectionSlides(
  zip: JSZip,
  sectionName: string,
  expectedCount?: number
): Promise<LoadedSlide[]> {
  const files = await getSectionSlideFiles(zip, sectionName);
  if (expectedCount !== undefined && files.length !== expectedCount) {
    throw new Error(
      `'${sectionName}' 섹션 슬라이드 수가 ${expectedCount}장이 아닙니다 (찾은 개수: ${files.length}). 템플릿 구조가 바뀐 것 같습니다 — 확인이 필요합니다.`
    );
  }

  const slides: LoadedSlide[] = [];
  for (const path of files) {
    const file = zip.file(path);
    if (!file) throw new Error(`슬라이드 파일을 찾을 수 없습니다: ${path}`);
    const xml = await file.async('string');
    slides.push({ path, doc: parseXml(xml) });
  }
  return slides;
}

export function writeSlide(zip: JSZip, slide: LoadedSlide): void {
  zip.file(slide.path, serializeXml(slide.doc));
}

export async function savePptxZip(zip: JSZip): Promise<Buffer> {
  return zip.generateAsync({ type: 'nodebuffer' });
}
