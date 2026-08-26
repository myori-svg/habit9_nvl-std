// pptx 내부 슬라이드 XML(DrawingML)을 다루기 위한 저수준 DOM 헬퍼.
// python-pptx가 내부적으로 쓰는 lxml 접근 방식과 동일하게, 슬라이드 XML을
// 직접 파싱해서 <a:p>/<a:r>/<a:rPr> 같은 노드를 조작한다.

import {
  DOMParser,
  type Document,
  type Element,
  XMLSerializer,
} from '@xmldom/xmldom';

export const A_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main';

export function parseXml(xml: string): Document {
  return new DOMParser().parseFromString(xml, 'text/xml');
}

export function serializeXml(doc: Document): string {
  return new XMLSerializer().serializeToString(doc);
}

export function directChildren(parent: Element, tagName: string): Element[] {
  const result: Element[] = [];
  for (let i = 0; i < parent.childNodes.length; i++) {
    const node = parent.childNodes.item(i);
    if (node && node.nodeType === 1 && (node as Element).tagName === tagName) {
      result.push(node as Element);
    }
  }
  return result;
}

export function firstChild(parent: Element, tagName: string): Element | null {
  return directChildren(parent, tagName)[0] ?? null;
}
