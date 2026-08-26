// habit9-automation의 파이썬 프로토타입에서 썼던 것과 동일한 왕복 검증:
// 템플릿 안에 이미 들어있는 실제 내용을 그대로 텍스트로 옮겨 적은 다음,
// 그걸 다시 이 TS 포트로 채워서 원본과 동일하게 재현되는지 확인한다.
//
// 실행: yarn tsx scripts/verify-pptx-port.ts

import fs from 'node:fs/promises';
import path from 'node:path';
import { fillDqSlides, parseDqText } from '../lib/pptx/fillDq';
import { fillGrammarSlides, parseGrammarOutput } from '../lib/pptx/fillGrammar';
import { getTextShapes } from '../lib/pptx/shapeUtil';
import {
  loadPptxZip,
  loadSectionSlides,
  savePptxZip,
  writeSlide,
} from '../lib/pptx/pptxTemplate';

const TEMPLATE_PATH = path.join(process.cwd(), 'assets', 'template-full.pptx');
const DQ_SECTION = 'DQ_mandatory edit area';
const GRAMMAR_SECTION = 'grammar_mandatory-edit-area';

const SAMPLE_DQ = `1. [The Great Moral Choice] Eat Nasty Snozzcumbers or Follow the Evil Giant Crowd?
In Giant Land, the BFG refuses to eat human beans like the other nine giants do. Because of this choice, he is forced to eat the disgusting, black-and-white snozzcumber every single day and gets bullied by giants like the Bloodbottler and Fleshlumpeater.
If you were a giant living in Giant Land, which lifestyle would you choose? Pick one option and explain your reasons:
Option A: Stand for Kindness (Snozzcumbers): "I will choose to eat the gross snozzcumbers and live peacefully. Even if other giants call me names and make fun of me, hurting human beans is wrong, and doing the right thing is more important than delicious food."
Option B: Fit in with Others (Human Beans): "I will live like the other normal giants in Giant Land. I don't want to get bullied, live in fear of stronger giants like the Bloodbottler, or eat disgusting vegetables for the rest of my life."`;

const SAMPLE_GRAMMAR = `\`\`\`
1. Simple Past Sentence Combining - Grammar Rules
- Use **simple past** action verbs for completed past events (e.g., A giant asteroid **crashed** into Earth.)
- Combine **time & place clauses** to avoid word repetition (e.g., This happened **65 million years ago**.)
- Join action phrases with **'and'** for compound sentence flow (e.g., The crash **changed** the temperature **and** wiped out dinosaurs.)

2. Simple Past Negative Forms & Uses - Grammar Rules
- Form main verb negatives using **did not + base verb** (e.g., Amber did not catch the flying tray.)
- Form Be verb negatives using **was not / were not** (e.g., The students were not calm during the party.)
- Use simple past for **completed actions, series of events, or cause-and-effect** (e.g., Chloe slipped because the floor was wet.)

---

🔥 Active Challenge Game: Topic 1
- Yesterday at school, Bbomi _____ Sean's test paper and _____ across the yard covered in dog drool!
  * <composition>: placeholder

🔥 Active Challenge Game: Topic 2
- Mickey rushed to the yard, _____  Bbomi leaped into the air _____ snatched a flying slice of pizza!
  * <composition>: placeholder

[Answer Key]
Topic 1 Game: 1) snatched, ran
Topic 2 Game: 1) where, and
\`\`\``;

function dumpSectionText(label: string, texts: string[][]): void {
  console.log(`\n--- ${label} ---`);
  texts.forEach((shapeTexts, i) => {
    console.log(`[슬라이드 ${i + 1}]`);
    for (const t of shapeTexts) console.log(`  ${t.replace(/\n/g, ' | ')}`);
  });
}

async function verifyDq(): Promise<void> {
  const buffer = await fs.readFile(TEMPLATE_PATH);
  const zip = await loadPptxZip(buffer);
  const dq = parseDqText(SAMPLE_DQ);
  const slides = await loadSectionSlides(zip, DQ_SECTION, 4);
  fillDqSlides(slides, dq);
  for (const slide of slides) writeSlide(zip, slide);
  const outBuffer = await savePptxZip(zip);
  await fs.writeFile(
    path.join(process.cwd(), 'scripts', '__dq_verify_output.pptx'),
    outBuffer
  );

  const verifyZip = await loadPptxZip(outBuffer);
  const verifySlides = await loadSectionSlides(verifyZip, DQ_SECTION, 4);
  const texts = verifySlides.map((s) =>
    getTextShapes(s.doc).map((shape) => shape.text)
  );
  dumpSectionText('DQ 결과', texts);
}

async function verifyGrammar(): Promise<void> {
  const buffer = await fs.readFile(TEMPLATE_PATH);
  const zip = await loadPptxZip(buffer);
  const parsed = parseGrammarOutput(SAMPLE_GRAMMAR);
  const slides = await loadSectionSlides(zip, GRAMMAR_SECTION, 7);
  fillGrammarSlides(slides, parsed);
  for (const slide of slides) writeSlide(zip, slide);
  const outBuffer = await savePptxZip(zip);
  await fs.writeFile(
    path.join(process.cwd(), 'scripts', '__grammar_verify_output.pptx'),
    outBuffer
  );

  const verifyZip = await loadPptxZip(outBuffer);
  const verifySlides = await loadSectionSlides(verifyZip, GRAMMAR_SECTION, 7);
  const texts = verifySlides.map((s) =>
    getTextShapes(s.doc).map((shape) => shape.text)
  );
  dumpSectionText('그래머 결과', texts);
}

async function main() {
  console.log('=== DQ 검증 ===');
  await verifyDq();
  console.log('\n=== 그래머 검증 ===');
  await verifyGrammar();
  console.log('\n완료. __dq_verify_output.pptx / __grammar_verify_output.pptx 를 직접 열어서도 확인 가능.');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
