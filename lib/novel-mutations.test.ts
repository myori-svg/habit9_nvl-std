import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type {
  Character,
  DiscussionQuestion,
  Novel,
  NovelPart,
} from '../types/index';
import {
  autoRuns,
  clone,
  emptyNovel,
  memoryOnlyFields,
  sceneSlots,
  withUndefinedValues,
} from './__fixtures__/novel-shapes.ts';
import { findKeyPaths, findUndefinedPaths } from './novel-convert.ts';
import {
  applyAddParts,
  applyAddPartsLocal,
  applyCharacterChanges,
  applyCharacterChangesLocal,
  applyDeleteParts,
  applyGeneratedQuestions,
  applySceneSlotWrite,
  applySetPartDQs,
  applySetPartDQsLocal,
  applyUpdateDQ,
  applyUpdateDQLocal,
  buildMetaUpdate,
  buildSetupReplacement,
  canResyncAfterWrite,
  carryStyleRefImages,
  createPendingQueue,
  isSameName,
  mutatePartInList,
  type PendingMutation,
  persistedNewNovel,
  rebasePending,
  reflectsWrite,
  stripUndefined,
} from './novel-mutations.ts';
import {
  type MutationPlan,
  NovelTargetMissingError,
  type NovelTx,
  planAddParts,
  planChangeCharacters,
  planDeleteParts,
  planReplaceQuestions,
  planReplaceSetupResult,
  planUpdateQuestion,
  runNovelMutation,
  TARGET_MISSING_MESSAGE,
} from './novel-tx.ts';

const DELETE = Symbol('delete');
const emptyNovelForSv = clone(emptyNovel);

function dq(
  id: string,
  extra: Partial<DiscussionQuestion> = {}
): DiscussionQuestion {
  return { id, text: `text-${id}`, compositionPrompt: `cp-${id}`, ...extra };
}

function part(
  id: string,
  dqs: DiscussionQuestion[],
  extra: Partial<NovelPart> = {}
): NovelPart {
  return {
    id,
    label: `l-${id}`,
    content: 'x'.repeat(30),
    discussionQuestions: dqs,
    ...extra,
  };
}

function char(id: string, extra: Partial<Character> = {}): Character {
  return {
    id,
    name: `n-${id}`,
    info: 'i',
    textPrompt: 't',
    createdAt: '2026-01-01T00:00:00.000Z',
    ...extra,
  };
}

// 챕터 3 × 질문 3 (동시성 시나리오의 합성 소설 모양)
function threeByThree(): NovelPart[] {
  return ['p1', 'p2', 'p3'].map((p) =>
    part(
      p,
      ['a', 'b', 'c'].map((q) => dq(`${p}-${q}`))
    )
  );
}

describe('stripUndefined', () => {
  it('removes undefined recursively, keeps "" / false / null / 0', () => {
    const out = stripUndefined({
      a: undefined,
      b: '',
      c: false,
      d: null,
      e: 0,
      f: [{ g: undefined, h: 1 }],
    });
    assert.deepEqual(out, { b: '', c: false, d: null, e: 0, f: [{ h: 1 }] });
  });
});

describe('schemaVersion 규칙', () => {
  it('새 소설은 schemaVersion: 1로 만든다', () => {
    const out = persistedNewNovel(clone(emptyNovelForSv));
    assert.equal(out.schemaVersion, 1);
  });

  it('화면 변경은 schemaVersion을 지우거나 바꾸지 않는다', () => {
    assert.equal(
      buildMetaUpdate({ ...({ schemaVersion: 2 } as object) }, DELETE),
      null
    );
    assert.equal(
      buildMetaUpdate(
        { title: 't', ...({ schemaVersion: undefined } as object) },
        DELETE
      )?.schemaVersion,
      undefined
    );
    const novel = {
      ...emptyNovelForSv,
      schemaVersion: 1,
      characters: [char('c1')],
      parts: threeByThree(),
    } as Novel;
    const plans = [
      planChangeCharacters(novel, { patches: { c1: { info: 'x' } } }),
      planUpdateQuestion(novel, 'p1', 'p1-a', { text: 'x' }),
      planReplaceQuestions(novel, 'p1', [dq('n')]),
      planAddParts(novel, [part('p9', [])]),
      planDeleteParts(novel, ['p1']),
      planReplaceSetupResult({ parts: [], characters: [] }),
    ];
    for (const plan of plans) {
      assert.equal(plan.kind, 'write');
      if (plan.kind === 'write') {
        for (const key of Object.keys(plan.update)) {
          assert.ok(['characters', 'parts'].includes(key), key);
        }
      }
    }
  });
});

describe('buildMetaUpdate (S1-4)', () => {
  it('keeps only allow-listed scalar fields', () => {
    const out = buildMetaUpdate(
      {
        title: 't',
        summary: '',
        // 허용 목록 밖 키는 타입상 못 들어오지만 런타임에서도 버린다.
        ...({ parts: [], characters: [], id: 'x' } as object),
      },
      DELETE
    );
    assert.deepEqual(out, { title: 't', summary: '' });
  });

  it('maps undefined to the delete marker instead of undefined', () => {
    const out = buildMetaUpdate({ stylePrompt: undefined }, DELETE);
    assert.deepEqual(out, { stylePrompt: DELETE });
    assert.equal(
      Object.values(out ?? {}).some((v) => v === undefined),
      false
    );
  });

  it('returns null when nothing to write', () => {
    assert.equal(buildMetaUpdate({}, DELETE), null);
  });
});

