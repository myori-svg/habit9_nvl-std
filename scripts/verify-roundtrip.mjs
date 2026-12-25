// 백업 덤프로 SA-06 S0-3 ~ S0-10을 검증한다. 운영 DB·네트워크를 쓰지 않는다.
// 사용: 저장소 폴더에서 NVL_BACKUP_DIR=~/Backups/nvl-std-firestore-20261212 npx --yes yarn@1 -s verify:roundtrip
// 출력에는 ID·개수·차이 경로만 담는다(필드 값은 절대 출력하지 않는다).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  diffPaths,
  findKeyPaths,
  findUndefinedPaths,
  fromV2,
  normalizeNovel,
  parseScenePathFromUrl,
  sortByOrder,
  toV2,
} from '../lib/novel-convert.ts';
import { sceneImagePath } from '../lib/scene-image-storage.ts';

const dir = process.env.NVL_BACKUP_DIR;
if (!dir) {
  console.log('NVL_BACKUP_DIR가 없어 건너뜁니다(SKIP).');
  process.exit(0);
}

const novels = JSON.parse(readFileSync(join(dir, 'novels.json'), 'utf8'));
const SLOTS = ['main', 'optionA', 'optionB'];
const MEMORY_KEYS = [
  'styleRefImages',
  'imageBase64',
  'imageMime',
  'base64',
  'mime',
  'sceneImage',
  'sceneMime',
];
const PLAN = { requestId: 24, error: 26, url: 306 };
const DOC_LIMIT = 100 * 1024;
const WRITE_LIMIT = 500;

const rows = [];
const add = (id, status, detail) => rows.push({ id, status, detail });
const fails = new Map(); // 검사 ID -> 메시지(ID·경로만)
const note = (id, msg) => {
  if (!fails.has(id)) fails.set(id, []);
  fails.get(id).push(msg);
};
const status = (id) => (fails.has(id) ? 'FAIL' : 'PASS');
const first = (id) => (fails.get(id) ?? []).slice(0, 5).join(' | ');
const suffix = (id) => (fails.has(id) ? ` — ${first(id)}` : '');

const totals = { novels: novels.length, parts: 0, questions: 0 };
const origCounts = { requestId: 0, error: 0, url: 0 };
const v2Counts = { requestId: 0, error: 0, url: 0 };
const slotMismatches = [];
const urlPaths = new Set();
const computedPaths = new Set();
const rankChecked = { parts: 0, questions: 0 };
const warningCounts = {};
let roundtripOk = 0;
let pairedSlots = 0;
let maxDocBytes = 0;
let maxDocWhere = '';
let maxWrites = 0;
let maxWritesId = '';

function countSlots(target, questionImages) {
  for (const images of questionImages) {
    for (const slot of SLOTS) {
      const img = images?.[slot];
      if (!img) continue;
      for (const key of ['requestId', 'error', 'url']) {
        if (img[key] !== undefined) target[key]++;
      }
    }
  }
}

