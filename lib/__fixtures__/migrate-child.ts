// 진짜 프로세스에 신호를 보내 보는 테스트용 (SA-06 S2). CLI를 가짜 저장소로 돌린다.
// 사용: node migrate-child.ts <상태 파일> <CLI 인자...>
import { readFileSync, writeFileSync } from 'node:fs';
import { decodeValue, encodeValue } from '../dump-format.ts';
import { runCli } from '../migrate-cli.ts';
import { FakeStore } from './fake-migrate-store.ts';

const [file, ...argv] = process.argv.slice(2);
const store = new FakeStore();
const saved = JSON.parse(readFileSync(file, 'utf8')) as [string, unknown][];
for (const [path, data] of saved) {
  store.docs.set(path, decodeValue(data, String, path) as never);
}
store.changed = () =>
  writeFileSync(
    file,
    JSON.stringify([...store.docs].map(([p, d]) => [p, encodeValue(d, p)]))
  );

runCli('migrate', argv, async () => ({ store, close: async () => {} }));
