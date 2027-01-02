// MigrateStore의 메모리 가짜 (SA-06 S2 테스트). 네트워크를 쓰지 않는다.
import { Timestamp } from 'firebase/firestore';
import type { MigrateStore } from '../migrate-run.ts';

type Rec = Record<string, unknown>;
export type Point = 'update' | 'writeSubdocs' | 'list' | 'get';

const REMOVE = Symbol('remove');
const NOW = Symbol('now');

export function clone<T>(v: T): T {
  if (v instanceof Timestamp) return v;
  if (Array.isArray(v)) return v.map(clone) as T;
  if (v && typeof v === 'object') {
    return Object.fromEntries(
      Object.entries(v).map(([k, x]) => [k, clone(x)])
    ) as T;
  }
  return v;
}

export class FakeStore implements MigrateStore {
  projectId = 'fake';
  docs = new Map<string, Rec>();
  // 쓰기 앞뒤에 끼워 넣을 일(고장, 다른 클라이언트의 쓰기).
  hook: (point: Point, when: 'before' | 'after', path: string) => void =
    () => {};
  changed: () => void = () => {};

  private stamp(patch: Rec, into: Rec): Rec {
    const out = { ...into };
    for (const [k, v] of Object.entries({ ...patch, updatedAt: NOW })) {
      if (v === REMOVE) delete out[k];
      else out[k] = v === NOW ? Timestamp.now() : clone(v);
    }
    return out;
  }

  private children(path: string) {
    const depth = path.split('/').length + 1;
    return [...this.docs]
      .filter(
        ([p]) => p.startsWith(`${path}/`) && p.split('/').length === depth
      )
      .map(([p, data]) => ({ id: p.split('/').at(-1)!, data: clone(data) }));
  }

  now = () => NOW;
  remove = () => REMOVE;
  listNovels = async () => this.children('novels');
  list = async (path: string) => {
    this.hook('list', 'before', path);
    return this.children(path);
  };
  get = async (path: string) => {
    this.hook('get', 'before', path);
    const doc = this.docs.get(path);
    return doc ? clone(doc) : null;
  };

  update: MigrateStore['update'] = async (path, decide) => {
    this.hook('update', 'before', path);
    const cur = this.docs.get(path);
    const patch = decide(cur ? clone(cur) : null);
    if (!patch) return;
    this.docs.set(path, this.stamp(patch, cur!));
    this.changed();
    this.hook('update', 'after', path);
  };

  writeSubdocs: MigrateStore['writeSubdocs'] = async (novel, check, ops) => {
    this.hook('writeSubdocs', 'before', novel);
    check(clone(this.docs.get(novel) ?? null));
    for (const op of ops) {
      if (op.data) this.docs.set(op.path, this.stamp(op.data, {}));
      else this.docs.delete(op.path);
    }
    this.changed();
    this.hook('writeSubdocs', 'after', novel);
  };
}
