// 쓰기 시각 도장 (SA-06 규칙 0). serverTimestamp()는 네트워크 없이 센티널 객체만
// 만들므로 SDK를 그대로 불러 쓴다(초기화·접속 없음).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FieldValue, serverTimestamp } from 'firebase/firestore';
import type { Novel } from '../types/index';
import { clone, sceneSlots } from './__fixtures__/novel-shapes.ts';
import {
  buildMetaUpdate,
  canResyncAfterWrite,
  mutatePartInList,
  persistedNewNovel,
  rebasePending,
  reflectsWrite,
  stripUndefined,
} from './novel-mutations.ts';
import { stampNovelWrite } from './novel-stamp.ts';
import {
  type MutationPlan,
  planAddParts,
  planChangeCharacters,
  planDeleteParts,
  planReplaceQuestions,
  planReplaceSetupResult,
  planUpdateQuestion,
  runNovelMutation,
} from './novel-tx.ts';

// 살아 있는 센티널인지: FieldValue 인스턴스이고 serverTimestamp()와 같다.
function assertStamped(payload: unknown) {
  const value = (payload as { updatedAt?: unknown }).updatedAt;
  assert.ok(value instanceof FieldValue, 'updatedAt is not a FieldValue');
  assert.ok(value.isEqual(serverTimestamp()), 'not serverTimestamp()');
}

// 읽어 온 문서의 updatedAt 흉내(실제는 Timestamp 객체).
const readBack = { seconds: 1, nanoseconds: 0 } as unknown as NonNullable<
  Novel['updatedAt']
>;

// 합성 소설: 챕터·질문·캐릭터가 있는 것.
function baseNovel(): Novel {
  const n = clone(sceneSlots);
  n.characters = [
    {
      id: 'c1',
      name: 'n1',
      info: 'i',
      textPrompt: 't',
      createdAt: '2026-01-01T00:00:00.000Z',
    },
  ];
  return n;
}

describe('stampNovelWrite', () => {
  it('adds the serverTimestamp sentinel without touching the input', () => {
    const input = { title: 't' };
    const out = stampNovelWrite(input);
    assertStamped(out);
    assert.equal(out.title, 't');
    assert.deepEqual(input, { title: 't' });
  });

  it('replaces a value that was read back', () => {
    assertStamped(stampNovelWrite({ updatedAt: readBack }));
    assertStamped(stampNovelWrite({ updatedAt: null }));
  });

  it('cleaning after stamping destroys the sentinel, stamping after keeps it', () => {
    const wrongOrder = stripUndefined(
      stampNovelWrite({ title: 't', gone: undefined })
    );
    assert.equal(
      (wrongOrder.updatedAt as unknown) instanceof FieldValue,
      false
    );

    const rightOrder = stampNovelWrite(
      stripUndefined({ title: 't', gone: undefined })
    );
    assertStamped(rightOrder);
    assert.equal('gone' in rightOrder, false);
  });
});

describe('write payloads', () => {
  it('create: the read-back updatedAt is dropped, then stamped', () => {
    const cleaned = persistedNewNovel({ ...baseNovel(), updatedAt: readBack });
    assert.equal('updatedAt' in cleaned, false);
    assertStamped(stampNovelWrite(cleaned));
  });

  it('meta update: a patch cannot carry updatedAt', () => {
    const fields = buildMetaUpdate(
      { title: 't', ...({ updatedAt: readBack } as object) },
      'DELETE'
    );
    assert.deepEqual(fields, { title: 't' });
    assertStamped(stampNovelWrite(fields ?? {}));
  });

  const plans: Record<string, (n: Novel) => MutationPlan> = {
    changeCharacters: (n) =>
      planChangeCharacters(n, { patches: { c1: { info: 'x' } } }),
    updateQuestion: (n) =>
      planUpdateQuestion(n, n.parts[0].id, firstDq(n), { text: 'x' }),
    replaceQuestions: (n) =>
      planReplaceQuestions(n, n.parts[0].id, [
        { id: 'new', text: 't', compositionPrompt: '' },
      ]),
    addParts: (n) =>
      planAddParts(n, [
        { id: 'p-new', label: 'l', content: 'c', discussionQuestions: [] },
      ]),
    deleteParts: (n) => planDeleteParts(n, [n.parts[0].id]),
    replaceSetupResult: (n) =>
      planReplaceSetupResult({ parts: n.parts, characters: n.characters }),
  };
  const firstDq = (n: Novel) => n.parts[0].discussionQuestions[0].id;

  for (const [name, plan] of Object.entries(plans)) {
    it(`transaction ${name}: stamped at the write, not in the returned value`, async () => {
      let sent: unknown;
      const server = { ...baseNovel(), updatedAt: readBack };
      const written = await runNovelMutation(
        {
          read: async () => server,
          // novel-repo의 어댑터와 같은 모양(가드 테스트가 SDK 호출 자리를 검사한다).
          write: (update) => {
            sent = stampNovelWrite(update);
          },
        },
        plan
      );
      assertStamped(sent);
      assert.ok(written);
      assert.equal('updatedAt' in written, false);
    });
  }

  it('server updatePart: cleaned parts, then stamped', () => {
    const n = baseNovel();
    const outcome = mutatePartInList(n.parts, n.parts[0].id, (part) => ({
      result: undefined,
      part: { ...part, sourceFileId: undefined },
    }));
    const payload = stampNovelWrite({ parts: stripUndefined(outcome.parts) });
    assertStamped(payload);
    assert.equal('sourceFileId' in (payload.parts?.[0] ?? {}), false);
  });
});

describe('snapshots that carry updatedAt', () => {
  for (const [label, updatedAt] of [
    ['a Timestamp', readBack],
    ['null (local write still pending)', null],
  ] as const) {
    it(`does not disturb pending-write reconciliation: ${label}`, () => {
      const server = { ...baseNovel(), updatedAt };
      const written = { parts: clone(server.parts) };
      assert.equal(reflectsWrite(server, written), true);
      assert.equal(canResyncAfterWrite(server, written), true);
      const rebased = rebasePending(server, [
        { id: 1, apply: (n) => ({ ...n, title: 'x' }) },
      ]);
      assert.equal(rebased.updatedAt, updatedAt);
    });
  }
});
