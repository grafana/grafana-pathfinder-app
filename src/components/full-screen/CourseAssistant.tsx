import React, { useMemo } from 'react';
import { createAssistantContextItem, OpenAssistantButton, useProvidePageContext } from '@grafana/assistant';
import { t } from '@grafana/i18n';
import type { RawContent } from '../../types/content.types';
import type { LearningJourneyTab } from '../../types/content-panel.types';
import { PLUGIN_BASE_URL } from '../../constants';
import { useIsAssistantAvailable } from '../../integrations/assistant-integration/assistant-dev-mode';
import { buildCourseContext } from '../../integrations/assistant-integration/course-context';

export function CourseAssistant({ content, activeTab }: { content: RawContent; activeTab: LearningJourneyTab | null }) {
  const available = useIsAssistantAvailable();
  const data = useMemo(() => buildCourseContext(content, activeTab), [content, activeTab]);
  const context = useMemo(
    () =>
      data
        ? [
            createAssistantContextItem('structured', {
              title: data.courseTitle,
              data,
            }),
          ]
        : [],
    [data]
  );

  useProvidePageContext(`${PLUGIN_BASE_URL}/fullscreen`, context);

  if (!available || !data) {
    return null;
  }

  return (
    <OpenAssistantButton
      origin="grafana-pathfinder-app/course"
      prompt={t('fullScreen.assistantPrompt', 'What will I learn here?')}
      context={context}
      autoSend={false}
      size="sm"
      title={t('fullScreen.askAssistant', 'Ask Assistant')}
    />
  );
}
