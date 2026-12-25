// v2(서브컬렉션) 소설의 읽기·쓰기 로직 (SA-06 S2). SDK를 import하지 않고 V2Db에만
// 의존한다 — 실제 어댑터는 lib/novel-store-v2.ts, 테스트는 메모리 가짜를 넣는다.
//
// 쓰기 방식: 필요한 문서만 읽어 옛 배열 모양으로 조립 → v1과 같은 plan 함수를 적용 →
// 전·후를 toV2로 바꿔 달라진 필드만 쓴다. 그래서 v1과 결과(순서 포함)가 같다.
//
// Web SDK 트랜잭션은 질의를 못 한다. 문서 목록이 필요한 작업은 트랜잭션 밖에서 서버
// 목록을 읽고, 트랜잭션 안에서 meta.structureRev가 그대로인지 확인한다. 하위 문서를
// 만들거나 지우는 쓰기는 모두 structureRev를 올리므로, 그 사이의 추가·삭제는 다시
// 목록을 읽는 것으로 처리된다(도장을 모르는 옛 코드는 하위 문서를 쓰지 않는다. 콘솔·
// 스크립트의 직접 수정만 감지하지 못한다).
import type { Novel, NovelPart } from '../types/index';
import type {
  CharacterDocV2,
  NovelMetaV2,
  NovelV2Docs,
  PartDocV2,
  QuestionDocV2,
  V2Doc,
  V2QuestionDoc,
} from '../types/v2';
import { fromV2, ORDER_STEP, SCENE_SLOTS, toV2 } from './novel-convert.ts';
import { deepEqual, stripUndefined } from './novel-mutations.ts';
import {
  assertWritable,
  type MutationPlan,
  type NovelDocUpdate,
  NovelFrozenError,
  NovelTargetMissingError,
  NovelVersionChangedError,
  versionOf,
} from './novel-tx.ts';

// 새 소설의 저장 구조. 파일럿 이전이 통과하면 2로 바꾼다(SA-06 S3-8).
export const NEW_NOVEL_SCHEMA_VERSION: 1 | 2 = 1;

export const MAX_TRANSACTION_WRITES = 500;
const DELETE_CHUNK = 450;
const ATTEMPTS = 10;

type Rec = Record<string, unknown>;

// 경로는 novels 컬렉션 아래의 조각들: [novelId], [novelId, 'parts', partId] …
export type DocPath = string[];

export interface ListedDoc {
  id: string;
  data: Rec;
}

export interface V2Tx {
  get(path: DocPath): Promise<Rec | null>;
  create(path: DocPath, data: Rec): void;
  // data의 키는 점 경로일 수 있다. remove의 필드는 지운다.
  update(path: DocPath, data: Rec, remove: string[]): void;
  delete(path: DocPath): void;
}

// get·list는 캐시가 아니라 서버를 읽어야 한다.
export interface V2Db {
  get(path: DocPath): Promise<Rec | null>;
  list(path: DocPath): Promise<ListedDoc[]>;
  transaction<T>(run: (tx: V2Tx) => Promise<T>): Promise<T>;
}

export type WriteOp =
  | { type: 'create'; path: DocPath; data: Rec }
  | { type: 'update'; path: DocPath; data: Rec; remove: string[] }
  | { type: 'delete'; path: DocPath };

// 이 작업이 읽을 문서. 'all'과 questionsOf는 목록 질의가 필요하다.
export interface Scope {
  characters?: 'all' | string[];
  parts?: 'all' | string[];
  questionsOf?: 'all' | string[]; // 이 챕터들의 질문 전부
  question?: { partId: string; id: string };
}

export interface Loaded {
  characters: V2Doc<CharacterDocV2>[];
  parts: V2Doc<PartDocV2>[];
  questions: V2QuestionDoc[];
}

const revOf = (meta: Rec): number =>
  typeof meta.structureRev === 'number' ? meta.structureRev : 0;

// ── 조립 ─────────────────────────────────────────────────────────

export function asDocs<T>(docs: readonly ListedDoc[]): V2Doc<T>[] {
  return docs.map((d) => ({ id: d.id, data: d.data as unknown as T }));
}

export function assembleNovel(
  novelId: string,
  meta: Rec,
  loaded: Loaded
): Novel {
  return fromV2({
    meta: { id: novelId, data: meta as unknown as NovelMetaV2 },
    ...loaded,
  });
}

function assembleSubset(novelId: string, loaded: Loaded): Novel {
  const meta = { id: novelId, partCount: loaded.parts.length };
  return assembleNovel(novelId, meta as unknown as Rec, loaded);
}

