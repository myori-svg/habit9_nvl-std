// 두 덤프를 비교한다 (SA-06 S1.5 · S3). 네트워크를 쓰지 않는다.
// 사용: npx --yes yarn@1 -s verify:dump <before> <after> \
//         [--allow schemaVersion,updatedAt] [--expect-schema-version 1] [--expect-stripped]
// --expect-stripped(S4): 버전 2 소설의 옛 characters·parts 제거만 허용한다.
// --allow에 schemaVersion을 넣으면 --expect-schema-version이 필요하다.
// --allow는 novels 문서의 최상위 필드에만 적용한다. 출력은 id와 필드 경로만.
import { parseArgs } from 'node:util';
import {
  ALLOWABLE_FIELDS,
  compareDumps,
  strippedNovels,
  summaryProblems,
} from '../lib/dump-compare.ts';
import { isSameFolder, loadDump } from '../lib/dump-files.ts';

function run() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      allow: { type: 'string' },
      'expect-schema-version': { type: 'string' },
      'expect-stripped': { type: 'boolean', default: false },
    },
  });
  if (positionals.length !== 2) {
    throw new Error('덤프 폴더 두 개(before after)가 필요해요');
  }
  if (isSameFolder(...positionals)) {
    throw new Error('before와 after가 같은 폴더예요');
  }
  const expected = values['expect-schema-version'];
  if (expected !== undefined && expected !== '1' && expected !== '2') {
    throw new Error('--expect-schema-version은 1 또는 2예요');
  }
  const allow = (values.allow ?? '').split(',').filter(Boolean);
  const unknown = allow.filter((f) => !ALLOWABLE_FIELDS.includes(f));
  if (unknown.length) {
    throw new Error(
      `--allow에는 ${ALLOWABLE_FIELDS.join(', ')}만 쓸 수 있어요`
    );
  }
  if (allow.includes('schemaVersion') && expected === undefined) {
    throw new Error(
      '--allow schemaVersion에는 --expect-schema-version이 필요해요'
    );
  }
  const [a, b] = positionals.map((p) => loadDump(p));
  const [before, after] = [a.data, b.data];
  const count = (d) =>
    `novels ${d.novels.length}, promptTemplates ${d.promptTemplates.length}, grammarJobs ${d.grammarJobs.length}, 하위 문서 ${d.subdocs?.length ?? '없음'}`;
  console.log(`before: ${count(before)}`);
  console.log(`after:  ${count(after)}`);
  console.log(`무시하는 소설 필드: ${allow.join(', ') || '없음'}`);
  const problems = [
    ...summaryProblems(a.summary, b.summary),
    ...compareDumps(before, after, {
      allow,
      expectSchemaVersion: expected ? Number(expected) : undefined,
      expectStripped: values['expect-stripped'],
    }),
  ];
  if (values['expect-stripped']) {
    console.log(`옛 필드를 지운 소설: ${strippedNovels(before, after).length}`);
  }
  for (const p of problems) console.log(p);
  console.log(
    problems.length ? `\n결과: FAIL (${problems.length})` : '\n결과: PASS'
  );
  return problems.length ? 1 : 0;
}

try {
  process.exitCode = run();
} catch (e) {
  console.error(e.message);
  process.exitCode = 2;
}