for (const original of novels) {
  const id = original.id;
  let docs;
  try {
    docs = toV2(original);
  } catch (e) {
    note('S0-3', `${id}: toV2 예외 (${e.message})`);
    continue;
  }
  for (const w of docs.warnings) {
    warningCounts[w.code] = (warningCounts[w.code] ?? 0) + 1;
    if (w.code === 'unknown-field') {
      note('S0-3', `${id}: 모르는 필드 ${w.field} @ ${w.path}`);
    }
  }
  const { warnings: _warnings, ...v2 } = docs;

  // S0-3 왕복
  const back = fromV2(v2);
  const diff = diffPaths(normalizeNovel(back), normalizeNovel(original), 10);
  if (diff.length === 0) roundtripOk++;
  else note('S0-3', `${id}: ${diff.join(', ')}`);

  // S0-4 순서: order가 1000 간격이고 정렬 순위가 원래 인덱스
  totals.parts += original.parts.length;
  original.parts.forEach((part, pi) => {
    const doc = v2.parts.find((p) => p.id === part.id);
    if (!doc || doc.data.order !== (pi + 1) * 1000) {
      note('S0-4', `${id}: part ${part.id} order`);
    }
    rankChecked.parts++;
    totals.questions += part.discussionQuestions.length;
    const qs = v2.questions.filter((q) => q.partId === part.id);
    const ranked = sortByOrder(
      qs.map((q) => ({ id: q.id, order: q.data.order }))
    ).map((q) => q.id);
    const want = part.discussionQuestions.map((q) => q.id);
    if (ranked.join() !== want.join()) {
      note('S0-4', `${id}: part ${part.id} question rank`);
    }
    for (const q of qs) {
      if (q.data.order !== (want.indexOf(q.id) + 1) * 1000) {
        note('S0-4', `${id}: question ${q.id} order`);
      }
      rankChecked.questions++;
    }
  });
  const partRank = sortByOrder(
    v2.parts.map((p) => ({ id: p.id, order: p.data.order }))
  ).map((p) => p.id);
  if (partRank.join() !== original.parts.map((p) => p.id).join()) {
    note('S0-4', `${id}: part rank`);
  }
  const charRank = sortByOrder(
    v2.characters.map((c) => ({ id: c.id, order: c.data.order }))
  ).map((c) => c.id);
  if (charRank.join() !== original.characters.map((c) => c.id).join()) {
    note('S0-4', `${id}: character rank`);
  }

  // S0-5 Blob 경로: 원본 url에서 파싱한 집합 vs fromV2 결과로 계산한 집합
  for (const part of original.parts) {
    for (const dq of part.discussionQuestions) {
      for (const slot of SLOTS) {
        const url = dq.sceneImages?.[slot]?.url;
        if (!url) continue;
        const p = parseScenePathFromUrl(url);
        if (p) urlPaths.add(p);
        else note('S0-5', `${id}: url 파싱 실패 @ ${part.id}/${dq.id}/${slot}`);
      }
    }
  }
  for (const part of back.parts) {
    const originalPart = original.parts.find((p) => p.id === part.id);
    part.discussionQuestions.forEach((dq, qi) => {
      for (const slot of SLOTS) {
        if (dq.sceneImages?.[slot]?.url) {
          const computed = sceneImagePath(back.id, part.id, qi, slot);
          computedPaths.add(computed);
          // 슬롯별 짝 비교: 같은 질문·슬롯의 원본 url 경로 == 계산 경로
          const originalUrl = originalPart?.discussionQuestions.find(
            (d) => d.id === dq.id
          )?.sceneImages?.[slot]?.url;
          pairedSlots++;
          if (parseScenePathFromUrl(originalUrl ?? '') !== computed) {
            slotMismatches.push(`${id}/${part.id}/${dq.id}/${slot}`);
          }
        }
      }
    });
  }

  // S0-6 undefined, S0-7 메모리 전용 필드
  const undef = findUndefinedPaths(v2);
  if (undef.length) note('S0-6', `${id}: ${undef.join(', ')}`);
  const mem = findKeyPaths(v2, MEMORY_KEYS);
  if (mem.length) note('S0-7', `${id}: ${mem.join(', ')}`);

  // S0-8 집계
  countSlots(
    origCounts,
    original.parts.flatMap((p) =>
      p.discussionQuestions.map((d) => d.sceneImages)
    )
  );
  countSlots(
    v2Counts,
    v2.questions.map((q) => q.data.sceneImages)
  );

  // S0-9 문서 크기, S0-10 쓰기 수(소설 하나 = batch 하나)
  const all = [
    ['meta', id, v2.meta.data],
    ...v2.characters.map((c) => ['characters', c.id, c.data]),
    ...v2.parts.map((p) => ['parts', p.id, p.data]),
    ...v2.questions.map((q) => ['questions', q.id, q.data]),
  ];
  for (const [kind, docId, data] of all) {
    const bytes = Buffer.byteLength(JSON.stringify(data));
    if (bytes > maxDocBytes) {
      maxDocBytes = bytes;
      maxDocWhere = `${kind}/${docId} in ${id}`;
    }
    if (bytes >= DOC_LIMIT) note('S0-9', `${id}: ${kind}/${docId} ${bytes}B`);
  }
  if (all.length > maxWrites) {
    maxWrites = all.length;
    maxWritesId = id;
  }
  if (all.length >= WRITE_LIMIT) note('S0-10', `${id}: ${all.length} writes`);
}

