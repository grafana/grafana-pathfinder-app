import type { V1RecommenderResponse } from '../../../src/types/v1-recommender.types';

function guide(id: string, title: string, matchAccuracy: number) {
  return {
    type: 'interactive',
    title,
    matchAccuracy,
    url: new URL(id, 'https://interactive-learning.grafana.net/guides/').href,
  };
}

const create = guide('create', 'Create a dashboard', 0.99);
const panels = guide('panels', 'Organize the panels', 0.98);
const filters = guide('filters', 'Add dashboard filters', 0.97);
const labels = guide('labels', 'Add dashboard labels', 0.96);
const weak = [guide('links', 'Add dashboard links', 0.5), guide('notes', 'Add dashboard notes', 0.5)];

export const baseline = {
  featured: [guide('overview', 'Explore dashboards', 1)],
  recommendations: [create, panels, filters, labels, ...weak],
} satisfies V1RecommenderResponse;

export type Sample = typeof baseline;

export const replacement = {
  ...baseline,
  recommendations: [create, panels, { ...labels, matchAccuracy: 0.97 }, { ...filters, matchAccuracy: 0.96 }, ...weak],
};
export const reordered = {
  ...baseline,
  recommendations: [{ ...panels, matchAccuracy: 0.99 }, { ...create, matchAccuracy: 0.98 }, filters, labels, ...weak],
};
export const vacancy = { ...baseline, recommendations: [create, panels, ...weak] };
export const hiddenChange = {
  ...baseline,
  recommendations: [
    create,
    panels,
    filters,
    labels,
    guide('tags', 'Add dashboard tags', 0.5),
    guide('rows', 'Add dashboard rows', 0.5),
  ],
};
export const ambiguous = {
  ...baseline,
  recommendations: [create, panels, filters, { ...labels, title: filters.title }],
};