// ── 쓰기 계획 ─────────────────────────────────────────────────────

// after 배열의 순서를 그대로 재현하는 order. 기존 값이 앞 항목보다 크면 유지하고,
// 아니면(새 문서 등) 앞 항목 + ORDER_STEP.
function assignOrders(
  ids: readonly string[],
  existing: Map<string, number>
): Map<string, number> {
  const out = new Map<string, number>();
  let last = 0;
  for (const id of ids) {
    const kept = existing.get(id);
    last = kept !== undefined && kept > last ? kept : last + ORDER_STEP;
    out.set(id, last);
  }
  return out;
}

// 두 문서 값의 차이. sceneImages는 슬롯 단위 점 경로로 쓴다.
function diffDoc(before: Rec, after: Rec): { data: Rec; remove: string[] } {
  const data: Rec = {};
  const remove: string[] = [];
  const compare = (path: string, a: unknown, b: unknown) => {
    if (b === undefined) {
      if (a !== undefined) remove.push(path);
    } else if (!deepEqual(a, b)) data[path] = b;
  };
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (key === 'order') continue;
    if (key !== 'sceneImages') {
      compare(key, before[key], after[key]);
      continue;
    }
    for (const slot of SCENE_SLOTS)
      compare(
        `sceneImages.${slot}`,
        (before[key] as Rec | undefined)?.[slot],
        (after[key] as Rec | undefined)?.[slot]
      );
  }
  return { data, remove };
}

interface Item {
  key: string;
  path: DocPath;
  data: Rec;
}

function items(novelId: string, novel: Novel) {
  const docs = toV2({ ...novel, id: novelId });
  return {
    characters: docs.characters.map((c) => ({
      key: c.id,
      path: [novelId, 'characters', c.id],
      data: c.data as unknown as Rec,
    })),
    parts: docs.parts.map((p) => ({
      key: p.id,
      path: [novelId, 'parts', p.id],
      data: p.data as unknown as Rec,
    })),
    questions: docs.questions.map((q) => ({
      key: q.id,
      group: q.partId,
      path: [novelId, 'parts', q.partId, 'questions', q.id],
      data: q.data as unknown as Rec,
    })),
  };
}

function diffGroup(
  before: Item[],
  after: Item[],
  orders: Map<string, number>,
  ops: WriteOp[]
): void {
  const old = new Map(before.map((i) => [i.key, i]));
  const next = assignOrders(
    after.map((i) => i.key),
    orders
  );
  for (const item of after) {
    const prev = old.get(item.key);
    const order = next.get(item.key) as number;
    old.delete(item.key);
    if (!prev) {
      ops.push({
        type: 'create',
        path: item.path,
        data: stripUndefined({ ...item.data, order }),
      });
      continue;
    }
    const { data, remove } = diffDoc(prev.data, item.data);
    if (orders.get(item.key) !== order) data.order = order;
    if (Object.keys(data).length > 0 || remove.length > 0)
      ops.push({ type: 'update', path: item.path, data, remove });
  }
  for (const gone of old.values())
    ops.push({ type: 'delete', path: gone.path });
}

const orderMap = (docs: readonly { id: string; data: { order: number } }[]) =>
  new Map(docs.map((d) => [d.id, d.data.order]));

// 읽은 문서에 plan을 적용해 하위 문서 쓰기를 계산한다(meta 쓰기는 runV2Write가 더한다).
export function planV2Write(
  novelId: string,
  loaded: Loaded,
  plan: (novel: Novel) => MutationPlan
): { ops: WriteOp[]; update: NovelDocUpdate | null; partCount: number } {
  const current = assembleSubset(novelId, loaded);
  const result = plan(current);
  if (result.kind === 'missing') throw new NovelTargetMissingError(result.what);
  if (result.kind === 'noop')
    return { ops: [], update: null, partCount: current.parts.length };
  const update = stripUndefined(result.update);
  const next = {
    ...current,
    characters: update.characters ?? current.characters,
    parts: update.parts ?? current.parts,
  };
  const a = items(novelId, current);
  const b = items(novelId, next);
  const ops: WriteOp[] = [];
  diffGroup(a.characters, b.characters, orderMap(loaded.characters), ops);
  diffGroup(a.parts, b.parts, orderMap(loaded.parts), ops);
  const questionOrders = orderMap(loaded.questions);
  for (const partId of new Set(
    [...a.questions, ...b.questions].map((q) => q.group)
  )) {
    diffGroup(
      a.questions.filter((q) => q.group === partId),
      b.questions.filter((q) => q.group === partId),
      questionOrders,
      ops
    );
  }
  return { ops, update, partCount: next.parts.length };
}

