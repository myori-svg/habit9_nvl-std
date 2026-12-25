import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Novel } from '../types/index';
import type { NovelV2Docs } from '../types/v2';
import {
  allFixtures,
  autoRuns,
  bigNovel,
  clone,
  emptyNovel,
  emptyStringsAndFalse,
  legacySceneImageUrl,
  manyQuestions,
  memoryOnlyFields,
  noCharacters,
  noQuestions,
  sceneSlots,
  schemaVersionOne,
  sourceFileNameOnly,
  stampedNovel,
  withUndefinedValues,
} from './__fixtures__/novel-shapes.ts';
import {
  assertValidId,
  compareByOrder,
  diffPaths,
  findKeyPaths,
  findUndefinedPaths,
  fromV2,
  normalizeNovel,
  parseScenePathFromUrl,
  sortByOrder,
  toV2,
} from './novel-convert.ts';

const MEMORY_KEYS = [
  'styleRefImages',
  'imageBase64',
  'imageMime',
  'base64',
  'mime',
  'sceneImage',
  'sceneMime',
];

function stripWarnings(r: ReturnType<typeof toV2>): NovelV2Docs {
  const { warnings: _warnings, ...docs } = r;
  return docs;
}

describe('왕복 (S0-3)', () => {
  for (const n of allFixtures) {
    it(`normalize(fromV2(toV2(n))) == normalize(n): ${n.id}`, () => {
      const back = fromV2(stripWarnings(toV2(n)));
      assert.deepEqual(diffPaths(normalizeNovel(back), normalizeNovel(n)), []);
    });
  }

  it('문서 순서를 섞어 넣어도 같은 결과', () => {
    const docs = stripWarnings(toV2(bigNovel(60)));
    const shuffled: NovelV2Docs = {
      ...docs,
      characters: [...docs.characters].reverse(),
      parts: [...docs.parts].reverse(),
      questions: [...docs.questions].reverse(),
    };
    assert.deepEqual(fromV2(shuffled), fromV2(docs));
  });
});

describe('순서 (S0-4)', () => {
  it('order는 (인덱스+1)*1000, 정렬 순위 = 원래 인덱스', () => {
    const n = clone(manyQuestions);
    const r = toV2(n);
    assert.deepEqual(
      r.parts.map((p) => p.data.order),
      n.parts.map((_, i) => (i + 1) * 1000)
    );
    const ranked = sortByOrder(
      r.questions.map((q) => ({ id: q.id, order: q.data.order }))
    ).map((q) => q.id);
    assert.deepEqual(
      ranked,
      n.parts[0].discussionQuestions.map((q) => q.id)
    );
  });

  it('캐릭터도 같은 규칙', () => {
    const r = toV2(emptyStringsAndFalse);
    assert.deepEqual(
      r.characters.map((c) => c.data.order),
      [1000, 2000]
    );
  });

  it('챕터 1200개: order 겹침 없음, 순서 보존', () => {
    const n = bigNovel(1200);
    const r = toV2(n);
    assert.equal(r.meta.data.partCount, 1200);
    assert.equal(new Set(r.parts.map((p) => p.data.order)).size, 1200);
    assert.deepEqual(
      fromV2(stripWarnings(r)).parts.map((p) => p.id),
      n.parts.map((p) => p.id)
    );
  });

  it('같은 order면 id로 안정 정렬', () => {
    const items = [
      { id: 'b', order: 1000 },
      { id: 'a', order: 1000 },
      { id: 'c', order: 500 },
    ];
    assert.deepEqual(
      sortByOrder(items).map((i) => i.id),
      ['c', 'a', 'b']
    );
    assert.equal(compareByOrder(items[0], items[0]), 0);
  });

  it('fromV2는 같은 order 문서를 id 순으로 조립', () => {
    const docs = stripWarnings(toV2(manyQuestions));
    for (const q of docs.questions) q.data.order = 1000;
    const ids = fromV2(docs).parts[0].discussionQuestions.map((q) => q.id);
    assert.deepEqual(ids, [...ids].sort());
  });
});

describe('Blob 경로 / URL 파싱 (S0-5)', () => {
  it('path= 를 꺼낸다', () => {
    assert.equal(
      parseScenePathFromUrl(
        `/api/scene-image?path=${encodeURIComponent('novels/a/parts/b/scenes/0-main.webp')}&v=123`
      ),
      'novels/a/parts/b/scenes/0-main.webp'
    );
    assert.equal(parseScenePathFromUrl('/api/scene-image?v=1'), null);
    assert.equal(parseScenePathFromUrl(''), null);
  });
});

