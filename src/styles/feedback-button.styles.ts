import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';

// The shared Button owns colour, border, radius, typography, shadow, hover and
// focus. What stays here is the footer placement the My learning layout depends
// on, plus the icon and label bits Button does not style for us.
export const getFeedbackButtonStyles = (theme: GrafanaTheme2) => ({
  feedbackButtonPrimary: css({
    margin: `${theme.spacing(1)} 0`,
    alignSelf: 'flex-start',
  }),
  feedbackIcon: css({
    fill: 'currentColor',
    flexShrink: 0,
  }),
  feedbackText: css({
    whiteSpace: 'nowrap',
  }),
});