// ── 쓰기 실행 ─────────────────────────────────────────────────────

class StaleListError extends Error {}

interface Listing {
  rev: number;
  characters: string[] | null;
  parts: string[] | null;
  questions: { partId: string; id: string }[];
}

async function listQuestions(db: V2Db, novelId: string, partIds: string[]) {
  const lists = await Promise.all(
    partIds.map(async (partId) =>
      (await db.list([novelId, 'parts', partId, 'questions'])).map((q) => ({
        partId,
        id: q.id,
      }))
    )
  );
  return lists.flat();
}

async function listScope(
  db: V2Db,
  novelId: string,
  scope: Scope
): Promise<Listing | null> {
  const { characters, parts, questionsOf } = scope;
  if (characters !== 'all' && parts !== 'all' && !questionsOf) return null;
  // structureRev를 목록보다 먼저 읽는다.
  const meta = await db.get([novelId]);
  assertWritable(meta, 2);
  const ids = async (name: string) =>
    (await db.list([novelId, name])).map((d) => d.id);
  const allParts =
    parts === 'all' || questionsOf === 'all' ? await ids('parts') : null;
  return {
    rev: revOf(meta as Rec),
    characters: characters === 'all' ? await ids('characters') : null,
    parts: parts === 'all' ? allParts : null,
    questions: questionsOf
      ? await listQuestions(
          db,
          novelId,
          questionsOf === 'all' ? (allParts as string[]) : questionsOf
        )
      : [],
  };
}

async function loadScope(
  tx: V2Tx,
  novelId: string,
  scope: Scope,
  listing: Listing | null
): Promise<Loaded> {
  const read = async (path: DocPath, id: string) => {
    const data = await tx.get(path);
    return data ? { id, data } : null;
  };
  const collect = async <T>(name: string, ids: string[]) =>
    asDocs<T>(
      (
        await Promise.all(ids.map((id) => read([novelId, name, id], id)))
      ).filter((d) => d !== null)
    );
  const characterIds =
    listing?.characters ??
    (Array.isArray(scope.characters) ? scope.characters : []);
  const partIds =
    listing?.parts ?? (Array.isArray(scope.parts) ? scope.parts : []);
  const wanted = [...(listing?.questions ?? [])];
  const one = scope.question;
  if (one && !wanted.some((q) => q.id === one.id)) wanted.push(one);

  const characters = await collect<CharacterDocV2>('characters', characterIds);
  const parts = await collect<PartDocV2>('parts', partIds);
  const known = new Set(parts.map((p) => p.id));
  const questions = await Promise.all(
    wanted
      .filter((q) => known.has(q.partId))
      .map(async ({ partId, id }) => {
        const doc = await read([novelId, 'parts', partId, 'questions', id], id);
        return doc
          ? { id, partId, data: doc.data as unknown as QuestionDocV2 }
          : null;
      })
  );
  return { characters, parts, questions: questions.filter((q) => q !== null) };
}

function applyOp(tx: V2Tx, op: WriteOp): void {
  if (op.type === 'create') tx.create(op.path, op.data);
  else if (op.type === 'update') tx.update(op.path, op.data, op.remove);
  else tx.delete(op.path);
}

// 트랜잭션 한 번에 읽고 계획하고 쓴다. 쓴 게 있으면 true.
export async function runV2Write(
  db: V2Db,
  novelId: string,
  scope: Scope,
  plan: (novel: Novel) => MutationPlan
): Promise<boolean> {
  for (let attempt = 1; ; attempt++) {
    const listing = await listScope(db, novelId, scope);
    try {
      return await db.transaction(async (tx) => {
        const meta = await tx.get([novelId]);
        assertWritable(meta, 2);
        const rev = revOf(meta as Rec);
        if (listing && listing.rev !== rev) throw new StaleListError();
        const loaded = await loadScope(tx, novelId, scope, listing);
        const { ops, partCount } = planV2Write(novelId, loaded, plan);
        if (ops.length === 0) return false;
        // 하위 문서를 만들거나 지우면 다른 쓰기가 낡은 목록을 쓰지 않게 표시한다.
        if (ops.some((op) => op.type !== 'update')) {
          ops.push({
            type: 'update',
            path: [novelId],
            data: {
              structureRev: rev + 1,
              ...(scope.parts === 'all' ? { partCount } : {}),
            },
            remove: [],
          });
        }
        if (ops.length > MAX_TRANSACTION_WRITES)
          throw new Error(
            `한 번에 저장할 수 있는 양(${MAX_TRANSACTION_WRITES}개)을 넘었어요`
          );
        for (const op of ops) applyOp(tx, op);
        return true;
      });
    } catch (e) {
      if (!(e instanceof StaleListError)) throw e;
      if (attempt >= ATTEMPTS)
        throw new Error('다른 변경이 계속돼서 저장하지 못했어요');
    }
  }
}

