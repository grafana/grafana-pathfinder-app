import React from 'react';
import { reportAppInteraction, UserInteraction, AnalyticsContentType } from '../../lib/analytics';
import { getFeedbackButtonStyles } from '../../styles/feedback-button.styles';
import { Button, useTheme2 } from '@grafana/ui';
import { cx } from '@emotion/css';
import { t } from '@grafana/i18n';
import { testIds } from '../../constants/testIds';

interface FeedbackButtonProps {
  className?: string;
  variant?: 'primary' | 'secondary';
  contentUrl?: string;
  contentType?: AnalyticsContentType;
  interactionLocation?: string; // Specific location identifier for analytics
}

export const FeedbackButton: React.FC<FeedbackButtonProps> = ({
  className,
  variant = 'primary',
  contentUrl = '',
  contentType,
  interactionLocation = 'feedback_button', // Default fallback
}) => {
  const theme = useTheme2();
  const styles = getFeedbackButtonStyles(theme);

  const handleClick = () => {
    // Track analytics first
    reportAppInteraction(UserInteraction.GeneralPluginFeedbackButton, {
      interaction_location: interactionLocation,
      panel_type: 'combined_learning_journey',
      ...(contentUrl && { content_url: contentUrl }),
      ...(contentType && { content_type: contentType }),
    });

    // Add small delay to ensure analytics event is sent before opening new tab
    // This prevents the event from being lost when browser opens new tab
    setTimeout(() => {
      window.open(
        'https://docs.google.com/forms/d/e/1FAIpQLSdBvntoRShjQKEOOnRn4_3AWXomKYq03IBwoEaexlwcyjFe5Q/viewform?usp=header',
        '_blank',
        'noopener,noreferrer'
      );
    }, 100); // 100ms delay - imperceptible to users but ensures event is sent
  };

  return (
    <Button
      className={cx(variant === 'primary' && styles.feedbackButtonPrimary, className)}
      size="sm"
      variant={variant}
      type="submit"
      icon="comment-alt-message"
      onClick={handleClick}
      aria-label={t('feedbackButton.ariaLabel', 'Give feedback about this plugin')}
      title={t('feedbackButton.title', 'Give feedback about this plugin')}
      data-testid={testIds.feedbackButton.trigger}
    >
      <span className={styles.feedbackText}>{t('feedbackButton.text', 'Give feedback')}</span>
    </Button>
  );
};
