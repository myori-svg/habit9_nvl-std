# AGENTS.md — nvl-std 프로젝트 가이드

## 프로젝트 개요
소설 창작 보조 웹앱. 학원 선생님이 실사용 중인 인터널 프로덕트.
Manual Mode (현재 운영 중) → Auto Mode (보류) 순으로 개발.

## 기술 스택
- **프레임워크**: Next.js (App Router)
- **DB**: Firebase Firestore
- **스토리지**: Firebase Storage
- **AI**: Gemini API (텍스트 + 이미지 생성 모두 Gemini로 통일)
- **상태관리**: Zustand (`lib/store.ts`)
- **스타일**: Tailwind CSS

## 디렉토리 구조
```
nvl-std/
├── .tasks/               # 태스크 트래커 (작업 전 반드시 읽기)
│   ├── README.md         # 전체 현황 인덱스
│   ├── active/           # 진행 중 / 긴급
│   ├── backlog/          # 나중에
│   ├── hold/             # 보류
│   └── done/             # 완료
├── app/
│   └── api/              # API route handlers
│       ├── setup-novel/
│       ├── generate-character-in.../
│       ├── fetch-image/
│       ├── generate-questions/
│       ├── generate-scene/
│       └── generate-scene-prompt/
├── components/           # React 컴포넌트
├── lib/
│   ├── firebase.ts       # Firebase 초기화
│   ├── firestore.ts      # Firestore 헬퍼
│   ├── gemini.ts         # Gemini API 호출
│   ├── prompts.ts        # 프롬프트 통합 관리 (MM-16)
│   └── store.ts          # Zustand 스토어
├── types/
│   └── index.ts
└── docs/
```

## 작업 규칙

### 시작 전
1. `.tasks/README.md` 읽어서 전체 현황 파악
2. 해당 티켓 md 열어서 `의존성` 확인
3. `depends_on`에 적힌 티켓이 `done/` 폴더에 없으면 그 티켓부터 작업
4. 선행 티켓 미완료 시 그것부터 처리

### 작업 중
- 프롬프트는 반드시 `lib/prompts.ts`에서 관리 (하드코딩 금지)
- Zustand 상태는 컴포넌트 내에서 `useStore` 훅으로만 접근 (`useStore.getState()` 직접 호출 금지)
- Gemini API 호출은 `lib/gemini.ts` 통해서

### 완료 후
- 티켓 md의 완료 조건 체크
- 티켓 파일을 `active/` → `done/`으로 이동
- `.tasks/README.md` 상태 업데이트

### Firestore 소설 문서 쓰기 (옛 코드 덮어쓰기 방지)
- `novels` 문서에 쓰는 모든 코드(화면·서버 라우트·스크립트)는 같은 쓰기에 `updatedAt: serverTimestamp()`를 넣는다. 직접 넣지 말고 공용 도장 함수를 거친다.
- 보안 규칙은 `request.resource.data.updatedAt == request.time`이 아닌 쓰기를 거부한다. 옛 배포·오래 열린 탭은 받아 온 예전 시각을 그대로 되쓰므로 여기서 막힌다. 도장을 빼먹은 새 코드도 똑같이 막힌다.
- 화면 상태로 소설 문서 전체를 `setDoc`하지 않는다(새 소설 생성만 예외). 트랜잭션으로 최신 문서를 다시 읽거나, 바뀐 필드만 `updateDoc`한다.
- 예외: `scripts/fs-restore.mjs`는 백업에서 소설 하나를 되돌릴 때 문서 전체를 쓴다(트랜잭션, 도장, 방금 받은 백업과 서버 내용이 같을 때만). 가드 테스트의 `WHOLE_DOC_FILES`에 없는 파일에서는 문서 전체 쓰기를 하지 않는다.
- 하위 컬렉션이나 새 컬렉션을 추가할 때도 같은 방식을 적용하고, `firestore.rules`를 함께 고친다.
- 규칙은 쓰기 코드가 dev·prod 양쪽에 배포된 뒤에만 배포한다. 순서가 바뀌면 운영 저장이 실패한다. 앱을 이전 배포로 되돌릴 때는 반대로 규칙을 먼저 되돌린다.
- 한계: 도장은 도장을 모르는 코드만 막는다. 이미 도장을 찍는 버전끼리(예: 저장 구조가 다시 바뀐 뒤의 오래된 탭)와 삭제는 막지 못하므로, 구조를 바꿀 때는 `schemaVersion` 규칙을 따로 둔다.

### 커밋 메시지
- 저장소 루트의 `.gitmessage` 템플릿 형식을 따른다. 처음 클론했다면 `git config commit.template .gitmessage`로 지정한다.
- 제목: `타입(범위): 무엇을 했는지 한국어로 (티켓ID)` — 예) `feat(storage): 새 구조 변환 함수와 왕복 검증 추가 (SA-06 S0)`
  - 타입은 feat / fix / refactor / chore / docs / style / test, 범위는 선택, 티켓이 있으면 끝에 괄호로 붙인다(단계가 있으면 함께).
- 본문: 한 줄 비우고, 실제로 한 작업을 불렛으로 적는다 — 바꾼 파일·함수, 이유와 동작 변화, 검증 결과, 하지 않은 것·후속 작업.
- `git commit -m`으로 커밋할 때도 같은 형식(제목 + 불렛 본문)을 지킨다.

## 주의사항
- 선생님이 실사용 중 — 배포된 기능 건드릴 때 주의
- Firebase 인증 없는 공유 DB 구조 (현재 단일 접근)
- Gemini restriction 걸릴 수 있음 — 프롬프트 수정 유연하게 대응 가능하도록 설계

## prod 브랜치 ↔ nvl-std-prod repo 연동
- `prod` 브랜치는 별도 Vercel 프로젝트(이 repo의 dev와는 다른, Gemini 없이 OpenAI만 쓰는 운영 배포)의 기준 브랜치다.
- `nvl-std-prod`(https://github.com/myori-svg/nvl-std-prod)는 그 `prod` 브랜치 내용만 담은 단일 브랜치(`main`) 미러 repo다 — 외부 포크를 이 repo로만 유도해서 dev 등 다른 브랜치가 노출되지 않게 하려는 목적.
- **`prod` 브랜치에 새 커밋이 머지될 때마다(PR 머지 직후), 사용자가 다시 요청하지 않아도 바로 아래 명령으로 `nvl-std-prod`의 `main`에도 동일하게 반영한다:**
  ```
  git fetch origin prod && git push https://github.com/myori-svg/nvl-std-prod.git refs/remotes/origin/prod:refs/heads/main
  ```
- dev 브랜치는 이 동기화 대상이 아니다 — dev는 이 repo 자체(habit9_nvl-std)의 Production 배포(nvl-std-personal.vercel.app)로만 가고, nvl-std-prod와는 무관하다.