describe('applyUpdateDQ', () => {
  it('changes only the target question and shares every other object', () => {
    const parts = threeByThree();
    const { parts: next, found } = applyUpdateDQ(parts, 'p2', 'p2-b', {
      compositionPrompt: 'new',
    });
    assert.equal(found, true);
    assert.equal(next[1].discussionQuestions[1].compositionPrompt, 'new');
    assert.equal(next[0], parts[0]);
    assert.equal(next[2], parts[2]);
    assert.equal(
      next[1].discussionQuestions[0],
      parts[1].discussionQuestions[0]
    );
    // 입력은 그대로
    assert.equal(parts[1].discussionQuestions[1].compositionPrompt, 'cp-p2-b');
  });

  it('keeps server-written slots (requestId/url/error) and autoRun (S1-6, B)', () => {
    const server = clone(sceneSlots.parts);
    // 화면은 sceneImages를 모른 채 compositionPrompt만 고친다.
    const { parts } = applyUpdateDQ(server, 'p1', 'q4', {
      compositionPrompt: 'edited',
    });
    const q4 = parts[0].discussionQuestions.find((q) => q.id === 'q4');
    assert.equal(q4?.compositionPrompt, 'edited');
    assert.deepEqual(q4?.sceneImages, {
      main: { url: '/api/scene-image?path=b', requestId: 'r2' },
      optionA: { url: '/api/scene-image?path=c' },
      optionB: { url: '/api/scene-image?path=d' },
    });
    const q3 = parts[0].discussionQuestions.find((q) => q.id === 'q3');
    assert.deepEqual(q3?.sceneImages, {
      optionB: { error: 'failed', requestId: 'r1' },
    });
    // requestId만 있는 슬롯(진행 중 표식)도 그대로
    const q5 = parts[0].discussionQuestions.find((q) => q.id === 'q5');
    assert.deepEqual(q5?.sceneImages, { main: { requestId: 'r3' } });

    const withRun = clone(autoRuns.parts);
    const res = applyUpdateDQ(withRun, 'p2', 'nope', { text: 'x' });
    assert.equal(res.found, false);
    assert.equal(res.parts[1].autoRun?.error, 'boom');
  });

  it('stale local view vs fresh server doc: only the fresh base keeps the server write', () => {
    const stale = threeByThree();
    // 서버가 화면이 모르는 사이에 슬롯을 썼다.
    const fresh = clone(stale);
    fresh[0].discussionQuestions[0].sceneImages = {
      main: { url: '/u', requestId: 'r9' },
    };
    const fromFresh = applyUpdateDQ(fresh, 'p1', 'p1-a', {
      compositionPrompt: 'e',
    }).parts;
    assert.deepEqual(fromFresh[0].discussionQuestions[0].sceneImages, {
      main: { url: '/u', requestId: 'r9' },
    });
    // 옛 방식(화면 상태 기준)이었다면 서버 값이 없었을 것 — 이 테스트의 대조군.
    const fromStale = applyUpdateDQ(stale, 'p1', 'p1-a', {
      compositionPrompt: 'e',
    }).parts;
    assert.equal(fromStale[0].discussionQuestions[0].sceneImages, undefined);
  });

  it('n sequential updates against the evolving doc all land (handleSaveAll)', () => {
    let doc = threeByThree();
    for (const q of ['a', 'b', 'c']) {
      doc = applyUpdateDQ(doc, 'p1', `p1-${q}`, {
        compositionPrompt: `new-${q}`,
      }).parts;
    }
    assert.deepEqual(
      doc[0].discussionQuestions.map((d) => d.compositionPrompt),
      ['new-a', 'new-b', 'new-c']
    );
  });

  it('ignores memory-only fields and drops base64 from scene patches', () => {
    const { parts } = applyUpdateDQ(threeByThree(), 'p1', 'p1-a', {
      sceneImage: 'b',
      sceneMime: 'm',
      sceneImages: {
        main: { base64: 'b', mime: 'm', url: '/u' },
        optionA: { base64: 'b' },
      },
    });
    const out = parts[0].discussionQuestions[0];
    assert.equal('sceneImage' in out, false);
    assert.equal('sceneMime' in out, false);
    assert.deepEqual(out.sceneImages, { main: { url: '/u' } });
  });

  it('merges scene patches slot-wise without dropping existing slots', () => {
    const base = [
      part('p1', [
        dq('q1', {
          sceneImages: {
            main: { url: '/old', requestId: 'r' },
            optionA: { error: 'e' },
          },
        }),
      ]),
    ];
    const { parts } = applyUpdateDQ(base, 'p1', 'q1', {
      sceneImages: { optionB: { url: '/b' } },
    });
    assert.deepEqual(parts[0].discussionQuestions[0].sceneImages, {
      main: { url: '/old', requestId: 'r' },
      optionA: { error: 'e' },
      optionB: { url: '/b' },
    });
  });

  it('undefined in a patch omits the key (never writes undefined)', () => {
    const base = [part('p1', [dq('q1', { compositionPrompt: 'c' })])];
    const { parts } = applyUpdateDQ(base, 'p1', 'q1', {
      compositionPrompt: undefined,
      text: 'new',
    });
    assert.equal('compositionPrompt' in parts[0].discussionQuestions[0], false);
    assert.deepEqual(findUndefinedPaths(parts), []);
  });

  it('does not touch the question id even if the patch carries one', () => {
    const { parts } = applyUpdateDQ(threeByThree(), 'p1', 'p1-a', {
      id: 'hijack',
      text: 't',
    });
    assert.equal(parts[0].discussionQuestions[0].id, 'p1-a');
  });

  it('is a no-op (found=false) when the part or question vanished (D)', () => {
    const parts = threeByThree();
    assert.equal(applyUpdateDQ(parts, 'gone', 'x', { text: 't' }).found, false);
    assert.equal(
      applyUpdateDQ(parts, 'p1', 'gone', { text: 't' }).found,
      false
    );
  });
});

