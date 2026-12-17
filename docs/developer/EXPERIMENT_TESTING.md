# Experiment testing

Use a disposable browser profile and a dedicated QA stack. Record the deployed client version and flag revision, environment, allocation unit, variant and UTC test window. Follow the [experiment defaults](../../.cursor/skills/create-experiment/SKILL.md) and the [flag contracts](FEATURE_FLAGS.md#experiment-payloads). Local overrides validate presentation. Use the actual remote flag and the full evaluation context to confirm targeting.

## Help-button attention

Use a signed-in Cloud QA stack with analytics and Pathfinder frontend telemetry enabled. Set
`pathfinder.cohort-help-button-nudge-experiment` through feature control to `{ "variant": "control", "cohorts": ["pathfinder-learn-button-treatment"] }`,
`{ "variant": "treatment", "cohorts": ["pathfinder-learn-button-treatment"] }`, or `{ "variant": "excluded" }`, then reload with the sidebar closed.
Confirm the signed-in user is outside that cohort in `/api/v1/cohorts`; the configured list excludes historical participants. Delay the response:
there must be no button or exposure while pending, followed by a single entrance (about 1.2 s) for an
eligible treatment user, with the hint starting its fade after the border is drawn (about 600 ms). A valid empty membership list qualifies. Membership in any excluded cohort, failures, malformed payloads, and an identity
change during the request must produce neither UI nor exposure, including with saved enrollment.
On older Grafana hosts without local feature-control support, use a remote QA targeting rule.

For a quick visual check without remote assignment, open `?featureControl=true&pathfinderHelpPreview=treatment`
(or `control`). Preview mode forces the variant through the SDK's development override,
sends no exposure or outcome telemetry, persists preview state under separate localStorage keys, and shows a floating picker
to switch variants and reset. It does not verify assignment or attribution; use the flag override for that.
On a local development build, first run `localStorage.setItem('pathfinder.faro.local', 'true')` and reload:
the experiment needs Pathfinder's Faro instance, which development builds only create with that override.

To test the initial attention and hint, disable **Open panel on launch** in the test stack's plugin configuration,
and set `pathfinder.auto-open-sidebar` to `false`. The plugin setting and feature flag are
independent auto-open triggers: overriding the flag alone does not disable the plugin setting.
Avoid auto-open guide experiment payloads and deep links that open the panel. An opening suppresses
the attention and hint; persistence starts only after cohort membership is confirmed. Treatment members still see the neutral button across tabs and restarts. Clear the experiment's persistent attention and SDK state after disabling those triggers.
Changing plugin configuration affects the whole stack; use a dedicated QA stack.

Before each fresh run, clear only this experiment's persistent attention and SDK state:

```js
Object.keys(localStorage)
  .filter(
    (key) =>
      key.startsWith('pathfinder-help-button-nudge-v1:dismissed:') ||
      key.startsWith('pathfinder-cohort-help-button-nudge-v1:state:')
  )
  .forEach((key) => localStorage.removeItem(key));
Object.keys(sessionStorage)
  .filter((key) => key.startsWith('grafana-experiments:v2:') && key.includes('pathfinder-cohort-help-button-nudge-v1'))
  .forEach((key) => sessionStorage.removeItem(key));
```

In both active arms, verify exactly one `experiment_viewed` for the SDK session/assignment and a
`pathfinder_help_button_clicked_toolbar` outcome with the same exposure ID after the first toolbar
click, with `toolbar_target` set to `help` or `learn`. Control must have no Learn button and the
original Help styles. In `treatment`, the Learn button must sit directly before Help,
open interactive learning, take keyboard focus, and show attention until hint expiry (six seconds unless hovered/focused), an outside pointer press,
a toolbar click, or another route opening Pathfinder. Afterwards the button stays neutral through panel open,
close, route changes, and a tab reload. Check light/dark themes, reduced motion (immediate appearance),
and a mid-width desktop window for top-bar crowding. The hint must point at Learn
and disappear on a toolbar click or another opening route. Close, and Escape with focus on the hint
or Learn, must dismiss only the hint, preserving subsequent click attribution; dismissal survives a
tab reload. Mobile dropdowns, hidden buttons, excluded/malformed/missing flags, analytics-disabled
sessions must produce neither a Learn button nor an exposure. Exposing the toolbar after it mounts late should work.

After expiry or an outside press, verify the highlight stays faded through reload and the first Help
or Learn click is still attributed. Press Help while the hint is visible to exercise pointerdown before
click. A second click must not add another outcome. Open learning while membership is pending, then
close it: localStorage must remain unchanged until the lookup succeeds and confirms nonmembership. An eligible treatment user
then receives the neutral button and exposure without a new click outcome; an excluded cohort member remains untouched.
Repeat with saved dismissal in both arms. Each new exposure must have a matching
`pathfinder_help_button_enrolled` event with `attention_dismissed_at_enrollment: true`; fresh users
send `false`. Faro's exposure carries the same value. Reload must not duplicate enrollment reporting.
Test the rollout payload `{ "variant": "treatment", "cohorts": ["pathfinder-learn-button-treatment"] }`
and its control counterpart with a known historical member and an otherwise eligible nonmember.
The historical member must not enroll, emit exposure, or receive a Learn button in either arm.
The nonmember must enroll in the assigned arm; only treatment shows the button. Repeat with an empty
membership response and with unrelated cohort membership. Empty or singular targeting must
fail closed. Reduced motion must retain the static orange ring without any entrance animation.

### Check attention across tabs

Open two independent tabs on the same stack as the same user. Match each `pathfinder_help_button_presented` event to its `experiment_viewed` event by exposure ID. Expect one presentation per exposure in each tab and only one `attention: true` across the two tabs. The other tab should show a settled button. A prior dismissal or a blocked storage write suppresses the nudge.

Reload both tabs before the hint expires. Verify both buttons are settled and neither tab reports another view or presentation for its restored exposure. Start a fresh Faro session in one tab and check for a new exposure with a settled presentation.

### Check Learn during a membership refresh

The settled button still requires current eligibility. When the 15-minute membership result expires, Learn can disappear while the next lookup is pending. This prevents a previously eligible user from seeing treatment after joining an excluded cohort. Help remains available.

1. Start with an eligible treatment user and let the hint settle. Hold the next cohort response. Let the membership timer expire while the tab is visible and the Faro session stays active. Check that Learn disappears and Help stays visible.
2. Return a successful nonmember response. Verify Learn returns settled. In the same SDK assignment, the button should reuse the exposure ID without another view or presentation.
3. Repeat with an excluded member. Verify Learn stays hidden.
4. Repeat with a failed lookup. Learn stays hidden through the 30-second cooldown. The cooldown ending alone does not retry the request. Navigate or return to the tab after the cooldown, then confirm a successful nonmember response restores the settled button.

## Saved exploring auto-open

Replay the current `pathfinder.onboarding-exploring-auto-open-experiment` payload in each arm.

```json
{
  "variant": "treatment",
  "experiences": [
    {
      "guide": "https://interactive-learning.grafana.net/packages/first-dashboard-infinity/content.json",
      "pages": ["/dashboards", "/dashboard/new*", "/profile", "/playlists"]
    }
  ]
}
```

1. Verify the saved exploring answer through the real onboarding flow. Start with the panel closed. Confirm no membership request and one exposure at a qualifying page in either arm. A missing answer, unrelated page, hidden tab, deep link, kiosk or occupied sidebar must block activation.
2. Delay Grafana's open listener and the panel subscription independently. In treatment only, check one accepted launch, even with competing surfaces. Check `pathfinder_onboarding_exploring_auto_open_eligible` for opportunity and `pathfinder_onboarding_exploring_auto_open_delivered` for delivery. Inspect the guide render signal separately.
3. Navigate away, close, switch identity or wait past 30 seconds before delivery. A subsequent manual open must never replay that request. Check the next eligible visit can retry a failed launch. Reload after successful delivery and confirm no repeat.
4. Inspect `window.__pathfinderExperiment.autoOpenGuide()` without activating. In the disposable profile only, `window.__pathfinderExperiment.clearAutoOpenGuideMarkers()` clears the hostname's visit and presentation records. A new Faro session tests exposure dedup independently.

## Audience and rollout checks

Exercise the [optional audience example](FEATURE_FLAGS.md#experiment-payloads) with controlled fixtures. Test no rule, include-any, exclude-any and both levels. Check an empty successful response, malformed list, pending lookup, error, timeout, late response, recovery, user and organization changes, expiry and visibility restoration. For an overnight regression, keep the same page, add the user to an excluded cohort, rotate the Faro session and verify a fresh lookup with zero new exposures, presentation, queued launches or stale attribution.

Compare deployment_tools effective rules in every wave with the served flag and actual plugin version. Check the published cohort timestamp and verify the recommender using a known member and nonmember. Distinguish historical exposures before publication from fresh exact matches. Compare unique people, exposure IDs, raw records, delivered experiences and outcomes by arm. Isolate older builds with continued Faro sessions when checking shutdown.
