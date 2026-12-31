import { prepareGitHubPR } from './github-pr';
import type { JsonGuide } from '../types';

const resultScreen = {
  type: 'result' as const,
  id: 'r1',
  title: 'Cloud',
  body: 'Cloud docs',
  links: [{ title: 'Docs', linkText: 'Read', href: 'https://grafana.com/docs' }],
};

const branchingScreens = [
  {
    type: 'question' as const,
    id: 'q1',
    title: 'Which stack?',
    options: [
      { text: 'Cloud', screenId: 'r1' },
      { text: 'OSS', screenId: 'r2' },
    ],
  },
  resultScreen,
  {
    type: 'result' as const,
    id: 'r2',
    title: 'OSS',
    body: 'OSS docs',
    links: [{ title: 'Docs', linkText: 'Read', href: 'https://grafana.com/docs' }],
  },
];

const grotBlock = (screens: unknown[]) => ({
  type: 'grot-guide' as const,
  welcome: {
    title: 'Welcome',
    body: 'Choose your journey',
    ctas: [{ text: 'Start', screenId: 'q1' }],
  },
  screens,
});

const guideWith = (id: string, block: unknown): JsonGuide =>
  ({ id, title: 'Grot guide', blocks: [block] }) as unknown as JsonGuide;

const selfLoopGuide = guideWith(
  'grot-self-loop',
  grotBlock([
    {
      type: 'question' as const,
      id: 'q1',
      title: 'Which stack?',
      options: [
        { text: 'Again', screenId: 'q1' },
        { text: 'Cloud', screenId: 'r1' },
      ],
    },
    resultScreen,
  ])
);

const unreachableOnlyGuide = guideWith(
  'grot-unreachable',
  grotBlock([
    ...branchingScreens,
    {
      type: 'result' as const,
      id: 'orphan',
      title: 'Orphan',
      body: 'Never linked',
      links: [{ title: 'Docs', linkText: 'Read', href: 'https://grafana.com/docs' }],
    },
  ])
);

describe('prepareGitHubPR publish gate', () => {
  it('reports invalid for a guide whose Grot graph has a self-loop', async () => {
    const result = await prepareGitHubPR(selfLoopGuide);

    expect(result.status).toBe('invalid');
    expect(result.errors?.join('\n')).toContain('Self-loop');
  });

  it('stays ready for a guide whose Grot graph is only unreachable', async () => {
    const result = await prepareGitHubPR(unreachableOnlyGuide);

    expect(result.status).toBe('ready');
    expect(result.data?.guideId).toBe('grot-unreachable');
  });
});
