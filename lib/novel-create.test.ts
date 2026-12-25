import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { normalizeNovel } from './novel-convert.ts';
import { persistedNewNovel } from './novel-mutations.ts';
import {
  createNovel,
  type DocPath,
  NEW_NOVEL_SCHEMA_VERSION,
  readNovelV2,
  type V2Db,
} from './novel-v2.ts';

type Rec = Record<string, unknown>;

const blank = persistedNewNovel({
  id: 'n1',
  title: 't',
  summary: '',
  stylePrompt: '',
  createdAt: 'c',
  characters: [],
  parts: [],
});

function memoryDb() {
  const docs = new Map<string, Rec>();
  let transactions = 0;
  const key = (p: DocPath) => p.join('/');
  const db: V2Db = {
    get: async (p) => docs.get(key(p)) ?? null,
    list: async (p) =>
      [...docs]
        .filter(([k]) => k.startsWith(`${key(p)}/`))
        .filter(([k]) => k.split('/').length === p.length + 1)
        .map(([k, data]) => ({ id: k.split('/').at(-1) as string, data })),
    transaction: (run) => {
      transactions++;
      return run({
        get: async (p) => docs.get(key(p)) ?? null,
        create: (p, data) => docs.set(key(p), data),
        update: () => assert.fail('unexpected'),
        delete: () => assert.fail('unexpected'),
      });
    },
  };
  return { db, docs, transactions: () => transactions };
}

describe('새 소설 생성', () => {
  it('stays v1 until the pilot passes', () => {
    assert.equal(NEW_NOVEL_SCHEMA_VERSION, 1);
  });

  it('v1: writes the one document', async () => {
    const t = memoryDb();
    let written: unknown;
    await createNovel(t.db, blank, 1, async (n) => {
      written = n;
    });
    assert.deepEqual(written, blank);
    assert.equal(t.transactions(), 0);
  });

  it('v2: meta and children in one transaction, readable as the same novel', async () => {
    const full = {
      ...blank,
      characters: [
        { id: 'c', name: 'a', info: '', textPrompt: '', createdAt: 'c' },
      ],
      parts: [
        {
          id: 'p',
          label: 'l',
          content: 'x',
          discussionQuestions: [{ id: 'q', text: 'q', compositionPrompt: '' }],
        },
      ],
    };
    for (const source of [blank, full]) {
      const t = memoryDb();
      await createNovel(t.db, source, 2, async () => assert.fail('v1'));
      const meta = t.docs.get('n1') as Rec;
      assert.equal(meta.schemaVersion, 2);
      assert.equal(meta.partCount, source.parts.length);
      assert.equal(meta.id, 'n1');
      assert.equal('parts' in meta || 'characters' in meta, false);
      assert.equal(t.transactions(), 1);
      const { schemaVersion: _v, ...expected } = source as typeof source & {
        schemaVersion?: number;
      };
      assert.deepEqual(
        normalizeNovel(await readNovelV2(t.db, 'n1')),
        normalizeNovel(expected)
      );
    }
  });
});