describe('applySetPartDQs', () => {
  it('replaces questions, removes autoRun, leaves other parts', () => {
    const parts = clone(autoRuns.parts);
    const res = applySetPartDQs(parts, 'p2', [dq('n1'), dq('n2')]);
    assert.equal(res.found, true);
    assert.equal('autoRun' in res.parts[1], false);
    assert.deepEqual(
      res.parts[1].discussionQuestions.map((d) => d.id),
      ['n1', 'n2']
    );
    assert.equal(res.parts[2], parts[2]);
    assert.equal(res.parts[2].autoRun?.status, 'done');
    assert.deepEqual(findUndefinedPaths(res.parts), []);
  });

  it('missing part → found=false', () => {
    assert.equal(applySetPartDQs(threeByThree(), 'zz', [dq('n')]).found, false);
  });

  it('can be applied to several parts in a row (DQStep loop)', () => {
    let doc = threeByThree();
    for (const id of ['p1', 'p2', 'p3']) {
      doc = applySetPartDQs(doc, id, [dq(`${id}-new`)]).parts;
    }
    assert.deepEqual(
      doc.map((p) => p.discussionQuestions.map((d) => d.id)),
      [['p1-new'], ['p2-new'], ['p3-new']]
    );
  });
});

describe('applyAddParts / applyDeleteParts', () => {
  it('appends to the fresh array, skipping ids already present (retry safe)', () => {
    const fresh = threeByThree();
    const add = [part('p4', []), part('p5', [])];
    const once = applyAddParts(fresh, add);
    assert.deepEqual(
      once.parts.map((p) => p.id),
      ['p1', 'p2', 'p3', 'p4', 'p5']
    );
    const twice = applyAddParts(once.parts, add);
    assert.equal(twice.changed, false);
    assert.equal(twice.parts.length, 5);
    // 기존 챕터 객체(서버가 쓴 값 포함)는 그대로
    assert.equal(once.parts[0], fresh[0]);
  });

  it('strips memory-only fields on new parts', () => {
    const added = applyAddParts([], clone(memoryOnlyFields.parts)).parts;
    assert.deepEqual(
      findKeyPaths(added, ['sceneImage', 'sceneMime', 'base64', 'mime']),
      []
    );
  });

  it('deletes by id from the fresh array and leaves other parts untouched', () => {
    const fresh = clone(autoRuns.parts);
    const res = applyDeleteParts(fresh, ['p1']);
    assert.equal(res.changed, true);
    assert.deepEqual(
      res.parts.map((p) => p.id),
      ['p2', 'p3']
    );
    assert.equal(res.parts[0], fresh[1]);
    assert.equal(applyDeleteParts(fresh, ['nope']).changed, false);
  });
});

describe('applyCharacterChanges', () => {
  it('saveCharImage then updateCharacter(imageGenerated) keeps imageUrl', () => {
    let chars = [char('c1'), char('c2')];
    chars = applyCharacterChanges(chars, {
      patches: { c1: { imageUrl: 'https://example.invalid/c1' } },
    }).characters;
    chars = applyCharacterChanges(chars, {
      patches: { c1: { imageGenerated: true } },
    }).characters;
    assert.equal(chars[0].imageUrl, 'https://example.invalid/c1');
    assert.equal(chars[0].imageGenerated, true);
    assert.equal(chars[1].imageUrl, undefined);
  });

  it('never persists imageBase64/imageMime, even as "" ', () => {
    const res = applyCharacterChanges([char('c1')], {
      patches: { c1: { imageBase64: 'b', imageMime: 'm', info: 'new' } },
      additions: [char('c2', { imageBase64: '', imageMime: 'image/png' })],
    });
    assert.equal(res.changed, true);
    assert.deepEqual(
      findKeyPaths(res.characters, ['imageBase64', 'imageMime']),
      []
    );
    assert.equal(res.characters[0].info, 'new');
  });

  it('a patch with only memory-only fields changes nothing (no write)', () => {
    const chars = [char('c1')];
    const res = applyCharacterChanges(chars, {
      patches: { c1: { imageBase64: 'b' } },
    });
    assert.equal(res.changed, false);
    assert.equal(res.characters[0], chars[0]);
  });

  it('undefined removes the field (key omitted) and "" / false are kept', () => {
    const res = applyCharacterChanges(
      [char('c1', { imageUrl: 'u', imageGenerated: true })],
      {
        patches: {
          c1: { imageUrl: undefined, info: '', imageGenerated: false },
        },
      }
    );
    const c = res.characters[0];
    assert.equal('imageUrl' in c, false);
    assert.equal(c.info, '');
    assert.equal(c.imageGenerated, false);
    assert.deepEqual(findUndefinedPaths(res.characters), []);
  });

  it('skips additions whose id already exists and unknown patch targets', () => {
    const chars = [char('c1')];
    const res = applyCharacterChanges(chars, {
      patches: { ghost: { info: 'x' } },
      additions: [char('c1', { name: 'dup' })],
    });
    assert.equal(res.changed, false);
    assert.deepEqual(res.missing, ['ghost']);
    assert.equal(res.characters[0].name, 'n-c1');
  });

  it('skips additions whose name already exists on the fresh doc (double click)', () => {
    const fresh = [char('c1', { name: 'Alice' })];
    const res = applyCharacterChanges(fresh, {
      additions: [
        char('new1', { name: 'Alice' }),
        char('new2', { name: '"alice."' }), // 화면의 이름 키 기준으로 같은 이름
        char('new3', { name: 'Bob' }),
        char('new4', { name: 'Bob' }), // 같은 요청 안의 중복
      ],
    });
    assert.deepEqual(
      res.characters.map((c) => c.id),
      ['c1', 'new3']
    );
    assert.equal(res.changed, true);
    const again = applyCharacterChanges(res.characters, {
      additions: [char('other', { name: 'Bob' })],
    });
    assert.equal(again.changed, false);
  });

  it('names with an empty key only match when exactly equal', () => {
    const res = applyCharacterChanges([char('c1', { name: '★' })], {
      additions: [char('c2', { name: '☆' }), char('c3', { name: '★' })],
    });
    assert.deepEqual(
      res.characters.map((c) => c.id),
      ['c1', 'c2']
    );
  });

  it('appends new characters after the fresh ones', () => {
    const res = applyCharacterChanges([char('c1'), char('c2')], {
      additions: [char('c3'), char('c4')],
    });
    assert.deepEqual(
      res.characters.map((c) => c.id),
      ['c1', 'c2', 'c3', 'c4']
    );
  });

  it('local (optimistic) apply keeps in-memory fields', () => {
    const out = applyCharacterChangesLocal([char('c1')], {
      patches: { c1: { imageBase64: 'b' } },
      additions: [char('c2', { imageBase64: 'z' })],
    });
    assert.equal(out[0].imageBase64, 'b');
    assert.equal(out[1].imageBase64, 'z');
  });
});

