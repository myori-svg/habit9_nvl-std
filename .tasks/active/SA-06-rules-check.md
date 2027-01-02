# Firebase 보안 규칙 적용 안내 (SA-06 S1.5 · S2 · S3, 게시는 한 번)

이 한 번의 게시로 S1.5·S2·S3에 필요한 규칙이 모두 들어가요. 소설을 옮기기 전에도, 옮긴 뒤에도 그대로 써요.

## 코드와 맞춰 본 결과

규칙 엔진으로 실행해 본 것은 아니고, 코드와 읽어서 대조했어요.

| 대상 | 앱·스크립트가 하는 일 | 규칙 |
|-|-|-|
| novels 새로 만들기 | 새 소설 (도장 + schemaVersion 1 또는 2) | 허용 |
| novels 고치기 | 제목·요약·화풍, 버전 1의 캐릭터·챕터·질문·자동 생성, 버전 2의 partCount·structureRev·deleting | 허용 (도장 있음) |
| 캐릭터·챕터·질문 문서 | 버전 2의 만들기·고치기 | 도장이 있어야 허용 |
| 캐릭터·챕터·질문 문서 | 삭제 | 허용 |
| 동결·동결 해제 | 이행·롤백 스크립트 | 허용 (정해진 필드만) |
| 버전 1 → 2 | 동결된 소설의 이행 마지막 쓰기 | 허용 |
| 버전 2 → 1 | 동결된 소설의 롤백 쓰기(배열 복원 + `migrating: false`) | 허용 |
| 동결 중인 소설 문서의 다른 수정 | 앱의 저장 | **거부** |
| 버전 2의 옛 characters·parts 수정 | 옛 화면 | **거부** (통째 제거만 허용) |
| dump에서 되살리기 | 버전 1 소설만 | 허용 |
| promptTemplates, grammarJobs | 지금 그대로 | 허용 |

동결 중 캐릭터·챕터·질문 문서 쓰기는 규칙이 아니라 앱 코드가 막아요(이유는 `firestore.rules` 머리말).

## 순서

**먼저 끝나 있어야 하는 것**
- dev에 배포된 앱이 S2·S3 코드(버전 2를 읽고 쓰고, 동결을 지키는 버전)일 것
- schemaVersion 채우기와 전후 덤프 비교가 통과했을 것
- 아직 소설을 하나도 옮기지 않았어도 돼요. **게시 → 파일럿 이전** 순서예요

