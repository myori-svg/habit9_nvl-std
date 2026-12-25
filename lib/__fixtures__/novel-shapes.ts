// 엣지케이스 합성 소설. 실제 원문은 쓰지 않고 `"x".repeat(n)` 같은 값만 쓴다.
import type {
  Character,
  DiscussionQuestion,
  Novel,
  NovelPart,
} from '../../types/index';

const BODY = 'x'.repeat(200);

function question(
  id: string,
  extra: Partial<DiscussionQuestion> = {}
): DiscussionQuestion {
  return {
    id,
    text: 'q'.repeat(20),
    compositionPrompt: 'c'.repeat(20),
    ...extra,
  };
}

function part(
  id: string,
  questions: DiscussionQuestion[] = [],
  extra: Partial<NovelPart> = {}
): NovelPart {
  return {
    id,
    label: `label-${id}`,
    content: BODY,
    discussionQuestions: questions,
    ...extra,
  };
}

function novel(id: string, extra: Partial<Novel> = {}): Novel {
  return {
    id,
    title: `title-${id}`,
    summary: 's'.repeat(10),
    stylePrompt: 'p'.repeat(10),
    characters: [],
    parts: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    ...extra,
  };
}

function character(id: string, extra: Partial<Character> = {}): Character {
  return {
    id,
    name: `name-${id}`,
    info: 'i'.repeat(10),
    textPrompt: 't'.repeat(10),
    createdAt: '2026-01-01T00:00:00.000Z',
    ...extra,
  };
}

// schemaVersion: 1이 박힌 v1 소설(새로 만든 소설의 모양) — 합법적인 메타 필드다.
export const schemaVersionOne: Novel = novel('n-sv1', {
  schemaVersion: 1,
  characters: [character('c1')],
  parts: [part('p1', [question('q1')])],
});

// 쓰기 시각 도장(updatedAt)이 찍힌 문서를 읽은 모양. 실제 값은 Timestamp 객체다.
export const stampedNovel: Novel = novel('n-stamped', {
  schemaVersion: 1,
  updatedAt: { seconds: 1, nanoseconds: 0 } as unknown as Novel['updatedAt'],
  characters: [character('c1')],
  parts: [part('p1', [question('q1')])],
});

// 챕터 0개(partCount 0, parts: []) + summary 빈 문자열
export const emptyNovel: Novel = novel('n-empty', { summary: '' });

// 캐릭터 0명
export const noCharacters: Novel = novel('n-no-chars', {
  parts: [part('p1', [question('q1')])],
});

// 질문 0개 챕터
export const noQuestions: Novel = novel('n-no-questions', {
  characters: [character('c1')],
  parts: [part('p1'), part('p2', [question('q1')])],
});

// sourceFileName만 있는 챕터(sourceFileId를 만들면 안 된다) + 둘 다 있는 챕터
export const sourceFileNameOnly: Novel = novel('n-source', {
  parts: [
    part('p1', [], { sourceFileName: 'file.docx' }),
    part('p2', [], { sourceFileId: 'f1', sourceFileName: 'file.docx' }),
  ],
});

// main만 있는 질문 / error만 / error+requestId / url+requestId / 3슬롯
export const sceneSlots: Novel = novel('n-scenes', {
  parts: [
    part('p1', [
      question('q1', {
        sceneImages: { main: { url: '/api/scene-image?path=a' } },
      }),
      question('q2', { sceneImages: { optionA: { error: 'failed' } } }),
      question('q3', {
        sceneImages: { optionB: { error: 'failed', requestId: 'r1' } },
      }),
      question('q4', {
        sceneImages: {
          main: { url: '/api/scene-image?path=b', requestId: 'r2' },
          optionA: { url: '/api/scene-image?path=c' },
          optionB: { url: '/api/scene-image?path=d' },
        },
      }),
      question('q5', { sceneImages: { main: { requestId: 'r3' } } }),
    ]),
  ],
});