describe('persistedNewNovel / buildSetupReplacement', () => {
  it('addNovel payload drops memory-only fields and undefined, keeps requestId', () => {
    const out = persistedNewNovel(clone(memoryOnlyFields));
    assert.equal('styleRefImages' in out, false);
    assert.deepEqual(
      findKeyPaths(out, [
        'imageBase64',
        'imageMime',
        'base64',
        'mime',
        'sceneImage',
        'sceneMime',
      ]),
      []
    );
    assert.deepEqual(findUndefinedPaths(out), []);
    // url이 있는 슬롯은 남는다
    assert.deepEqual(out.parts[0].discussionQuestions[0].sceneImages, {
      main: { url: '/api/scene-image?path=m' },
    });
    const withReq = persistedNewNovel(clone(sceneSlots));
    assert.equal(
      withReq.parts[0].discussionQuestions[3].sceneImages?.main?.requestId,
      'r2'
    );
  });

  it('handles undefined-laden novels', () => {
    assert.deepEqual(
      findUndefinedPaths(persistedNewNovel(clone(withUndefinedValues))),
      []
    );
  });

  it('setup replacement carries only parts and characters, sanitised', () => {
    const out = buildSetupReplacement({
      parts: [part('p1', [dq('q1')])],
      characters: [char('c1', { imageBase64: '', imageMime: 'image/png' })],
    });
    assert.deepEqual(Object.keys(out).sort(), ['characters', 'parts']);
    assert.deepEqual(findKeyPaths(out, ['imageBase64', 'imageMime']), []);
    assert.deepEqual(findUndefinedPaths(out), []);
  });
});

describe('scene slot patches: field-wise merge, same rule local and server', () => {
  const base = (): NovelPart[] => [
    part('p1', [
      dq('q1', {
        sceneImages: { main: { url: '/old', requestId: 'r1', error: 'e' } },
      }),
    ]),
  ];

  it('keeps server requestId when the patch only changes url', () => {
    const { parts } = applyUpdateDQ(base(), 'p1', 'q1', {
      sceneImages: { main: { url: '/new' } },
    });
    assert.deepEqual(parts[0].discussionQuestions[0].sceneImages, {
      main: { url: '/new', requestId: 'r1', error: 'e' },
    });
  });

  it('undefined slot field removes only that field', () => {
    const { parts } = applyUpdateDQ(base(), 'p1', 'q1', {
      sceneImages: { main: { error: undefined } },
    });
    assert.deepEqual(parts[0].discussionQuestions[0].sceneImages, {
      main: { url: '/old', requestId: 'r1' },
    });
  });

  it('sceneImages: undefined is a no-op on both server and local paths', () => {
    const server = applyUpdateDQ(base(), 'p1', 'q1', {
      sceneImages: undefined,
      text: 't2',
    }).parts;
    const local = applyUpdateDQLocal(base(), 'p1', 'q1', {
      sceneImages: undefined,
      text: 't2',
    });
    assert.deepEqual(server, local);
    assert.deepEqual(server[0].discussionQuestions[0].sceneImages, {
      main: { url: '/old', requestId: 'r1', error: 'e' },
    });
  });

  it('server and local agree on every patch without memory-only fields', () => {
    const patches = [
      { compositionPrompt: 'x' },
      { text: undefined },
      { sceneImages: { optionA: { url: '/a' } } },
      { sceneImages: { main: { url: '/n' } } },
      { sceneImages: { main: { error: undefined } } },
    ];
    for (const patch of patches) {
      assert.deepEqual(
        applyUpdateDQ(base(), 'p1', 'q1', patch).parts,
        applyUpdateDQLocal(base(), 'p1', 'q1', patch),
        JSON.stringify(patch)
      );
    }
  });

  it('local keeps in-memory slot fields that the server path drops', () => {
    const patch = { sceneImages: { optionA: { url: '/a', base64: 'b' } } };
    const local = applyUpdateDQLocal(base(), 'p1', 'q1', patch);
    const server = applyUpdateDQ(base(), 'p1', 'q1', patch).parts;
    assert.equal(
      local[0].discussionQuestions[0].sceneImages?.optionA?.base64,
      'b'
    );
    assert.equal(
      server[0].discussionQuestions[0].sceneImages?.optionA?.base64,
      undefined
    );
  });
});