add(
  'S0-3',
  status('S0-3'),
  `왕복 동일 ${roundtripOk}/${novels.length}${suffix('S0-3')}`
);
add(
  'S0-4',
  status('S0-4'),
  `소설 ${totals.novels}, 챕터 ${rankChecked.parts}/${totals.parts}, 질문 ${rankChecked.questions}/${totals.questions} 순서 확인${suffix('S0-4')}`
);

const onlyUrl = [...urlPaths].filter((p) => !computedPaths.has(p));
const onlyComputed = [...computedPaths].filter((p) => !urlPaths.has(p));
if (onlyUrl.length || onlyComputed.length) {
  note('S0-5', `대칭차 ${onlyUrl.length + onlyComputed.length}`);
}
if (slotMismatches.length) {
  note(
    'S0-5',
    `슬롯별 불일치 ${slotMismatches.length}: ${slotMismatches.slice(0, 3).join(', ')}`
  );
}
add(
  'S0-5',
  status('S0-5'),
  `url 경로 ${urlPaths.size}, 계산 경로 ${computedPaths.size}, 대칭차 ${onlyUrl.length + onlyComputed.length}, 슬롯별 짝 비교 ${pairedSlots - slotMismatches.length}/${pairedSlots}${suffix('S0-5')}`
);
add(
  'S0-6',
  status('S0-6'),
  `undefined ${fails.has('S0-6') ? first('S0-6') : '0건'}`
);
add(
  'S0-7',
  status('S0-7'),
  `메모리 전용 키 ${fails.has('S0-7') ? first('S0-7') : '0건'}`
);

// S0-8 판정은 "원본 개수 == v2 개수"만으로 한다(다르면 FAIL). 계획서의 24/26/306은
// 2026-12-12 덤프 기준 참고값이라, 새 덤프에서 달라져도 실패가 아니다 — 아래 INFO 줄로만 알린다.
const keys = ['requestId', 'error', 'url'];
const same = keys.every((k) => origCounts[k] === v2Counts[k]);
const matchesPlan = keys.every((k) => v2Counts[k] === PLAN[k]);
add(
  'S0-8',
  same ? 'PASS' : 'FAIL',
  `원본 ${origCounts.requestId}/${origCounts.error}/${origCounts.url} → v2 ${v2Counts.requestId}/${v2Counts.error}/${v2Counts.url} (requestId/error/url)`
);
add(
  'INFO',
  'INFO',
  `S0-8 계획 기대값(참고) ${PLAN.requestId}/${PLAN.error}/${PLAN.url}: ${matchesPlan ? '일치' : '다름(덤프가 바뀌었을 수 있음, 실패 아님)'}`
);
add(
  'S0-9',
  status('S0-9'),
  `문서 최대 ${maxDocBytes}B (${maxDocWhere}), 한도 ${DOC_LIMIT}B${suffix('S0-9')}`
);
add(
  'S0-10',
  status('S0-10'),
  `소설당 최대 쓰기 ${maxWrites} (${maxWritesId}), 한도 ${WRITE_LIMIT} 미만${suffix('S0-10')}`
);
add('INFO', 'INFO', `변환 경고 ${JSON.stringify(warningCounts)}`);

const width = Math.max(...rows.map((r) => r.id.length));
for (const r of rows) {
  console.log(`${r.id.padEnd(width)}  ${r.status.padEnd(4)}  ${r.detail}`);
}
const failed = rows.some((r) => r.status === 'FAIL');
console.log(failed ? '\n결과: FAIL' : '\n결과: PASS');
process.exit(failed ? 1 : 0);
