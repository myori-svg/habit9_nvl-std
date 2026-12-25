// 덤프 폴더 쓰기·읽기 (SA-06 S1.5). 덤프에는 저작권 있는 챕터 원문이 들어 있으므로
// 저장소 안에는 만들지 않고, 폴더 0700 · 파일 0600으로 만든다.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import {
  DUMP_COLLECTIONS,
  type DumpCollection,
  type DumpData,
  type DumpSummary,
} from './dump-format.ts';

export function expandHome(path: string): string {
  return path === '~' || path.startsWith('~/')
    ? join(homedir(), path.slice(1))
    : path;
}

// path(아직 없어도 됨)가 root 자신이거나 그 안인지. 심볼릭 링크와 macOS의 대소문자
// 무시를 피하려고 문자열이 아니라 inode로 비교한다.
export function isInside(root: string, path: string): boolean {
  const target = statSync(root);
  let current = resolve(path);
  while (!existsSync(current)) current = dirname(current);
  current = realpathSync(current);
  while (true) {
    const s = statSync(current);
    if (s.ino === target.ino && s.dev === target.dev) return true;
    const parent = dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

// 두 경로가 같은 폴더인지(심볼릭 링크·대소문자 차이 포함). 없는 경로면 예외.
export function isSameFolder(a: string, b: string): boolean {
  const x = statSync(resolve(expandHome(a)));
  const y = statSync(resolve(expandHome(b)));
  return x.ino === y.ino && x.dev === y.dev;
}

export function assertBaseOutsideRepo(base: string, repoRoot: string): string {
  const full = resolve(expandHome(base));
  if (isInside(repoRoot, full)) {
    throw new Error(`저장소 안에는 덤프를 만들 수 없어요: ${full}`);
  }
  return full;
}

export function dumpFolderName(now: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  const day = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}`;
  const time = `${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
  return `nvl-std-firestore-${day}-${time}`;
}

function writeJson(dir: string, name: string, value: unknown): void {
  const file = join(dir, name);
  const text = `${JSON.stringify(value, null, 2)}\n`;
  writeFileSync(file, text, { flag: 'wx', mode: 0o600 });
  chmodSync(file, 0o600);
  if (readFileSync(file, 'utf8') !== text) {
    throw new Error(`쓴 내용을 다시 읽으니 달라요: ${file}`);
  }
}

// 같은 초에 뜬 덤프가 있으면 뒤에 번호를 붙인다.
export function freeDumpName(base: string, name: string): string {
  const taken = (n: string) =>
    existsSync(join(base, n)) || existsSync(join(base, `${n}.partial`));
  let free = name;
  for (let i = 2; taken(free); i++) free = `${name}-${i}`;
  return free;
}

// `<이름>.partial`에 다 쓴 뒤 이름을 바꾼다. 중간에 끊기면 `.partial`만 남는다.
// 같은 이름이 있으면 덮어쓰지 않고 실패한다.
export function writeDump(
  base: string,
  name: string,
  data: DumpData,
  summary: DumpSummary
): string {
  mkdirSync(base, { recursive: true, mode: 0o700 });
  const final = join(base, name);
  const partial = `${final}.partial`;
  if (existsSync(final)) throw new Error(`이미 있는 폴더예요: ${final}`);
  mkdirSync(partial, { mode: 0o700 });
  chmodSync(partial, 0o700);
  for (const c of DUMP_COLLECTIONS) writeJson(partial, `${c}.json`, data[c]);
  if (data.subdocs) writeJson(partial, 'subdocs.json', data.subdocs);
  writeJson(partial, '_summary.json', summary);
  renameSync(partial, final);
  return final;
}

// JSON 파싱 오류 메시지에는 파일 내용 일부가 실리므로 그대로 내보내지 않는다.
function readJson(file: string): unknown {
  const text = readFileSync(file, 'utf8');
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`JSON을 읽지 못했어요: ${file}`);
  }
}

export function loadDump(path: string): {
  data: DumpData;
  summary: DumpSummary;
} {
  const dir = resolve(expandHome(path));
  if (basename(dir).endsWith('.partial')) {
    throw new Error(`덜 만들어진 덤프예요: ${dir}`);
  }
  const summary = readJson(join(dir, '_summary.json')) as DumpSummary;
  const data = {} as DumpData;
  const names: (DumpCollection | 'subdocs')[] = [...DUMP_COLLECTIONS];
  // 옛 덤프(형식 2 이하)에는 subdocs.json이 없다.
  if ((summary.format ?? 0) >= 3 || existsSync(join(dir, 'subdocs.json'))) {
    names.push('subdocs');
  }
  for (const c of names) {
    const docs = readJson(join(dir, `${c}.json`));
    if (
      !Array.isArray(docs) ||
      docs.some((d) => typeof d?.__id !== 'string' || d.__id === '')
    ) {
      throw new Error(`덤프 형식이 아니에요: ${join(dir, `${c}.json`)}`);
    }
    // 새 덤프는 컬렉션별 개수를 숫자로, 2026-12 옛 백업은 { count }로 적었다.
    const entry = (summary.summary as Record<string, unknown> | undefined)?.[c];
    const expected =
      typeof entry === 'number'
        ? entry
        : (entry as { count?: unknown } | undefined)?.count;
    if (typeof expected === 'number' && expected !== docs.length) {
      throw new Error(
        `${c}: 문서 수(${docs.length})가 _summary.json(${expected})과 달라요`
      );
    }
    data[c] = docs;
  }
  return { data, summary };
}