describe('rebasePending (stale snapshot during an in-flight save)', () => {
  const server = (): Novel =>
    ({
      id: 'n1',
      title: 't',
      summary: '',
      stylePrompt: '',
      createdAt: 'x',
      characters: [char('c1', { name: 'Alice' })],
      parts: threeByThree(),
    }) as Novel;

  const addChar = (c: Character): PendingMutation => ({
    id: 1,
    apply: (n) => ({
      ...n,
      characters: applyCharacterChangesLocal(n.characters, { additions: [c] }),
    }),
  });

  it('keeps an optimistic addition visible on a snapshot that predates the commit', () => {
    const pending = [addChar(char('c2', { name: 'Bob' }))];
    const shown = rebasePending(server(), pending);
    assert.deepEqual(
      shown.characters.map((c) => c.id),
      ['c1', 'c2']
    );
  });

  it('is idempotent when the snapshot already contains the change', () => {
    const committed: Novel = {
      ...server(),
      characters: [char('c1', { name: 'Alice' }), char('c2', { name: 'Bob' })],
    };
    const shown = rebasePending(committed, [
      addChar(char('c2', { name: 'Bob' })),
    ]);
    assert.deepEqual(
      shown.characters.map((c) => c.id),
      ['c1', 'c2']
    );
  });

  it('applies several pending mutations in order and ignores none', () => {
    const pending: PendingMutation[] = [
      addChar(char('c2', { name: 'Bob' })),
      {
        id: 2,
        apply: (n) => ({
          ...n,
          parts: applyUpdateDQLocal(n.parts, 'p1', 'p1-a', {
            compositionPrompt: 'edited',
          }),
        }),
      },
      {
        id: 3,
        apply: (n) => ({
          ...n,
          parts: applyAddPartsLocal(n.parts, [part('p9', [])]),
        }),
      },
      {
        id: 4,
        apply: (n) => ({
          ...n,
          parts: applySetPartDQsLocal(n.parts, 'p3', [dq('fresh')]),
        }),
      },
    ];
    const once = rebasePending(server(), pending);
    const twice = rebasePending(once, pending);
    assert.deepEqual(once, twice); // 멱등
    assert.equal(once.characters.length, 2);
    assert.equal(
      once.parts[0].discussionQuestions[0].compositionPrompt,
      'edited'
    );
    assert.equal(once.parts[3].id, 'p9');
    assert.deepEqual(
      once.parts[2].discussionQuestions.map((d) => d.id),
      ['fresh']
    );
  });

  it('a failed (removed) mutation leaves the server view untouched', () => {
    const shown = rebasePending(server(), []);
    assert.deepEqual(shown, server());
  });

  it('does not mutate the snapshot it is given', () => {
    const snap = server();
    const frozen = structuredClone(snap);
    rebasePending(snap, [addChar(char('c2', { name: 'Bob' }))]);
    assert.deepEqual(snap, frozen);
  });
});

// ── 서버 쓰기 로직(lib/firestore.ts updatePart 계열이 쓰는 순수 함수) ──────────

const run = (id: string, status: 'running' | 'stopped' = 'running') => ({
  id,
  status,
  stage: 'images' as const,
  startedAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
});
const isCurrentRun = (
  r: { id: string; status: string } | undefined,
  id: string
) => r?.id === id && r.status === 'running';
const NOW = '2026-02-02T00:00:00.000Z';

describe('server write logic as pure functions', () => {
  it('mutatePartInList: missing part → found=false and nothing to write (D)', () => {
    const parts = threeByThree();
    const out = mutatePartInList(parts, 'gone', () => ({ result: 1 }));
    assert.equal(out.found, false);
    assert.equal(out.parts, undefined);
  });

  it('mutatePartInList: only the target index is replaced', () => {
    const parts = threeByThree();
    const out = mutatePartInList(parts, 'p2', (p) => ({
      result: 'ok',
      part: { ...p, label: 'changed' },
    }));
    assert.equal(out.result, 'ok');
    assert.equal(out.parts?.[1].label, 'changed');
    assert.equal(out.parts?.[0], parts[0]);
    assert.equal(out.parts?.[2], parts[2]);
  });

  it('applySceneSlotWrite: writes the slot, refreshes the current run, keeps other slots', () => {
    const p = part(
      'p1',
      [dq('q1', { sceneImages: { optionA: { url: '/a' } } })],
      {
        autoRun: run('r1'),
      }
    );
    const next = applySceneSlotWrite(
      p,
      'q1',
      'main',
      { url: '/m', requestId: 'rq' },
      {
        runId: 'r1',
        isCurrentRun,
        nowIso: NOW,
      }
    );
    assert.deepEqual(next?.discussionQuestions[0].sceneImages, {
      optionA: { url: '/a' },
      main: { url: '/m', requestId: 'rq' },
    });
    assert.equal(next?.autoRun?.updatedAt, NOW);
  });

  it('applySceneSlotWrite: stale run does not touch autoRun; missing question → null', () => {
    const p = part('p1', [dq('q1')], { autoRun: run('r2') });
    const next = applySceneSlotWrite(
      p,
      'q1',
      'main',
      { url: '/m' },
      {
        runId: 'r1',
        isCurrentRun,
        nowIso: NOW,
      }
    );
    assert.equal(next?.autoRun?.updatedAt, '2026-01-01T00:00:00.000Z');
    assert.equal(
      applySceneSlotWrite(
        p,
        'nope',
        'main',
        { url: '/m' },
        {
          isCurrentRun,
          nowIso: NOW,
        }
      ),
      null
    );
  });

  it('applyGeneratedQuestions: current run only, moves to the images stage', () => {
    const p = part('p1', [dq('old')], {
      autoRun: { ...run('r1'), stage: 'questions' },
    });
    let n = 0;
    const out = applyGeneratedQuestions(
      p,
      'r1',
      [{ text: 't', compositionPrompt: 'c' }],
      { isCurrentRun, newId: () => `new${++n}`, nowIso: NOW }
    );
    assert.deepEqual(
      out?.part.discussionQuestions.map((d) => d.id),
      ['new1']
    );
    assert.equal(out?.part.autoRun?.stage, 'images');
    assert.equal(
      applyGeneratedQuestions(p, 'zzz', [], {
        isCurrentRun,
        newId: () => 'x',
        nowIso: NOW,
      }),
      null
    );
  });
});

// ── 트랜잭션 경로: 가짜 NovelTx로 "서버 최신 문서에서 계산하는지" 검증 ────────────