describe('undefined 없음 (S0-6)', () => {
  for (const n of allFixtures) {
    it(n.id, () => {
      assert.deepEqual(findUndefinedPaths(toV2(n)), []);
      assert.deepEqual(findUndefinedPaths(fromV2(stripWarnings(toV2(n)))), []);
    });
  }

  it('undefined였던 키는 문서에 키 자체가 없다', () => {
    const r = toV2(withUndefinedValues);
    assert.equal('autoRun' in r.parts[0].data, false);
    assert.equal('sourceFileId' in r.parts[0].data, false);
    assert.equal('imageUrl' in r.characters[0].data, false);
    assert.equal('sceneImages' in r.questions[0].data, false);
  });
});

describe('메모리 전용 필드 제거 (S0-7)', () => {
  it('빈 문자열이어도 키가 남지 않는다', () => {
    const r = toV2(memoryOnlyFields);
    assert.deepEqual(findKeyPaths(r, MEMORY_KEYS), []);
  });

  it('슬롯의 url은 남기고 base64/mime만 뺀다', () => {
    const q = toV2(memoryOnlyFields).questions[0].data;
    assert.deepEqual(q.sceneImages, {
      main: { url: '/api/scene-image?path=m' },
    });
    assert.equal(
      toV2(memoryOnlyFields).questions[1].data.sceneImages,
      undefined
    );
  });

  it('캐릭터 imageUrl은 남긴다', () => {
    const c = toV2(memoryOnlyFields).characters[1].data;
    assert.equal(c.imageUrl, 'https://example.invalid/c2');
  });
});

describe('값 보존 (S0-8)', () => {
  it('requestId / error / url / error+requestId', () => {
    const q = toV2(sceneSlots).questions.map((x) => x.data.sceneImages);
    assert.deepEqual(q[0], { main: { url: '/api/scene-image?path=a' } });
    assert.deepEqual(q[1], { optionA: { error: 'failed' } });
    assert.deepEqual(q[2], { optionB: { error: 'failed', requestId: 'r1' } });
    assert.deepEqual(q[3]?.main, {
      url: '/api/scene-image?path=b',
      requestId: 'r2',
    });
    assert.deepEqual(q[4], { main: { requestId: 'r3' } });
  });

  it('빈 문자열은 필드 없음과 다르다', () => {
    const r = toV2(emptyStringsAndFalse);
    assert.equal(r.meta.data.summary, '');
    assert.equal(r.meta.data.stylePrompt, '');
    assert.equal(r.characters[0].data.info, '');
    assert.equal(r.characters[0].data.textPrompt, '');
    assert.equal(r.questions[0].data.compositionPrompt, '');
    const back = fromV2(stripWarnings(r));
    assert.equal(back.summary, '');
    assert.equal(back.parts[0].discussionQuestions[0].compositionPrompt, '');
  });

  it('boolean false 보존', () => {
    const r = toV2(emptyStringsAndFalse);
    assert.equal(r.characters[0].data.imageGenerated, false);
    assert.equal(fromV2(stripWarnings(r)).characters[0].imageGenerated, false);
  });

  it('autoRun.error 보존, 없으면 키 없음', () => {
    const r = toV2(autoRuns);
    assert.equal('autoRun' in r.parts[0].data, false);
    assert.equal(r.parts[1].data.autoRun?.error, 'boom');
    assert.equal('error' in (r.parts[2].data.autoRun ?? {}), false);
  });

  it('sourceFileName만 있으면 sourceFileId를 만들지 않는다', () => {
    const r = toV2(sourceFileNameOnly);
    assert.equal(r.parts[0].data.sourceFileName, 'file.docx');
    assert.equal('sourceFileId' in r.parts[0].data, false);
    assert.equal(r.parts[1].data.sourceFileId, 'f1');
  });

  it('빈 배열 소설/챕터/캐릭터', () => {
    const e = toV2(emptyNovel);
    assert.equal(e.meta.data.partCount, 0);
    assert.deepEqual([e.characters, e.parts, e.questions], [[], [], []]);
    assert.equal(fromV2(stripWarnings(e)).parts.length, 0);
    assert.equal(
      fromV2(stripWarnings(toV2(noCharacters))).characters.length,
      0
    );
    const nq = toV2(noQuestions);
    assert.equal(nq.parts.length, 2);
    assert.equal(nq.questions.length, 1);
  });

  it('옛 sceneImageUrl은 보존하고 경고한다', () => {
    const r = toV2(legacySceneImageUrl);
    assert.equal(
      r.questions[0].data.sceneImageUrl,
      'https://example.invalid/old'
    );
    assert.deepEqual(
      r.warnings.map((w) => w.code),
      ['legacy-scene-image-url']
    );
    assert.equal(
      fromV2(stripWarnings(r)).parts[0].discussionQuestions[0].sceneImageUrl,
      'https://example.invalid/old'
    );
  });

  it('모르는 필드는 경고(값 없이)', () => {
    const n = clone(emptyNovel) as Novel & { extra?: string };
    n.extra = 'secret-value';
    const r = toV2(n);
    assert.deepEqual(r.warnings, [
      { code: 'unknown-field', path: 'novels/n-empty', field: 'extra' },
    ]);
    assert.equal(JSON.stringify(r.warnings).includes('secret-value'), false);
  });

  it('메타는 partCount·schemaVersion을 갖는다', () => {
    const r = toV2(manyQuestions);
    assert.equal(r.meta.data.partCount, 1);
    assert.equal(r.meta.data.schemaVersion, 2);
    assert.equal('migrating' in r.meta.data, false);
  });
});

