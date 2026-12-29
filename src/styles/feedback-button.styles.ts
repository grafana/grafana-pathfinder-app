import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';

// The shared Button owns colour, border, radius, typography, shadow, hover and focus.
export const getFeedbackButtonStyles = (theme: GrafanaTheme2) => ({
  feedbackButtonPrimary: css({
    margin: `${theme.spacing(1)} 0`,
    alignSelf: 'flex-start',
  }),
  feedbackText: css({
    whiteSpace: 'nowrap',
  }),
});