// 한 소설 문서를 가진 가짜 DB. runTx는 Firestore 트랜잭션처럼 읽은 뒤 문서가 바뀌면
// (between 훅이 끼어들어 쓰기를 하면) 쓰기를 버리고 처음부터 다시 실행한다.
class FakeDb {
  doc: Novel | null;
  version = 0;
  attempts = 0;
  constructor(doc: Novel | null) {
    this.doc = doc;
  }
  serverWrite(fn: (n: Novel) => Novel) {
    if (!this.doc) return;
    this.doc = fn(this.doc);
    this.version++;
  }
  async runTx<T>(
    body: (tx: NovelTx) => Promise<T>,
    between?: () => void
  ): Promise<T> {
    for (let attempt = 1; attempt <= 10; attempt++) {
      this.attempts++;
      const readVersion = this.version;
      let pending = null as Record<string, unknown> | null;
      const tx: NovelTx = {
        read: async () => (this.doc ? structuredClone(this.doc) : null),
        write: (update) => {
          pending = update;
        },
      };
      const result = await body(tx);
      if (attempt === 1) between?.();
      if (this.version !== readVersion) continue; // 충돌 → 재시도
      if (pending && this.doc) {
        this.doc = { ...this.doc, ...structuredClone(pending) };
        this.version++;
      }
      return result;
    }
    throw new Error('max attempts');
  }
}

function novelOf(parts: NovelPart[], characters: Character[] = []): Novel {
  return {
    id: 'n1',
    title: 't',
    summary: '',
    stylePrompt: '',
    createdAt: 'x',
    characters,
    parts,
  };
}

const serverSlot = (
  db: FakeDb,
  partId: string,
  dqId: string,
  slot: 'main' | 'optionA' | 'optionB'
) =>
  db.serverWrite((n) => {
    const out = mutatePartInList(n.parts, partId, (p) => {
      const next = applySceneSlotWrite(
        p,
        dqId,
        slot,
        { url: `/${dqId}-${slot}`, requestId: `rq-${dqId}` },
        { isCurrentRun, nowIso: NOW }
      );
      return next ? { result: undefined, part: next } : { result: undefined };
    });
    return out.parts ? { ...n, parts: out.parts } : n;
  });

const runPlan = (
  db: FakeDb,
  plan: (n: Novel) => MutationPlan,
  between?: () => void
) => db.runTx((tx) => runNovelMutation(tx, plan), between);

describe('runNovelMutation (transaction path)', () => {
  it('computes from the document the transaction reads, not from the client view', async () => {
    const stale = novelOf(threeByThree());
    const db = new FakeDb(structuredClone(stale));
    serverSlot(db, 'p1', 'p1-a', 'main'); // 화면이 모르는 서버 쓰기
    await runPlan(db, (n) =>
      planUpdateQuestion(n, 'p1', 'p1-a', { compositionPrompt: 'edited' })
    );
    const q = db.doc?.parts[0].discussionQuestions[0];
    assert.equal(q?.compositionPrompt, 'edited');
    assert.deepEqual(q?.sceneImages, {
      main: { url: '/p1-a-main', requestId: 'rq-p1-a' },
    });
  });

  it('retries on a conflicting server write and keeps both (B)', async () => {
    const db = new FakeDb(novelOf(threeByThree()));
    await runPlan(
      db,
      (n) =>
        planUpdateQuestion(n, 'p2', 'p2-b', { compositionPrompt: 'edited' }),
      () => serverSlot(db, 'p2', 'p2-b', 'optionA') // 읽은 뒤 커밋 전에 서버가 쓴다
    );
    assert.equal(db.attempts, 2);
    const q = db.doc?.parts[1].discussionQuestions[1];
    assert.equal(q?.compositionPrompt, 'edited');
    assert.equal(q?.sceneImages?.optionA?.requestId, 'rq-p2-b');
  });

  it('writes only the touched array field', async () => {
    const db = new FakeDb(novelOf(threeByThree(), [char('c1')]));
    let written: Record<string, unknown> | null = null;
    await db.runTx(async (tx) =>
      runNovelMutation(
        {
          read: tx.read,
          write: (u) => {
            written = u;
            tx.write(u);
          },
        },
        (n) => planChangeCharacters(n, { patches: { c1: { info: 'new' } } })
      )
    );
    assert.deepEqual(Object.keys(written ?? {}), ['characters']);
  });

  it('noop does not write; a vanished novel or target throws (never silent)', async () => {
    const db = new FakeDb(novelOf(threeByThree()));
    const before = db.version;
    assert.equal(await runPlan(db, (n) => planDeleteParts(n, ['nope'])), null);
    assert.equal(await runPlan(db, (n) => planAddParts(n, [])), null);
    assert.equal(db.version, before);

    await assert.rejects(
      runPlan(db, (n) => planUpdateQuestion(n, 'p1', 'gone', { text: 'x' })),
      (e: unknown) =>
        e instanceof NovelTargetMissingError &&
        e.message === TARGET_MISSING_MESSAGE
    );
    await assert.rejects(
      runPlan(db, (n) =>
        planChangeCharacters(n, { patches: { ghost: { info: 'x' } } })
      ),
      NovelTargetMissingError
    );
    await assert.rejects(
      runPlan(db, (n) => planReplaceQuestions(n, 'gone', [dq('x')])),
      NovelTargetMissingError
    );
    await assert.rejects(
      runPlan(new FakeDb(null), (n) => planDeleteParts(n, ['p1'])),
      NovelTargetMissingError
    );
  });
});