describe('객체가 아닌 sceneImages 값', () => {
  const withSlot = (slot: unknown) => {
    const n = clone(noCharacters);
    (
      n.parts[0].discussionQuestions[0] as { sceneImages?: unknown }
    ).sceneImages = slot;
    return n;
  };
  const cases: [string, unknown, string][] = [
    ['슬롯이 null', { main: null }, 'sceneImages.main'],
    ['슬롯이 문자열', { optionA: 'secret-value' }, 'sceneImages.optionA'],
    ['sceneImages가 null', null, 'sceneImages'],
    ['sceneImages가 문자열', 'secret-value', 'sceneImages'],
  ];
  for (const [name, value, field] of cases) {
    it(`${name}: 경고(값 없이) + 왕복 차이`, () => {
      const n = withSlot(value);
      const r = toV2(n);
      assert.deepEqual(
        r.warnings.map((w) => [w.code, w.field]),
        [['invalid-value', field]]
      );
      assert.equal(JSON.stringify(r.warnings).includes('secret-value'), false);
      const back = fromV2(stripWarnings(r));
      assert.notDeepEqual(
        diffPaths(normalizeNovel(back), normalizeNovel(n)),
        []
      );
    });
  }
});

describe('ID 검증', () => {
  it('중복 ID는 예외', () => {
    const dupChar = clone(emptyStringsAndFalse);
    dupChar.characters[1].id = dupChar.characters[0].id;
    assert.throws(() => toV2(dupChar), /duplicate character/);

    const dupPart = clone(noQuestions);
    dupPart.parts[1].id = dupPart.parts[0].id;
    assert.throws(() => toV2(dupPart), /duplicate part/);

    const dupQ = clone(manyQuestions);
    dupQ.parts[0].discussionQuestions[1].id =
      dupQ.parts[0].discussionQuestions[0].id;
    assert.throws(() => toV2(dupQ), /duplicate question/);
  });

  it('다른 챕터에 같은 질문 ID가 있어도 예외', () => {
    const n = clone(noQuestions);
    n.parts[0].discussionQuestions = [
      { id: 'q1', text: 't', compositionPrompt: 'c' },
    ];
    assert.throws(() => toV2(n), /duplicate question/);
  });

  for (const bad of ['', '.', '..', 'a/b', '/', '__x__']) {
    it(`잘못된 ID ${JSON.stringify(bad)}`, () => {
      assert.throws(() => assertValidId('x', bad), /invalid/);
      const novelBad = clone(emptyNovel);
      novelBad.id = bad;
      assert.throws(() => toV2(novelBad), /invalid novel id/);
      const charBad = clone(emptyStringsAndFalse);
      charBad.characters[0].id = bad;
      assert.throws(() => toV2(charBad), /invalid character id/);
      const partBad = clone(noQuestions);
      partBad.parts[0].id = bad;
      assert.throws(() => toV2(partBad), /invalid part id/);
      const qBad = clone(manyQuestions);
      qBad.parts[0].discussionQuestions[0].id = bad;
      assert.throws(() => toV2(qBad), /invalid question id/);
    });
  }

  it('ID가 1500바이트(UTF-8)를 넘으면 예외', () => {
    assert.doesNotThrow(() => assertValidId('x', 'a'.repeat(1500)));
    assert.throws(() => assertValidId('x', 'a'.repeat(1501)), /invalid/);
    // 한글은 글자당 3바이트: 500자 = 1500바이트, 501자 = 1503바이트
    assert.doesNotThrow(() => assertValidId('x', '가'.repeat(500)));
    assert.throws(() => assertValidId('x', '가'.repeat(501)), /invalid/);
    const n = clone(emptyNovel);
    n.id = 'a'.repeat(1501);
    assert.throws(() => toV2(n), /invalid novel id/);
  });

  it('ID가 문자열이 아니면 예외', () => {
    assert.throws(() => assertValidId('x', undefined), /invalid/);
    assert.throws(() => assertValidId('x', 1), /invalid/);
  });
});

