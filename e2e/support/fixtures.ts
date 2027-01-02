// 전부 지어낸 짧은 입력. 교재·백업의 글은 쓰지 않는다.
export const STYLE_PROMPT =
  'Soft watercolor picture book illustration, warm light, simple shapes.';

export const SUMMARY_FILE = [
  'Chapter 1',
  'Pip finds a small red kite stuck in an old pear tree. Mona says they should ask the gardener for help.',
  '',
  'Chapter 2',
  'Pip and Mona paint a wooden boat and cannot agree on the colour of the sail.',
].join('\n');

export const EXTRA_FILE = [
  'Chapter 9',
  'Mona waters three sunflowers and counts the new leaves.',
].join('\n');

export const CHARACTERS = {
  Pip: {
    info: 'A curious child with short brown hair and a green jacket.',
    prompt:
      'Full-body storybook illustration of a curious child with short brown hair, a green jacket and yellow boots, smiling.',
  },
  Mona: {
    info: 'A careful child with two braids and a blue scarf.',
    prompt:
      'Full-body storybook illustration of a careful child with two braids and a blue scarf, thinking.',
  },
};

export function question(title: string): string {
  return [
    `[${title}] What should Pip do?`,
    'Pick one and give three reasons.',
    '---',
    'Option A: Ask for help. I would ask a grown-up first.',
    '---',
    'Option B: Try alone. I would find a long stick.',
  ].join('\n');
}

export function composition(marker: string): string {
  return [
    `[${marker}] Characters: {Pip}`,
    '---',
    'Problem Image Prompt:',
    `{Pip} looks up at a red kite in a pear tree. ${marker}`,
    '---',
    'Option A Image Prompt:',
    '{Pip} talks with a gardener beside the tree.',
    '---',
    'Option B Image Prompt:',
    '{Pip} reaches for the kite with a long stick.',
  ].join('\n');
}

export function blocks(...items: string[]): string {
  return items.join('\n===\n');
}

// 1x1 PNG (업로드 경로 확인용).
export const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpOiwAAAABJRU5ErkJggg==',
  'base64'
);