// ── 새 소설 ───────────────────────────────────────────────────────

// novel은 저장할 값만 남긴 것(persistedNewNovel). v1은 createV1(문서 하나)로 만들고,
// v2는 meta와 하위 문서를 트랜잭션 하나로 만들어 일부만 생기지 않게 한다.
export async function createNovel(
  db: V2Db,
  novel: Novel,
  version: 1 | 2,
  createV1: (novel: Novel) => Promise<void>
): Promise<void> {
  if (version === 1) return createV1(novel);
  const { meta } = toV2(novel);
  const all = items(novel.id, novel);
  const docs = [...all.characters, ...all.parts, ...all.questions];
  if (docs.length >= MAX_TRANSACTION_WRITES)
    throw new Error(
      `한 번에 저장할 수 있는 양(${MAX_TRANSACTION_WRITES}개)을 넘었어요`
    );
  await db.transaction(async (tx) => {
    tx.create([novel.id], stripUndefined(meta.data) as unknown as Rec);
    for (const d of docs) tx.create(d.path, stripUndefined(d.data));
  });
}

// ── 최상위 필드·삭제 (v1·v2 공통) ──────────────────────────────────

export async function writeMeta(
  db: V2Db,
  novelId: string,
  fields: Rec
): Promise<void> {
  const remove = Object.keys(fields).filter((k) => fields[k] === undefined);
  await db.transaction(async (tx) => {
    assertWritable(await tx.get([novelId]));
    tx.update([novelId], stripUndefined(fields), remove);
  });
}

// 지워진 챕터 문서 아래의 질문은 목록에 안 나오므로, 알고 있는 챕터 id
// (knownPartIds)는 문서가 없어도 질문을 읽는다.
async function childPaths(
  db: V2Db,
  novelId: string,
  knownPartIds: readonly string[] = []
): Promise<DocPath[]> {
  const under = async (...path: string[]) =>
    (await db.list([novelId, ...path])).map((d) => [novelId, ...path, d.id]);
  const parts = await under('parts');
  const partIds = new Set([...parts.map((p) => p[2]), ...knownPartIds]);
  const questions = await Promise.all(
    [...partIds].map((id) => under('parts', id, 'questions'))
  );
  return [
    ...questions.flat(),
    ...parts,
    ...(await under('characters')),
    ...(await under('sceneVersions')),
    ...(await under('feedbackBatches')),
  ];
}

// v1: 문서를 지운다. 이미 없으면 아무것도 하지 않는다. 롤백했거나 이행이 중단된
// 소설에는 하위 문서가 남아 있어 함께 지운다. 소설 문서는 마지막에 지우므로 중간에
// 끊겨도 다시 지우면 되고, 모든 삭제 트랜잭션이 v1·동결 아님을 다시 확인한다.
export async function removeV1Novel(db: V2Db, novelId: string): Promise<void> {
  const check = (meta: Rec) => {
    // deleting은 v2 삭제 표시다. 지우다 만 삭제는 v2 쪽에서 이어서 한다.
    if (meta.deleting === true) throw new NovelVersionChangedError(2);
    assertWritable(meta, 1);
  };
  const before = await db.get([novelId]);
  if (!before) return;
  check(before);
  let children: DocPath[] = [];
  try {
    const parts = Array.isArray(before.parts) ? before.parts : [];
    children = await childPaths(
      db,
      novelId,
      parts.map((p: { id?: unknown }) => p?.id).filter((id) => !!id) as string[]
    );
  } catch (e) {
    // 남은 하위 문서는 앱이 읽지 않으므로, 목록을 못 읽어도 소설 삭제는 막지 않는다.
    console.warn('[novels] 하위 문서 목록을 읽지 못했어요', novelId, e);
  }
  do {
    const chunk = children.splice(0, DELETE_CHUNK);
    const last = children.length === 0;
    await db.transaction(async (tx) => {
      const meta = await tx.get([novelId]);
      if (!meta) return;
      check(meta);
      for (const path of chunk) tx.delete(path);
      if (last) tx.delete([novelId]);
    });
  } while (children.length > 0);
}