describe('fromV2 검증', () => {
  it('partCount 불일치', () => {
    const docs = stripWarnings(toV2(noQuestions));
    docs.meta.data.partCount = 3;
    assert.throws(() => fromV2(docs), /partCount/);
  });

  it('부모 없는 질문', () => {
    const docs = stripWarnings(toV2(manyQuestions));
    docs.questions[0].partId = 'missing';
    assert.throws(() => fromV2(docs), /unknown part/);
  });

  it('data.id가 문서 ID와 다르면 예외', () => {
    const docs = stripWarnings(toV2(manyQuestions));
    docs.parts[0].data.id = 'other';
    assert.throws(() => fromV2(docs), /data\.id/);
  });

  it('order가 숫자가 아니면 예외', () => {
    const docs = stripWarnings(toV2(manyQuestions));
    (docs.questions[0].data as unknown as { order: unknown }).order = '1000';
    assert.throws(() => fromV2(docs), /invalid order/);
  });

  it('결과에 v2 전용 필드가 없다', () => {
    const docs = stripWarnings(toV2(manyQuestions));
    docs.meta.data.migrating = true;
    docs.questions[0].data.selectedVersionId = { main: 'v1' };
    const back = fromV2(docs);
    assert.deepEqual(
      findKeyPaths(back, [
        'order',
        'partCount',
        'schemaVersion',
        'migrating',
        'selectedVersionId',
      ]),
      []
    );
  });
});

describe('normalize 규칙', () => {
  const base = (): Novel => clone(sceneSlots);

  it('키 순서 무시', () => {
    const a = base();
    const b = JSON.parse(JSON.stringify(a)) as Novel;
    const reordered = Object.fromEntries(Object.entries(b).reverse()) as Novel;
    assert.deepEqual(normalizeNovel(a), normalizeNovel(reordered));
  });

  it('undefined와 필드 없음은 같다', () => {
    const a = base();
    const b = base();
    (b.parts[0] as { autoRun?: undefined }).autoRun = undefined;
    assert.deepEqual(diffPaths(normalizeNovel(a), normalizeNovel(b)), []);
  });

  it('""는 필드 없음과 다르다', () => {
    const a = base();
    const b = base();
    b.parts[0].sourceFileName = '';
    assert.deepEqual(diffPaths(normalizeNovel(a), normalizeNovel(b)), [
      '.parts[0].sourceFileName',
    ]);
  });

  it('sceneImages: {}는 필드 없음과 같다', () => {
    const a = clone(noCharacters);
    const b = clone(noCharacters);
    b.parts[0].discussionQuestions[0].sceneImages = {};
    assert.deepEqual(diffPaths(normalizeNovel(a), normalizeNovel(b)), []);
  });

  it('__id는 제외', () => {
    const a = base();
    const b = { ...base(), __id: a.id };
    assert.deepEqual(diffPaths(normalizeNovel(a), normalizeNovel(b)), []);
  });

  it('v2 전용 필드가 나오면 차이로 잡힌다', () => {
    const a = base();
    const b = base();
    (b.parts[0] as unknown as { order: number }).order = 1000;
    assert.deepEqual(diffPaths(normalizeNovel(a), normalizeNovel(b)), [
      '.parts[0].order',
    ]);
  });

  it('값이 다르면 차이 경로만 돌려준다(값 없이)', () => {
    const a = base();
    const b = base();
    b.parts[0].content = 'changed';
    const paths = diffPaths(normalizeNovel(a), normalizeNovel(b));
    assert.deepEqual(paths, ['.parts[0].content']);
  });
});