describe('concurrency scenarios A-D over the real write paths', () => {
  const fresh = () =>
    new FakeDb(novelOf(threeByThree(), [char('c1', { name: 'Alice' })]));

  const permutations = <T>(xs: T[]): T[][] =>
    xs.length <= 1
      ? [xs]
      : xs.flatMap((x, i) =>
          permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((r) => [
            x,
            ...r,
          ])
        );

  it('A: 3 server slot writes + a client character update, every order', async () => {
    const ops: ((db: FakeDb) => Promise<void> | void)[] = [
      (db) => serverSlot(db, 'p1', 'p1-a', 'main'),
      (db) => serverSlot(db, 'p2', 'p2-a', 'main'),
      (db) => serverSlot(db, 'p3', 'p3-a', 'optionA'),
      async (db) => {
        await runPlan(db, (n) =>
          planChangeCharacters(n, { patches: { c1: { info: 'edited' } } })
        );
      },
    ];
    for (const order of permutations(ops)) {
      const db = fresh();
      for (const op of order) await op(db);
      const d = db.doc as Novel;
      assert.equal(d.characters[0].info, 'edited');
      assert.equal(
        d.parts[0].discussionQuestions[0].sceneImages?.main?.url,
        '/p1-a-main'
      );
      assert.equal(
        d.parts[1].discussionQuestions[0].sceneImages?.main?.url,
        '/p2-a-main'
      );
      assert.equal(
        d.parts[2].discussionQuestions[0].sceneImages?.optionA?.url,
        '/p3-a-optionA'
      );
    }
  });

  it('C: server question replacement vs client addChapterParts, both orders', async () => {
    const generate = (db: FakeDb) =>
      db.serverWrite((n) => {
        const out = mutatePartInList(n.parts, 'p1', (p) => {
          const next = applyGeneratedQuestions(
            p,
            'run1',
            [{ text: 'q', compositionPrompt: 'c' }],
            {
              isCurrentRun,
              newId: () => 'gen1',
              nowIso: NOW,
            }
          );
          return next
            ? { result: undefined, part: next.part }
            : { result: undefined };
        });
        return out.parts ? { ...n, parts: out.parts } : n;
      });
    const add = (db: FakeDb) =>
      runPlan(db, (n) => planAddParts(n, [part('p4', []), part('p5', [])]));
    for (const order of [
      [generate, add],
      [add, generate],
    ]) {
      const db = fresh();
      db.serverWrite((n) => ({
        ...n,
        parts: n.parts.map((p) =>
          p.id === 'p1' ? { ...p, autoRun: run('run1') } : p
        ),
      }));
      for (const op of order) await op(db);
      const d = db.doc as Novel;
      assert.deepEqual(
        d.parts.map((p) => p.id),
        ['p1', 'p2', 'p3', 'p4', 'p5']
      );
      assert.deepEqual(
        d.parts[0].discussionQuestions.map((q) => q.id),
        ['gen1']
      );
      assert.equal(d.parts[0].autoRun?.stage, 'images');
    }
  });

  it('C2: saving a prompt for a question the server just replaced is reported, not dropped', async () => {
    const db = fresh();
    db.serverWrite((n) => ({
      ...n,
      parts: n.parts.map((p) =>
        p.id === 'p1' ? { ...p, discussionQuestions: [dq('gen1')] } : p
      ),
    }));
    await assert.rejects(
      runPlan(db, (n) =>
        planUpdateQuestion(n, 'p1', 'p1-a', { compositionPrompt: 'late' })
      ),
      NovelTargetMissingError
    );
    assert.deepEqual(
      db.doc?.parts[0].discussionQuestions.map((q) => q.id),
      ['gen1']
    );
  });

  it('D: client deleteParts vs server slot writes; late write to a deleted part is a no-op', async () => {
    const db = fresh();
    serverSlot(db, 'p1', 'p1-a', 'main');
    await runPlan(db, (n) => planDeleteParts(n, ['p2']));
    serverSlot(db, 'p2', 'p2-a', 'main'); // 삭제된 챕터의 늦은 쓰기 → 아무 일도 없다
    serverSlot(db, 'p3', 'p3-a', 'optionB');
    const d = db.doc as Novel;
    assert.deepEqual(
      d.parts.map((p) => p.id),
      ['p1', 'p3']
    );
    assert.equal(
      d.parts[0].discussionQuestions[0].sceneImages?.main?.url,
      '/p1-a-main'
    );
    assert.equal(
      d.parts[1].discussionQuestions[0].sceneImages?.optionB?.url,
      '/p3-a-optionB'
    );
  });

  it('D2: delete racing with a slot write inside the same transaction window (retry)', async () => {
    const db = fresh();
    await runPlan(
      db,
      (n) => planDeleteParts(n, ['p2']),
      () => serverSlot(db, 'p1', 'p1-b', 'main')
    );
    const d = db.doc as Novel;
    assert.equal(db.attempts, 2);
    assert.deepEqual(
      d.parts.map((p) => p.id),
      ['p1', 'p3']
    );
    assert.equal(
      d.parts[0].discussionQuestions[1].sceneImages?.main?.url,
      '/p1-b-main'
    );
  });

  it('sequential client saves (handleSaveAll, saveCharImage → imageGenerated) all persist', async () => {
    const db = fresh();
    for (const q of ['a', 'b', 'c']) {
      await runPlan(db, (n) =>
        planUpdateQuestion(n, 'p1', `p1-${q}`, {
          compositionPrompt: `new-${q}`,
        })
      );
    }
    await runPlan(db, (n) =>
      planChangeCharacters(n, {
        patches: { c1: { imageUrl: 'https://example.invalid/c1' } },
      })
    );
    await runPlan(db, (n) =>
      planChangeCharacters(n, { patches: { c1: { imageGenerated: true } } })
    );
    const d = db.doc as Novel;
    assert.deepEqual(
      d.parts[0].discussionQuestions.map((q) => q.compositionPrompt),
      ['new-a', 'new-b', 'new-c']
    );
    assert.equal(d.characters[0].imageUrl, 'https://example.invalid/c1');
    assert.equal(d.characters[0].imageGenerated, true);
  });

  it('double click on "add characters": the second write is a noop (no duplicate)', async () => {
    const db = fresh();
    const first = [char('x1', { name: 'Bob' })];
    const second = [char('x2', { name: 'Bob' })]; // 두 번째 클릭은 새 UUID
    assert.deepEqual(
      await runPlan(db, (n) => planChangeCharacters(n, { additions: first })),
      {
        characters: [
          char('c1', { name: 'Alice' }),
          char('x1', { name: 'Bob' }),
        ],
      }
    );
    assert.deepEqual(
      await runPlan(db, (n) => planChangeCharacters(n, { additions: second })),
      null
    );
    assert.deepEqual(
      db.doc?.characters.map((c) => c.id),
      ['c1', 'x1']
    );
  });
});

