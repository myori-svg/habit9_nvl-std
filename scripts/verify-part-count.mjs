// 덤프에서 버전 2 소설의 partCount가 챕터 문서 수와 같은지 본다 (SA-06 S3-8).
// 네트워크를 쓰지 않는다. 사용: npx --yes yarn@1 -s verify:part-count <덤프>
import { checkPartCounts } from '../lib/dump-compare.ts';
import { loadDump } from '../lib/dump-files.ts';

try {
  const [dir, ...rest] = process.argv.slice(2);
  if (!dir || rest.length) throw new Error('덤프 폴더 하나가 필요해요');
  const { data } = loadDump(dir);
  const { checked, problems } = checkPartCounts(data);
  for (const p of problems) console.log(p);
  console.log(
    `소설 ${data.novels.length}, 버전 2 ${checked}: ${problems.length ? `FAIL (${problems.length})` : 'PASS'}`
  );
  process.exitCode = problems.length ? 1 : 0;
} catch (e) {
  console.error(e.message);
  process.exitCode = 2;
}