describe('문서 크기·쓰기 수 (S0-9, S0-10)', () => {
  it('합성 소설의 문서가 100KB 미만', () => {
    for (const n of allFixtures) {
      const r = toV2(n);
      const docs = [
        r.meta.data,
        ...r.characters.map((c) => c.data),
        ...r.parts.map((p) => p.data),
        ...r.questions.map((q) => q.data),
      ];
      for (const d of docs) {
        assert.ok(Buffer.byteLength(JSON.stringify(d)) < 100 * 1024);
      }
    }
  });

  it('쓰기 수 = 1 + 캐릭터 + 챕터 + 질문', () => {
    const r = toV2(manyQuestions);
    assert.equal(
      1 + r.characters.length + r.parts.length + r.questions.length,
      9
    );
  });
});

describe('schemaVersion: 1 (v1 소설의 정당한 메타 필드)', () => {
  it('왕복해도 차이가 없고 경고가 없다', () => {
    const r = toV2(schemaVersionOne);
    assert.deepEqual(r.warnings, []);
    assert.equal(r.meta.data.schemaVersion, 2); // v2 meta에는 2를 새로 쓴다
    assert.deepEqual(
      diffPaths(
        normalizeNovel(fromV2(stripWarnings(r))),
        normalizeNovel(schemaVersionOne)
      ),
      []
    );
  });

  it('없음과 1은 같다 (normalize)', () => {
    const withOne = clone(sceneSlots);
    withOne.schemaVersion = 1;
    assert.deepEqual(
      diffPaths(normalizeNovel(withOne), normalizeNovel(sceneSlots)),
      []
    );
  });

  it('1이 아닌 값은 경고(toV2)하고 차이로 드러난다(normalize)', () => {
    const odd = clone(sceneSlots);
    odd.schemaVersion = 3;
    assert.equal(toV2(odd).warnings[0]?.code, 'invalid-value');
    assert.notDeepEqual(
      diffPaths(normalizeNovel(odd), normalizeNovel(sceneSlots)),
      []
    );
  });

  it('역변환 결과에는 schemaVersion이 없다(롤백 스크립트가 1을 직접 쓴다)', () => {
    const back = fromV2(stripWarnings(toV2(schemaVersionOne)));
    assert.equal('schemaVersion' in back, false);
  });
});

describe('updatedAt (쓰기 시각 도장, 관리용 필드)', () => {
  it('경고 없이 변환하고 v2 문서·조립 결과에 옮기지 않는다', () => {
    const r = toV2(stampedNovel);
    assert.deepEqual(r.warnings, []);
    assert.equal('updatedAt' in r.meta.data, false);
    const back = fromV2(stripWarnings(r));
    assert.equal('updatedAt' in back, false);
    assert.deepEqual(
      diffPaths(normalizeNovel(back), normalizeNovel(stampedNovel)),
      []
    );
  });

  it('도장이 찍힌 meta 문서를 읽어도 조립 결과에 나오지 않는다', () => {
    const docs = stripWarnings(toV2(stampedNovel));
    docs.meta.data.updatedAt = stampedNovel.updatedAt;
    assert.equal('updatedAt' in fromV2(docs), false);
  });

  it('소설 최상위 updatedAt은 비교에서 빼고, autoRun.updatedAt은 비교한다', () => {
    const pending = { ...clone(stampedNovel), updatedAt: null };
    assert.deepEqual(
      diffPaths(normalizeNovel(pending), normalizeNovel(stampedNovel)),
      []
    );
    const changed = clone(autoRuns);
    const index = changed.parts.findIndex((part) => part.autoRun);
    const run = changed.parts[index]?.autoRun;
    assert.ok(run);
    run.updatedAt = '2026-02-02T00:00:00.000Z';
    assert.deepEqual(
      diffPaths(normalizeNovel(changed), normalizeNovel(autoRuns)),
      [`.parts[${index}].autoRun.updatedAt`]
    );
  });
});