### 1. 지금 규칙 백업
1. [Firebase 콘솔](https://console.firebase.google.com) → 프로젝트 `nvl-std` → Firestore Database → **규칙** 탭
2. 편집창의 글 전체를 복사해서 `~/Backups/firestore-rules-old.txt`에 저장

### 2. 지금 규칙 살펴보기
아래처럼 날짜가 들어 있으면 만료일 있는 테스트 규칙이에요. 새 규칙을 붙이면 만료일은 없어져요.

```
match /{document=**} {
  allow read, write: if request.time < timestamp.date(2026, 3, 1);
}
```

`match /databases/...`와 `match /{document=**}`는 있어도 괜찮아요. 그 밖에 novels·promptTemplates·grammarJobs가 아닌 이름이 하나라도 있으면 게시하지 말고 알려 주세요.

### 3. 새 규칙 붙이고 게시 전에 시험하기
1. 저장소의 `firestore.rules` 전체를 복사해 편집창 내용을 모두 바꿔 붙여요. **아직 게시하지 마세요.** 편집창에 문법 오류가 **하나라도 뜨면 게시하지 말고 알려 주세요.**
2. **규칙 플레이그라운드**에서 시험해요(게시 전 규칙으로 시험하고, 데이터는 바뀌지 않아요). `<소설ID>`는 데이터 탭에서 아무 소설 ID를 골라 넣어요.

| # | 종류 | 위치 | 넣을 필드 | 기대 결과 |
|-|-|-|-|-|
| 1 | get | `novels/<소설ID>` | 없음 | 허용 |
| 2 | create | `novels/test-rules` | `schemaVersion`(number) 1 | **거부** (도장 없음) |
| 3 | create | `novels/test-rules` | `schemaVersion` 1, `updatedAt`(timestamp) 어제 날짜 | **거부** (옛 시각) |
| 4 | update | `novels/<소설ID>` | `title`(string) x | **거부** (도장 없음) |
| 5 | delete | `novels/<소설ID>` | 없음 | 허용 |
| 6 | create | `promptTemplates/test-rules` | `template`(string) x | 허용 |
| 7 | create | `grammarJobs/test-rules` | `id`(string) x | 허용 |
| 8 | create | `other/test-rules` | 없음 | **거부** |
| 9 | create | `novels/<소설ID>/parts/test-rules` | `label`(string) x | **거부** (도장 없음) |
| 10 | create | `novels/<소설ID>/characters/test-rules` | `name`(string) x | **거부** (도장 없음) |
| 11 | create | `novels/<소설ID>/parts/test-rules/questions/test-rules` | `text`(string) x | **거부** (도장 없음) |
| 12 | delete | `novels/<소설ID>/parts/test-rules` | 없음 | 허용 |

결과가 **하나라도 다르면 게시하지 말고 알려 주세요.**

**플레이그라운드로 볼 수 없는 것**
- 정상 저장이 허용되는지. `updatedAt`이 "서버가 저장하는 바로 그 순간"이어야 하는데 손으로는 맞출 수 없어요. 게시 뒤 앱에서 확인해요.
- schemaVersion 관련 규칙, 버전 2 소설 보호, 동결, 이행·롤백 쓰기. 손으로는 도장 시각을 맞출 수 없어요. 파일럿 소설의 이전과 되돌리기 연습이 실제 확인이에요. 거기서 `permission-denied`가 나오면 스크립트가 동결을 풀고 멈춰요(데이터는 그대로). 동결까지 못 풀면 규칙을 되돌린 뒤 `--abort`를 실행해요.

### 4. 게시 직전
1. 자동 생성이 돌고 있는 챕터가 없는지 먼저 확인해요(있으면 끝날 때까지 기다려요).
2. 그다음 앱 탭을 **모두 닫아요**(선생님 컴퓨터 포함). 옛 화면은 저장이 거부돼도 "Saved!"가 뜰 수 있어요.
3. 옛 주소(옛 배포)는 더 쓰지 않아요. 규칙 적용 뒤에는 저장이 안 돼요.
4. 터미널에서 `habit9_nvl-std` 폴더로 이동한 다음 아래를 한 번 더 실행해요(읽기만 해요). "필드 없음"이 0이 아니면 **게시하지 말고 알려 주세요.**

```
npx --yes yarn@1 -s db:backfill-schema-version
```

### 5. 게시하고 확인하기
1. **게시** 클릭. 적용까지 몇 분 걸릴 수 있어요(길면 10분).
2. 게시된 편집창 글을 `~/Backups/firestore-rules-new.txt`에 저장하고, 같은 폴더에서 아래를 실행해요. 아무것도 안 나오면 돼요. "No newline at end of file"만 나오는 차이는 괜찮아요.

```
diff ~/Backups/firestore-rules-new.txt firestore.rules
```

3. 플레이그라운드에서 2, 3, 4, 8번이 여전히 **거부**인지 다시 해 봐요.
4. 앱을 새로 열어요(열려 있던 탭이 있으면 새로고침). 이게 "정상 저장 허용"의 진짜 시험이에요.
   - 시험용 소설 만들기 → 요약이나 화풍 고치기 → 새로고침 후 남아 있는지
   - 캐릭터·챕터 추가, 질문 저장, 자동 생성 한 번
   - Grammar 작업 하나, 프롬프트 템플릿 저장 후 초기화
   - 시험용 소설 삭제

### 6. 되돌리기
저장이 안 되면 규칙 탭에서 1번의 백업을 붙여 넣고 게시해요(콘솔의 이전 버전 기록에서 골라도 돼요). 그다음 새로고침해요.

- 백업이 만료일 규칙이고 **그 날짜가 이미 지났으면** 되돌려도 모든 저장이 막혀요. 게시 전에 알려 주세요.
- 앱을 이전 배포로 되돌려야 할 때는 옮긴 소설을 `scripts/rollback-novel.mjs`로 먼저 1로 되돌리고, **규칙을 되돌린 다음** 배포를 되돌려요.
