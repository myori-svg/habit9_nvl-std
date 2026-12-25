// 도장 없는 `novels` 쓰기가 새로 생기면 실패하는 검사 (SA-06 규칙 0).
//
// 문자열 검색이 아니라 TypeScript AST로 Firestore 쓰기 호출을 찾는다.
// - 쓰기 호출: setDoc·updateDoc·addDoc, 트랜잭션·배치의 .set()·.update()(이어 부른
//   것, 별칭, 선언 뒤에 대입한 배치 포함)
// - 대상 컬렉션이 EXEMPT_COLLECTIONS로 확인되지 않으면(= novels이거나 알 수 없으면)
//   payload 인자가 stampNovelWrite(...) 호출 그 자체여야 한다.
// 검사를 피해 가는 모양(네임스페이스·동적 import, 쓰기 함수를 값으로 넘기기,
// 트랜잭션·배치를 인자·반환값으로 넘기기, firebase compat, firebase-admin, REST
// 호출)도 실패로 본다. 새 컬렉션을 추가해 실패하면, 도장을 찍거나(하위 컬렉션 포함)
// 규칙과 함께 EXEMPT_COLLECTIONS에 올린다.
//
// 남은 한계 (타입 검사 없이 파일 하나씩, 이름으로만 본다):
// - 별칭으로 가져온 writeBatch·runTransaction(다른 변수에 담아 부르는 것).
// - 콜백 인자를 구조 분해한 것, `Transaction | null` 같은 타입 표기, 타입만 적고
//   선언한 변수, 삼항식이나 배열에 담은 배치.
// - 컬렉션 상수 이름을 가리는 매개변수.
// - 다른 파일·클래스 속성·팩토리 함수에서 받은 트랜잭션·배치(타입 표기가 없는 것).
// - 문자열을 이어 붙여 만든 REST 주소나 모듈 이름.
// - SCAN_DIRS 밖의 파일(저장소 루트의 설정 파일 등).
// - *.test.*, e2e/, scripts/gen-bg.mjs는 검사하지 않는다.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, it } from 'node:test';
import ts from 'typescript';

const ROOT = process.cwd(); // `yarn test`는 저장소 루트에서 돈다
const SCAN_DIRS = ['app', 'components', 'lib', 'scripts', 'types'];
const EXEMPT_COLLECTIONS = ['promptTemplates', 'grammarJobs'];
const DOC_WRITES = ['setDoc', 'updateDoc', 'addDoc'];
const STAMP = 'stampNovelWrite';
// novels 아래 문서를 통째로 쓰는 것(setDoc·addDoc·.set)은 도장이 있어도 여기서만 한다:
// 새 소설 생성, v2 하위 문서 생성(novel-store-v2), 덤프에서 되살리는 복구 스크립트
// (SA-06 S1.5), 이행·롤백 스크립트(S2).
const WHOLE_DOC_FILES = [
  'lib/novel-repo.ts',
  'lib/novel-store-v2.ts',
  'scripts/fs-restore.mjs',
  'scripts/migrate-novel.mjs',
  'scripts/rollback-novel.mjs',
];
const SDK = /^(@?firebase\/firestore)(\/.*)?$/;
const COMPAT = /^@?firebase\/.*compat/;
const SKIPPED_FILES = ['scripts/gen-bg.mjs'];

function isScanned(file: string): boolean {
  return (
    /\.[cm]?[jt]sx?$/.test(file) &&
    !/\.test\./.test(file) &&
    !SKIPPED_FILES.includes(file)
  );
}

interface Scan {
  violations: string[];
  stamped: number; // 도장을 확인한 쓰기 호출 수
}

