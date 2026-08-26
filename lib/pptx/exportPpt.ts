import fs from 'node:fs/promises';
import path from 'node:path';
import { fillDqSlides, parseDqText } from './fillDq';
import { fillGrammarSlides, parseGrammarOutput } from './fillGrammar';
import {
  loadPptxZip,
  loadSectionSlides,
  savePptxZip,
  writeSlide,
} from './pptxTemplate';

const TEMPLATE_PATH = path.join(process.cwd(), 'assets', 'template-full.pptx');
const DQ_SECTION = 'DQ_mandatory edit area';
const GRAMMAR_SECTION = 'grammar_mandatory-edit-area';

async function loadTemplateBuffer(): Promise<Buffer> {
  return fs.readFile(TEMPLATE_PATH);
}

export async function exportDqPpt(dqText: string): Promise<Buffer> {
  const dq = parseDqText(dqText);
  const buffer = await loadTemplateBuffer();
  const zip = await loadPptxZip(buffer);
  const slides = await loadSectionSlides(zip, DQ_SECTION, 4);
  fillDqSlides(slides, dq);
  for (const slide of slides) writeSlide(zip, slide);
  return savePptxZip(zip);
}

export async function exportGrammarPpt(grammarText: string): Promise<Buffer> {
  const parsed = parseGrammarOutput(grammarText);
  const buffer = await loadTemplateBuffer();
  const zip = await loadPptxZip(buffer);
  const slides = await loadSectionSlides(zip, GRAMMAR_SECTION, 7);
  fillGrammarSlides(slides, parsed);
  for (const slide of slides) writeSlide(zip, slide);
  return savePptxZip(zip);
}
