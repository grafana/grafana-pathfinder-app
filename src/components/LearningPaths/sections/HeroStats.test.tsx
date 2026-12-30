import React from 'react';
import { render, screen } from '@testing-library/react';

import { HeroStats } from './HeroStats';
import type { getMyLearningStyles } from '../MyLearningTab.styles';

jest.mock('@grafana/i18n', () => ({
  t: (_key: string, fallback: string, vars?: Record<string, unknown>) =>
    fallback.replace(/\{\{(\w+)\}\}/g, (_, name) => String(vars?.[name])),
  Trans: ({ values }: { values: Record<string, unknown> }) => (
    <>{`${values.guidesLabel}, ${values.pathsLabel}, ${values.streakDays}`}</>
  ),
}));

const styles = new Proxy({}, { get: (_t, prop) => String(prop) }) as ReturnType<typeof getMyLearningStyles>;

it.each([
  { guidesCompleted: 1, pathsCompleted: 1, summary: '1 guide, 1 learning path, 3' },
  { guidesCompleted: 4, pathsCompleted: 0, summary: '4 guides, 0 learning paths, 3' },
])('summarizes $guidesCompleted guides and $pathsCompleted paths', ({ guidesCompleted, pathsCompleted, summary }) => {
  render(
    <HeroStats guidesCompleted={guidesCompleted} pathsCompleted={pathsCompleted} streakDays={3} styles={styles} />
  );
  expect(screen.getByText(summary)).toBeInTheDocument();
});