function scanSource(file: string, text: string): Scan {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const violations: string[] = [];
  let stamped = 0;
  const fail = (node: ts.Node, msg: string) => {
    const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
    violations.push(`${file}:${line + 1} ${msg}`);
  };

  // 로컬 이름 → SDK에서 가져온 원래 이름
  const sdk = new Map<string, string>();
  let stampName: string | undefined;
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) && !ts.isExportDeclaration(st)) continue;
    const spec = st.moduleSpecifier;
    if (!spec || !ts.isStringLiteral(spec)) continue;
    if (COMPAT.test(spec.text)) fail(st, 'firebase compat는 검사할 수 없어요');
    if (/^firebase-admin/.test(spec.text))
      fail(st, 'firebase-admin 쓰기는 검사할 수 없어요');
    const named = ts.isImportDeclaration(st)
      ? st.importClause?.namedBindings
      : st.exportClause;
    if (SDK.test(spec.text)) {
      if (ts.isExportDeclaration(st)) fail(st, 'SDK를 다시 내보내지 않아요');
      else if (!named || !ts.isNamedImports(named))
        fail(st, 'SDK는 이름으로만 import해요');
      else
        for (const e of named.elements)
          sdk.set(e.name.text, (e.propertyName ?? e.name).text);
    }
    if (/novel-stamp(\.ts)?$/.test(spec.text) && named) {
      if (ts.isNamedImports(named))
        for (const e of named.elements)
          if ((e.propertyName ?? e.name).text === STAMP)
            stampName = e.name.text;
    }
  }

  const sdkName = (node: ts.Node) =>
    ts.isIdentifier(node) ? sdk.get(node.text) : undefined;

  // 트랜잭션·배치를 가리키는 이름
  const receivers = new Set<string>();
  // writeBatch(db).set(…).update(…)처럼 이어 부른 것은 시작 값까지 거슬러 본다.
  const isReceiver = (node: ts.Expression): boolean => {
    if (
      ts.isParenthesizedExpression(node) ||
      ts.isNonNullExpression(node) ||
      ts.isAsExpression(node)
    )
      return isReceiver(node.expression);
    if (receivers.has(node.getText(sf))) return true;
    if (!ts.isCallExpression(node)) return false;
    const callee = node.expression;
    if (sdkName(callee) === 'writeBatch') return true;
    return (
      ts.isPropertyAccessExpression(callee) &&
      ['set', 'update', 'delete'].includes(callee.name.text) &&
      isReceiver(callee.expression)
    );
  };
  const collect = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      sdkName(node.expression) === 'runTransaction'
    ) {
      const fn = node.arguments[1];
      if (fn && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) {
        const p = fn.parameters[0];
        if (p) receivers.add(p.name.getText(sf));
      } else fail(node, 'runTransaction 콜백은 그 자리에 적어요');
    }
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      isReceiver(node.initializer)
    )
      receivers.add(node.name.text);
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      isReceiver(node.right)
    )
      receivers.add(node.left.getText(sf));
    if (ts.isParameter(node) && node.type) {
      const type = node.type.getText(sf);
      if (['Transaction', 'WriteBatch'].includes(sdk.get(type) ?? ''))
        receivers.add(node.name.getText(sf));
    }
    ts.forEachChild(node, collect);
  };
  collect(sf);

  // 트랜잭션·배치 이름은 메서드 호출·선언·대입·별칭에만 쓴다. 그 밖의 자리(인자,
  // 반환값, 객체에 담기, 구조 분해)로 나가면 그 뒤의 쓰기를 따라갈 수 없다.
  const escapes = (node: ts.Identifier): boolean => {
    if (!receivers.has(node.text)) return false;
    const p = node.parent;
    if (ts.isPropertyAccessExpression(p))
      // tx.update를 부르지 않고 값으로 꺼내는 것도 막는다. obj.tx는 다른 이름이다.
      return (
        p.expression === node &&
        ['set', 'update'].includes(p.name.text) &&
        !(ts.isCallExpression(p.parent) && p.parent.expression === p)
      );
    if (ts.isVariableDeclaration(p))
      return p.name !== node && !ts.isIdentifier(p.name);
    if (ts.isParameter(p) || ts.isPropertyAssignment(p))
      return !(p.name === node);
    if (
      ts.isBinaryExpression(p) &&
      p.operatorToken.kind === ts.SyntaxKind.EqualsToken
    )
      return false;
    return true;
  };

  // 바깥 블록으로 올라가며 `const name = ...` 선언을 찾는다.
  const lookup = (from: ts.Node, name: string): ts.Expression | undefined => {
    for (let n: ts.Node | undefined = from; n; n = n.parent) {
      if (!ts.isBlock(n) && !ts.isSourceFile(n)) continue;
      for (const st of n.statements) {
        if (!ts.isVariableStatement(st)) continue;
        for (const d of st.declarationList.declarations)
          if (d.name.getText(sf) === name) return d.initializer;
      }
    }
    return undefined;
  };

  // 쓰기 대상의 최상위 컬렉션 이름. 알 수 없으면 undefined(= 도장 필요).
  const collectionOf = (
    target: ts.Expression,
    depth = 0
  ): string | undefined => {
    if (depth > 3) return undefined;
    if (ts.isIdentifier(target)) {
      const init = lookup(target, target.text);
      return init ? collectionOf(init, depth + 1) : undefined;
    }
    if (!ts.isCallExpression(target)) return undefined;
    if (!['doc', 'collection'].includes(sdkName(target.expression) ?? ''))
      return undefined;
    const arg = target.arguments[1];
    if (!arg) return undefined;
    if (ts.isStringLiteralLike(arg)) return arg.text;
    if (!ts.isIdentifier(arg)) return undefined;
    const value = lookup(arg, arg.text);
    return value && ts.isStringLiteralLike(value) ? value.text : undefined;
  };

  const checkWrite = (node: ts.CallExpression) => {
    const [target, payload] = node.arguments;
    const name = target ? collectionOf(target) : undefined;
    if (name && EXEMPT_COLLECTIONS.includes(name)) return;
    if (
      payload &&
      stampName &&
      ts.isCallExpression(payload) &&
      ts.isIdentifier(payload.expression) &&
      payload.expression.text === stampName
    ) {
      const callee = node.expression;
      const wholeDoc = ts.isPropertyAccessExpression(callee)
        ? callee.name.text === 'set'
        : ['setDoc', 'addDoc'].includes(sdkName(callee) ?? '');
      if (wholeDoc && !WHOLE_DOC_FILES.includes(file))
        fail(node, '소설 문서를 통째로 쓰는 것은 허용한 파일에서만 해요');
      stamped++;
      return;
    }
    fail(node, `도장(${STAMP}) 없는 쓰기: ${name ?? '대상 컬렉션 미확인'}`);
  };

  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node)) return;
    if (
      (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) &&
      node.text.includes('firestore.googleapis.com')
    )
      fail(node, 'REST 쓰기는 검사할 수 없어요');
    if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        node.expression.getText(sf) === 'require')
    ) {
      const arg = node.arguments[0];
      if (
        arg &&
        ts.isStringLiteralLike(arg) &&
        (SDK.test(arg.text) || COMPAT.test(arg.text))
      )
        fail(node, 'SDK를 동적으로 불러오지 않아요');
    }
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (DOC_WRITES.includes(sdkName(callee) ?? '')) checkWrite(node);
      else if (
        ts.isPropertyAccessExpression(callee) &&
        ['set', 'update'].includes(callee.name.text) &&
        isReceiver(callee.expression)
      )
        checkWrite(node);
    }
    if (ts.isIdentifier(node) && escapes(node))
      fail(node, '트랜잭션·배치를 다른 곳으로 넘기지 않아요');
    if (
      DOC_WRITES.includes(sdkName(node) ?? '') &&
      !(ts.isCallExpression(node.parent) && node.parent.expression === node)
    )
      fail(node, '쓰기 함수를 값으로 넘기지 않아요');
    ts.forEachChild(node, visit);
  };
  visit(sf);

  return { violations, stamped };
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return sourceFiles(path);
    return isScanned(relative(ROOT, path)) ? [path] : [];
  });
}

