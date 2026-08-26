// 파워포인트 "구간(Section)" 기능은 python-pptx에도, 표준 OOXML 스키마
// 문서에도 없는 PowerPoint 전용 확장(p14:sectionLst)이라 ppt/presentation.xml을
// 직접 정규식으로 읽는다. (파이썬 프로토타입에서 검증한 것과 동일한 방식)

import type JSZip from 'jszip';

interface SlideIdRef {
  id: string;
  rId: string;
}

async function readZipText(zip: JSZip, path: string): Promise<string> {
  const file = zip.file(path);
  if (!file) throw new Error(`파일을 찾을 수 없습니다: ${path}`);
  return file.async('string');
}

// section 이름에 속한 슬라이드들을, 덱(발표 자료) 안에서의 실제 순서대로
// ppt/slides/slideN.xml 경로 배열로 반환한다.
export async function getSectionSlideFiles(
  zip: JSZip,
  sectionName: string
): Promise<string[]> {
  const presXml = await readZipText(zip, 'ppt/presentation.xml');
  const relsXml = await readZipText(zip, 'ppt/_rels/presentation.xml.rels');

  const sldIdListMatch = presXml.match(/<p:sldIdLst>([\s\S]*?)<\/p:sldIdLst>/);
  if (!sldIdListMatch) throw new Error('sldIdLst를 찾지 못했습니다.');

  const sldIdRe = /<p:sldId id="(\d+)" r:id="(rId\d+)"\/>/g;
  const sldIds: SlideIdRef[] = [];
  let m: RegExpExecArray | null = sldIdRe.exec(sldIdListMatch[1]);
  while (m) {
    sldIds.push({ id: m[1], rId: m[2] });
    m = sldIdRe.exec(sldIdListMatch[1]);
  }

  const relRe = /Id="(rId\d+)"[^>]*Target="([^"]+)"/g;
  const relMap = new Map<string, string>();
  m = relRe.exec(relsXml);
  while (m) {
    relMap.set(m[1], m[2]);
    m = relRe.exec(relsXml);
  }

  const orderIndex = new Map<string, number>();
  sldIds.forEach((s, i) => {
    orderIndex.set(s.id, i);
  });

  const sectionListMatch = presXml.match(
    /<p14:sectionLst[^>]*>([\s\S]*?)<\/p14:sectionLst>/
  );
  if (!sectionListMatch) throw new Error('이 파일에는 섹션 정보가 없습니다.');

  const sectionRe =
    /<p14:section name="([^"]*)"[^>]*>([\s\S]*?)<\/p14:section>/g;
  let sm: RegExpExecArray | null = sectionRe.exec(sectionListMatch[1]);
  while (sm) {
    const [, name, body] = sm;
    if (name === sectionName) {
      const idRe = /<p14:sldId id="(\d+)"\/>/g;
      const ids: string[] = [];
      let im: RegExpExecArray | null = idRe.exec(body);
      while (im) {
        ids.push(im[1]);
        im = idRe.exec(body);
      }
      ids.sort((a, b) => (orderIndex.get(a) ?? 0) - (orderIndex.get(b) ?? 0));

      return ids.map((id) => {
        const sref = sldIds.find((s) => s.id === id);
        if (!sref) throw new Error(`슬라이드 id ${id}를 찾지 못했습니다.`);
        const target = relMap.get(sref.rId);
        if (!target) throw new Error(`관계 ${sref.rId}를 찾지 못했습니다.`);
        return `ppt/${target.replace(/^\.?\/+/, '')}`;
      });
    }
    sm = sectionRe.exec(sectionListMatch[1]);
  }

  throw new Error(`'${sectionName}' 섹션을 찾을 수 없습니다.`);
}