// 빈 문자열/false 보존: compositionPrompt "", info "", textPrompt "", imageGenerated false
export const emptyStringsAndFalse: Novel = novel('n-empties', {
  summary: '',
  stylePrompt: '',
  characters: [
    character('c1', { info: '', textPrompt: '', imageGenerated: false }),
    character('c2', {
      imageGenerated: true,
      imageUrl: 'https://example.invalid/c2',
    }),
  ],
  parts: [part('p1', [question('q1', { compositionPrompt: '' })])],
});

// autoRun 없음 / autoRun.error 있음 / done
export const autoRuns: Novel = novel('n-autorun', {
  parts: [
    part('p1'),
    part('p2', [], {
      autoRun: {
        id: 'run1',
        status: 'error',
        stage: 'images',
        startedAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:01:00.000Z',
        error: 'boom',
      },
    }),
    part('p3', [], {
      autoRun: {
        id: 'run2',
        status: 'done',
        stage: 'images',
        startedAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:01:00.000Z',
      },
    }),
  ],
});

// 옛 sceneImageUrl(보존 + 경고)
export const legacySceneImageUrl: Novel = novel('n-legacy', {
  parts: [
    part('p1', [
      question('q1', { sceneImageUrl: 'https://example.invalid/old' }),
    ]),
  ],
});

// 메모리 전용 필드(빈 문자열 포함)가 가득 든 소설. 저장되면 안 된다.
export const memoryOnlyFields: Novel = novel('n-memory', {
  styleRefImages: [{ id: 'ref1', base64: 'b'.repeat(50), mime: 'image/png' }],
  characters: [
    character('c1', { imageBase64: '', imageMime: 'image/png' }),
    character('c2', {
      imageBase64: 'b'.repeat(50),
      imageMime: 'image/png',
      imageUrl: 'https://example.invalid/c2',
    }),
  ],
  parts: [
    part('p1', [
      question('q1', {
        sceneImage: 'b'.repeat(50),
        sceneMime: 'image/png',
        sceneImages: {
          main: {
            base64: 'b'.repeat(50),
            mime: 'image/png',
            url: '/api/scene-image?path=m',
          },
          optionA: { base64: 'b'.repeat(50), mime: 'image/png' },
          optionB: { base64: '', mime: '' },
        },
      }),
      question('q2', { sceneImage: '', sceneMime: '' }),
    ]),
  ],
});

// undefined 값이 섞인 소설(autoRun: undefined 등)
export const withUndefinedValues: Novel = novel('n-undef', {
  characters: [
    character('c1', { imageUrl: undefined, imageGenerated: undefined }),
  ],
  parts: [
    part('p1', [question('q1', { sceneImages: undefined })], {
      autoRun: undefined,
      sourceFileId: undefined,
    }),
  ],
});

// 질문 7개
export const manyQuestions: Novel = novel('n-many-q', {
  parts: [
    part(
      'p1',
      Array.from({ length: 7 }, (_, i) => question(`q${i + 1}`))
    ),
  ],
});

// 챕터 1000개+
export function bigNovel(partCount = 1200): Novel {
  return novel('n-big', {
    parts: Array.from({ length: partCount }, (_, i) =>
      part(`p${i + 1}`, i % 50 === 0 ? [question(`q${i + 1}`)] : [])
    ),
  });
}

// 모든 합성 소설(왕복 테스트용)
export const allFixtures: Novel[] = [
  stampedNovel,
  emptyNovel,
  schemaVersionOne,
  noCharacters,
  noQuestions,
  sourceFileNameOnly,
  sceneSlots,
  emptyStringsAndFalse,
  autoRuns,
  legacySceneImageUrl,
  memoryOnlyFields,
  withUndefinedValues,
  manyQuestions,
  bigNovel(),
];

export function clone<T>(value: T): T {
  return structuredClone(value);
}