describe('novels 쓰기 도장 가드', () => {
  it('every Firestore write to novels in the repo is stamped', () => {
    const results = SCAN_DIRS.flatMap((d) => sourceFiles(join(ROOT, d))).map(
      (path) => {
        const file = relative(ROOT, path);
        return { file, ...scanSource(file, readFileSync(path, 'utf8')) };
      }
    );
    assert.deepEqual(
      results.flatMap((r) => r.violations),
      []
    );
    // 검사가 헛돌지 않는지: 알려진 쓰기 파일에서 도장 호출을 실제로 찾았다.
    for (const file of [
      'lib/novel-repo.ts',
      'lib/firestore.ts',
      'scripts/backfill-schema-version.mjs',
      'scripts/fs-restore.mjs',
      'lib/novel-store-v2.ts',
      'scripts/migrate-novel.mjs',
      'scripts/rollback-novel.mjs',
    ])
      assert.ok(
        (results.find((r) => r.file === file)?.stamped ?? 0) > 0,
        `no stamped write found in ${file}`
      );
  });

  const HEAD = `
    import { addDoc, collection, doc, runTransaction, setDoc, updateDoc, writeBatch } from 'firebase/firestore';
    import { stampNovelWrite } from './novel-stamp';
    const NOVELS = 'novels';
    const JOBS = 'grammarJobs';
  `;
  const violations = (body: string, file = 'lib/novel-repo.ts') =>
    scanSource(file, HEAD + body).violations.length;

  it('accepts stamped writes and exempt collections', () => {
    assert.equal(
      violations(`
        setDoc(doc(db, NOVELS, id), stampNovelWrite(value));
        updateDoc(doc(db, 'novels', id), stampNovelWrite({ title }));
        setDoc(doc(db, JOBS, id), job);
        runTransaction(db, async (tx) => {
          const ref = doc(db, NOVELS, id);
          tx.update(ref, stampNovelWrite({ parts }));
        });
      `),
      0
    );
  });

  it('rejects stamped whole-document writes outside the listed files', () => {
    for (const body of [
      `setDoc(doc(db, NOVELS, id), stampNovelWrite(v));`,
      `runTransaction(db, async (t) => { t.set(doc(db, NOVELS, id), stampNovelWrite(v)); });`,
    ]) {
      assert.equal(violations(body, 'scripts/other.mjs'), 1);
      assert.equal(violations(body, 'scripts/fs-restore.mjs'), 0);
    }
  });

  for (const [label, body] of Object.entries({
    'bare setDoc': `setDoc(doc(db, NOVELS, id), value);`,
    'bare updateDoc on an unknown ref': `updateDoc(ref, { title });`,
    'bare addDoc': `addDoc(collection(db, NOVELS), value);`,
    'transaction update': `runTransaction(db, async (t) => { t.update(doc(db, NOVELS, id), { parts }); });`,
    'batch set': `const b = writeBatch(db); b.set(doc(db, NOVELS, id), value);`,
    'chained batch': `writeBatch(db).update(doc(db, NOVELS, id), { parts });`,
    'cleaned after stamping': `setDoc(doc(db, NOVELS, id), stripUndefined(stampNovelWrite(value)));`,
    'hand-written timestamp': `updateDoc(doc(db, NOVELS, id), { updatedAt: now });`,
    'REST URL in a template literal': `fetch(\`https://firestore.googleapis.com/v1/projects/\${p}/databases\`);`,
    'REST URL after a template substitution': `fetch(\`\${s}://firestore.googleapis.com/v1\`);`,
    'second call in a batch chain': `const b = writeBatch(db); b.set(doc(db, NOVELS, id), stampNovelWrite(v)).update(doc(db, NOVELS, id), { parts });`,
    'second call in an inline batch chain': `writeBatch(db).set(doc(db, JOBS, id), job).update(doc(db, NOVELS, id), { parts });`,
    'batch assigned after declaration': `let b; b = writeBatch(db); b.set(doc(db, NOVELS, id), value);`,
    'transaction alias': `runTransaction(db, async (t) => { const u = t; u.update(doc(db, NOVELS, id), { parts }); });`,
    'transaction passed to a helper': `runTransaction(db, async (t) => { helper(t); });`,
    'batch put in an object': `const b = writeBatch(db); save({ b });`,
    'transaction destructured': `runTransaction(db, async (t) => { const { update } = t; });`,
    'batch method taken as a value': `const b = writeBatch(db); const w = b.set;`,
    subcollection: `setDoc(doc(db, NOVELS, id, 'parts', pid), value);`,
    'write function passed as a value': `const w = updateDoc;`,
    'nested subcollection update': `updateDoc(doc(db, NOVELS, id, 'parts', pid, 'questions', qid), { text });`,
    'subcollection addDoc': `addDoc(collection(db, NOVELS, id, 'characters'), value);`,
    'subcollection ref from a constant': `const ref = doc(db, NOVELS, id, 'parts', pid); runTransaction(db, async (t) => { t.update(ref, { label }); });`,
  })) {
    it(`rejects: ${label}`, () => {
      assert.equal(violations(body), 1);
    });
  }

  it('rejects imports it cannot follow', () => {
    for (const code of [
      `import * as fs from 'firebase/firestore';`,
      `const fs = await import('firebase/firestore');`,
      `export { setDoc } from 'firebase/firestore';`,
      `import { getFirestore } from 'firebase-admin/firestore';`,
      `import firebase from 'firebase/compat/app';`,
      `import 'firebase/compat/firestore';`,
      `const fb = require('firebase/compat/app');`,
    ])
      assert.ok(scanSource('x.ts', code).violations.length >= 1, code);
  });

  it('scans module-suffixed sources and skips the excluded script', () => {
    for (const file of ['scripts/a.mjs', 'lib/a.mts', 'lib/a.cts'])
      assert.equal(isScanned(file), true, file);
    for (const file of ['scripts/gen-bg.mjs', 'lib/a.test.ts', 'lib/a.json'])
      assert.equal(isScanned(file), false, file);
    assert.equal(
      scanSource(
        'scripts/a.mjs',
        "import { setDoc } from 'firebase/firestore'; setDoc(ref, value);"
      ).violations.length,
      1
    );
  });
});