// v2: Firestore는 하위 문서를 따라 지우지 않는다. 트랜잭션 하나에 담기면 한 번에
// 지우고, 아니면 meta에 deleting을 먼저 표시해(화면에서 숨고 쓰기가 거부된다) 하위
// 문서를 나눠 지운 뒤 meta를 지운다. 중간에 끊겨도 다시 실행하면 이어진다.
export async function removeV2Novel(db: V2Db, novelId: string): Promise<void> {
  const check = (meta: Rec) => {
    if (meta.migrating === true) throw new NovelFrozenError();
    if (versionOf(meta) !== 2) throw new NovelVersionChangedError(1);
  };
  for (let attempt = 1; ; attempt++) {
    const before = await db.get([novelId]);
    if (!before) return;
    check(before);
    const children = await childPaths(db, novelId);
    const atOnce =
      before.deleting !== true && children.length < MAX_TRANSACTION_WRITES;
    try {
      await db.transaction(async (tx) => {
        const meta = await tx.get([novelId]);
        if (!meta) return;
        check(meta);
        if (atOnce) {
          if (revOf(meta) !== revOf(before)) throw new StaleListError();
          for (const path of [...children, [novelId]]) tx.delete(path);
        } else if (meta.deleting !== true) {
          tx.update([novelId], { deleting: true }, []);
        }
      });
    } catch (e) {
      if (!(e instanceof StaleListError) || attempt >= ATTEMPTS) throw e;
      continue;
    }
    if (atOnce) return;
    break;
  }
  // deleting 표시 뒤에는 새 하위 문서가 생기지 않는다. 다시 읽어 전부 지운다.
  const rest = await childPaths(db, novelId);
  for (let i = 0; i < rest.length; i += DELETE_CHUNK) {
    await db.transaction(async (tx) => {
      for (const path of rest.slice(i, i + DELETE_CHUNK)) tx.delete(path);
    });
  }
  await db.transaction(async (tx) => tx.delete([novelId]));
}

// ── 서버에서 읽어 조립 ────────────────────────────────────────────

const INCOMPLETE = '소설 데이터를 전부 읽지 못했어요';

// 목록을 읽는 동안 구조가 바뀌면 다시 읽는다. 끝내 맞지 않으면 던진다 — 일부만 읽은
// 결과를 "비어 있음"으로 돌려주지 않는다(cleanup이 참조 없음으로 오해한다).
async function consistentRead<T>(
  db: V2Db,
  novelId: string,
  read: (meta: Rec) => Promise<T>
): Promise<T | null> {
  let failure: unknown;
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const meta = await db.get([novelId]);
    if (!meta || meta.deleting === true) return null;
    // 그 사이 v1로 돌아갔으면 문서의 배열이 정본이다.
    if (versionOf(meta) !== 2) throw new NovelVersionChangedError(1);
    try {
      const result = await read(meta);
      const after = await db.get([novelId]);
      if (after && versionOf(after) === 2 && revOf(after) === revOf(meta))
        return result;
    } catch (e) {
      failure = e;
    }
  }
  throw new Error(`${INCOMPLETE} (${novelId})`, { cause: failure });
}

async function readPartDocs(db: V2Db, novelId: string, partId: string) {
  return (await db.list([novelId, 'parts', partId, 'questions'])).map((q) => ({
    id: q.id,
    partId,
    data: q.data as unknown as QuestionDocV2,
  }));
}

export function readNovelV2(db: V2Db, novelId: string): Promise<Novel | null> {
  return consistentRead(db, novelId, async (meta) => {
    const [characters, parts] = await Promise.all([
      db.list([novelId, 'characters']),
      db.list([novelId, 'parts']),
    ]);
    const questions = await Promise.all(
      parts.map((p) => readPartDocs(db, novelId, p.id))
    );
    return assembleNovel(novelId, meta, {
      characters: asDocs<CharacterDocV2>(characters),
      parts: asDocs<PartDocV2>(parts),
      questions: questions.flat(),
    });
  });
}

export function readPartV2(
  db: V2Db,
  novelId: string,
  partId: string
): Promise<NovelPart | null> {
  return consistentRead(db, novelId, async () => {
    const data = await db.get([novelId, 'parts', partId]);
    if (!data) return null;
    const loaded = {
      characters: [],
      parts: [{ id: partId, data: data as unknown as PartDocV2 }],
      questions: await readPartDocs(db, novelId, partId),
    } satisfies Omit<NovelV2Docs, 'meta'>;
    return assembleSubset(novelId, loaded).parts[0];
  });
}