describe('pending queue / settle rules (store의 저장 중 항목 처리)', () => {
  const base = (): Novel => ({
    ...novelOf(threeByThree(), [char('c1', { name: 'Alice' })]),
    stylePrompt: 'a',
  });
  const setStyle = (value: string) => (n: Novel) => ({
    ...n,
    stylePrompt: value,
  });

  it('stale overwrite: a finished change is never re-applied (A then B)', () => {
    // 탭 A가 "a"로 저장 → 끝남(항목 제거). 나중에 탭 B가 "b"로 바꾼 스냅샷이 온다.
    const q = createPendingQueue();
    const h = q.add('n1', setStyle('a'));
    assert.equal(q.rebase({ ...base(), stylePrompt: 'x' }).stylePrompt, 'a'); // 저장 중
    q.remove(h); // 저장이 끝나는 순간 제거
    const bSnapshot = { ...base(), stylePrompt: 'b' };
    assert.equal(q.rebase(bSnapshot).stylePrompt, 'b');
    assert.equal(q.size(), 0);
  });

  it('snapshot before commit: the in-flight change stays visible, then settles to server', () => {
    const q = createPendingQueue();
    const newChar = char('c2', { name: 'Bob' });
    const h = q.add('n1', (n) => ({
      ...n,
      characters: applyCharacterChangesLocal(n.characters, {
        additions: [newChar],
      }),
    }));
    const beforeCommit = base(); // 커밋 전 스냅샷
    assert.deepEqual(
      q.rebase(beforeCommit).characters.map((c) => c.id),
      ['c1', 'c2']
    );
    // 커밋이 먼저 끝났지만 스냅샷은 이미 담고 있는 경우
    const written = { characters: [char('c1', { name: 'Alice' }), newChar] };
    const afterCommit: Novel = { ...base(), characters: written.characters };
    assert.equal(canResyncAfterWrite(afterCommit, written), true);
    // 아직 스냅샷이 커밋을 담지 않았으면 화면을 건드리지 않는다
    assert.equal(canResyncAfterWrite(beforeCommit, written), false);
    assert.equal(canResyncAfterWrite(undefined, written), false);
    q.remove(h);
    // 제거 뒤에는 어떤 스냅샷 위에도 다시 얹지 않는다
    assert.equal(q.rebase(beforeCommit).characters.length, 1);
  });

  it('no-op write: nothing written means the server value is the truth', () => {
    const q = createPendingQueue();
    const h = q.add('n1', (n) => ({
      ...n,
      parts: applySetPartDQsLocal(n.parts, 'p1', [dq('ghost')]),
    }));
    assert.equal(canResyncAfterWrite(base(), null), true);
    assert.equal(canResyncAfterWrite(undefined, null), true);
    q.remove(h); // 쓴 게 없으면 즉시 제거 → 이후 슬롯 스냅샷 위에 다시 얹히지 않는다
    const slotSnapshot = base();
    slotSnapshot.parts[0].discussionQuestions[0].sceneImages = {
      main: { url: '/m' },
    };
    const shown = q.rebase(slotSnapshot);
    assert.equal(shown.parts[0].discussionQuestions[0].id, 'p1-a');
    assert.equal(
      shown.parts[0].discussionQuestions[0].sceneImages?.main?.url,
      '/m'
    );
  });

  it('only entries of the same novel are applied; clear() empties the queue', () => {
    const q = createPendingQueue();
    q.add('other', setStyle('zzz'));
    q.add('n1', setStyle('mine'));
    assert.equal(q.rebase(base()).stylePrompt, 'mine');
    q.clear();
    assert.equal(q.rebase(base()).stylePrompt, 'a');
  });

  it('reflectsWrite compares only the written fields, ignoring undefined keys', () => {
    const server = base();
    assert.equal(
      reflectsWrite(server, { parts: structuredClone(server.parts) }),
      true
    );
    const changed = structuredClone(server.parts);
    changed[0].discussionQuestions[0].text = 'other';
    assert.equal(reflectsWrite(server, { parts: changed }), false);
    assert.equal(
      reflectsWrite(server, {
        characters: [{ ...server.characters[0], imageUrl: undefined }],
      }),
      true
    );
  });
});

describe('carryStyleRefImages', () => {
  const images = [{ id: 'i', base64: 'b', mime: 'image/png' }];
  const novel = (id: string) => ({ id }) as Novel;

  it('keeps in-memory reference images across a snapshot', () => {
    const [a, b] = carryStyleRefImages(
      [novel('a'), novel('b')],
      [{ ...novel('a'), styleRefImages: images }]
    );
    assert.equal(a.styleRefImages, images);
    assert.equal('styleRefImages' in b, false);
  });
});

describe('isSameName', () => {
  it('ignores case and quotes, like the save dedupe', () => {
    assert.equal(isSameName('Alice', 'alice'), true);
    assert.equal(isSameName('"Alice"', 'Alice'), true);
    assert.equal(isSameName('Alice', 'Alicia'), false);
  });
});
