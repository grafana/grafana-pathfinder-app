---
title: Administrator reference
menuTitle: Administration
description: Configure Interactive learning for your organization, restore the classic Help menu in Grafana Cloud, and manage recommendations and guide behavior.
weight: 30
review_date: 2026-11-26
---

# Administrator reference

The **Interactive learning** plugin provides Grafana Learn guides and documentation inside Grafana. Its settings apply to your Grafana organization. They don't affect access to [Grafana Learn on the web](https://grafana.com/docs/learning-hub/).

## Open the configuration page

You need the Admin role in the Grafana organization to change these settings.

1. Open **Administration** > **Plugins and data** > **Plugins**.
1. Search for `Interactive learning` and select the plugin.
1. Select **Configuration**.

You can also open the sidebar's **More options** menu and select **Settings**. In Grafana Cloud, **Classic Help menu settings** opens the same page.

The direct path on your Grafana instance is `/plugins/grafana-pathfinder-app?page=configuration`. This page remains accessible when interactive learning is disabled.

## Disable Interactive learning in Grafana Cloud

To restore Grafana's classic **Help** menu for everyone in the current Grafana organization:

1. Open the plugin's **Configuration** tab.
1. In the **Interactive learning** section, turn off **Enable interactive learning**.
1. Select **Save configuration**. The page reloads after a successful save.
1. Ask users who already have Grafana open to reload their pages.

![Interactive learning configuration in Grafana Cloud, showing how to restore the classic Help menu.](/media/docs/pathfinder/2026-09-30/enable-pathfinder-cloud.jpg)

When Grafana loads the saved setting after a reload, the classic **Help** menu returns. The sidebar, guide launch links, kiosk, and interactive actions are unavailable. Users keep their learning progress and saved custom guides.

This setting applies to the current Grafana organization, not every stack in your Grafana Cloud account. Repeat the procedure in each organization where you want to disable interactive learning. Closing the sidebar only closes your panel; it does not disable interactive learning for other users.

{{< admonition type="note" >}}
If the saved setting cannot be read when Grafana loads, interactive learning can remain available. If the sidebar still appears, check that the setting saved successfully, reload, and contact your Grafana administrator or Grafana Cloud support if the problem continues.
{{< /admonition >}}

### Re-enable Interactive learning

Return to the same **Configuration** page, turn on **Enable interactive learning**, and select **Save configuration**. Users must reload Grafana to apply the change.

Grafana Cloud also controls availability during the public preview. If the page displays **Interactive learning is disabled remotely**, turning on the local setting cannot override that restriction. Your saved preference applies when Grafana Cloud makes the plugin available again.

### Disable recommendations only

To keep guides available while stopping context-aware recommendation requests:

1. Select the **Recommendations** tab on the plugin page.
1. Turn off **Enable context-aware recommendations**.
1. Select **Save settings**.

Guides and learning progress are kept. For the data that Grafana stops sending, refer to [Terms and conditions](../terms-and-conditions/).

This is separate from **Enable interactive learning**. Other learning surfaces still provide access to bundled guides. Outside Explore, users can still open bundled guides, and public guides when they are online. Explore hides public guides, bundled copies, and curated paths until recommendation consent is enabled and the first catalog request succeeds. Organization guides remain available independently. For Explore catalog behavior, refer to [Interactive learning architecture](../architecture/#explore-catalog).

## Configure recommendations

Context-aware recommendations use the current Grafana page and other contextual information to suggest relevant documentation and guides.

The service is enabled by default in Grafana Cloud. Recommendations are off by default on open source Grafana (OSS). Explore initially shows “Enable recommendations to browse public guides and learning paths.” plus any available organization guides.

On self-managed Grafana, an administrator must review the data usage notice. Enable **Enable context-aware recommendations** on the **Recommendations** tab, then select **Save settings**.

For an overview of content sources and data handling, refer to [Interactive learning architecture](../architecture/).

## Choose how guides open

The following settings are on the **Configuration** tab. Select **Save configuration** after changing them.

### Auto-launch a guide

A guide can't open automatically for every user in the current plugin version. The **Configuration** tab has an **Auto-launch tutorial URL** field, and Grafana saves the value, but the sidebar doesn't open that guide.

To bring everyone to the same guide, share a [link to the guide](../automate/#link-to-a-guide), for example in an onboarding email or on a dashboard.

### Open documentation links in the sidebar

Turn on **Intercept documentation links globally** to open supported Grafana documentation links in Interactive learning. This feature is experimental.

On Grafana Cloud, Grafana Labs can turn this feature on for your stack with a feature flag. When it does, the toggle shows as on and you can't change it. Your own setting is kept and applies again when the flag is turned off.

To open a link in a separate browser tab instead, hold **Ctrl** on Windows or Linux, hold **Cmd** on macOS, or middle-click the link. Links also open in a separate tab when Grafana's own kiosk mode (`?kiosk` in the URL) is on, and when they point to a filtered or searched page, such as What's new filtered by product.

### Open the sidebar when Grafana loads

Turn on **Automatically open Interactive learning panel when Grafana loads** to open the sidebar on the initial page load. This feature is experimental. It does not reopen the sidebar on every navigation within Grafana.

If a user starts in Grafana's onboarding flow, opening is deferred until they leave that flow.

## Configure interactive guide behavior

Use the **Interactive features** tab to adjust how steps behave. Select **Save configuration** to apply changes. To restore the defaults on this tab, select **Reset to defaults**, then **Save configuration**.

| Setting                                       | Behavior                                                                                                                      | Default   |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | --------- |
| Enable automatic step completion              | Detects supported actions you perform yourself and marks their steps complete after checking requirements. Experimental.      | On        |
| Disable auto-collapse on section completion   | Keeps completed sections expanded. Readers can still collapse them manually.                                                  | Off       |
| Requirements check timeout                    | Time allowed for requirement validation, from 1,000 to 10,000 ms.                                                             | 3,000 ms  |
| Guided step timeout                           | Time allowed to complete a guided step, from 5,000 to 120,000 ms.                                                             | 30,000 ms |
| Enable AI-powered "Fix this" on failing steps | Offers Grafana Assistant help when a target cannot be found and built-in recovery is unavailable. Requires Grafana Assistant. | On        |
| Enable "Open in interactive window"           | Allows a guide in a separate browser tab to control the original Grafana tab after pairing.                                   | On        |

Turning off automatic step completion does not prevent a reader from using **Do it**. Accepted AI repair suggestions affect the guide in the current session; they do not publish changes to the saved guide. Turning off AI repair leaves built-in recovery available.

### Use a separate interactive window

The two-tab controller is experimental and enabled by default. Admins can turn it off with **Enable "Open in interactive window"**; an existing saved off preference stays off. **Open in interactive window** opens the guide in another browser tab. Pairing requires a one-time code and explicit acceptance in the original Grafana tab. Once paired, guide actions run in that original tab with the signed-in user's permissions. Only pair windows running trusted guide content.

## Manage custom guides

Users with the Editor or Admin role can open **More options** > **Create guide** in the sidebar. Dev mode is not required.

Saving and publishing guides uses guide storage, the Interactive learning App Platform backend. Guide storage keeps each guide as an `InteractiveGuide` resource in the current Grafana organization. The **Save** and **Publish** controls show when guide storage is available. Saving and publishing also need permission to write guides, which the Editor and Admin roles include. If a save reports a permission error, ask your administrator to check your guide-write access. If guide storage is unavailable, authors can still work in the browser and transfer guide JSON with **More actions** > **Download JSON** and **More actions** > **Import**. Published guides are available to users in the same Grafana organization; they are not automatically shared to other stacks.

For draft, publishing, sharing, and import instructions, refer to the [Block editor guide](../block-editor/).

### Set up guide storage

Guide storage is available on Grafana Cloud and on self-managed Grafana, both open source and Enterprise.

| Deployment                                        | What you need                                                                                                        |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Grafana Cloud                                     | Grafana manages guide storage on stacks where Interactive learning is available. No administrator setup is required. |
| Self-managed Grafana (open source and Enterprise) | Grafana 13.3.0 or later, Interactive learning plugin 3.2.0 or later, and the feature toggles below.                  |

On Grafana 13.2.x and earlier, upgrade Grafana before enabling guide storage. Until then, authors can keep a browser copy and transfer guides as JSON.

On self-managed Grafana, add these three experimental toggles to your existing list of enabled toggles. In a Grafana configuration file, an installation with no other enabled toggles looks like this:

```ini
[feature_toggles]
enable = appplugins.loadAppManifest,appplugins.registerAPIServer,grafana.useRouterMiddleware
```

For Docker or Kubernetes, you can set the equivalent environment variable on the Grafana container. If you use the Grafana Helm chart, add it under `env`. Keep any toggles you already enable in this list.

```bash
GF_FEATURE_TOGGLES_ENABLE=appplugins.loadAppManifest,appplugins.registerAPIServer,grafana.useRouterMiddleware
```

Restart Grafana after changing the configuration. On Kubernetes, roll out the updated Grafana pods. The three toggles are off by default in Grafana 13.3. The plugin ships its own app manifest and uses Grafana’s resource store.

Without these toggles, guide storage is unavailable. Authors keep their browser working copy and can transfer guide JSON between instances.

To verify setup, open the block editor as an Editor or Admin, save a draft, and load it from **More actions** > **Library**. If the editor shows no save controls, check the Grafana and plugin versions and the active toggle configuration. If the controls are still missing after a restart and page reload, check that the plugin’s App Platform backend is running and its health route responds.

## Kiosk mode

Kiosk mode displays a full-screen catalog of guides for demonstrations or onboarding.

1. Open the **Interactive features** tab.
1. Turn on **Enable kiosk mode**.
1. Optionally set **Rules JSON URL** to a custom catalog.
1. Select **Save configuration**.
1. Open **More options** > **Kiosk mode** in the sidebar.

A catalog opened from the sidebar can launch guides in a new browser tab. Select the exit button, which reads **Skip this and show all options** unless the catalog sets its own label, or press **Escape** to return to Grafana.

### Open a kiosk from a link

Add `pathfinderKiosk=1` to a Grafana URL to open a kiosk. This works even when the **Enable kiosk mode** setting is off, but the plugin itself must be available. The link does not change the saved setting.

```text
https://your-stack.grafana.net/?pathfinderKiosk=1
```

To choose a different catalog, add `kioskRulesUrl` with the URL-encoded address of the catalog JSON:

```text
https://your-stack.grafana.net/?pathfinderKiosk=1&kioskRulesUrl=https%3A%2F%2Finteractive-learning.grafana.net%2Fmy-kiosk.json
```

Replace the example catalog address with your published catalog. If your Grafana URL already has a query string, append parameters with `&`.

Guides selected from a URL-launched kiosk open in the same browser tab and Grafana instance. Product tiles labeled **Open product** open the product directly and close the learning panel while keeping saved guides and panel preferences. Browser Back returns to the kiosk after either launch.

While the kiosk is open, its launch parameters stay in the address bar, so you can share the URL or refresh to reopen the same catalog. Browser Back or Forward restores the kiosk from its URL. Selecting the exit button or pressing **Escape** removes the launch parameters, so refresh does not reopen it.

### Custom catalogs

Custom catalog selections must use HTTPS and come from Grafana's guide CDN (`https://interactive-learning.grafana.net`), the current Grafana origin, or the origin of the configured default catalog. Endpoints must serve JSON directly without redirects, work without cookies or embedded credentials, and allow browser access through CORS when hosted on another origin.

A catalog can be a rules array or an object containing `rules` and an optional HTML `banner`. For example, this entry opens a bundled guide from Explore:

```json
[
  {
    "title": "Explore your metrics",
    "url": "bundled:prometheus-advanced-queries",
    "description": "Practice queries with your own metrics.",
    "type": "interactive",
    "page": "/explore"
  }
]
```

Set `interactiveLearning: false` on a rule to open a product directly. This requires a safe internal `page`; the guide `url` is retained but ignored. These rules show no guide completion progress and cannot be used by launch forms. Omit the field or set it to `true` to launch a guide. Before publishing the catalog, deploy a plugin version that supports this field. Earlier versions with strict validation reject it.

The optional `page` for a guide must be a safe internal Grafana path. URL-launched kiosks ignore `targetUrl` destinations, keeping learners on the current instance. Guide URLs must be accepted content sources. Custom HTML banners are sanitized before display.

Structured catalogs can use version 2 pages for branded colors, gradients, images, sections, columns, and richer guide cards. Version 1 pages and legacy banner catalogs remain supported. Version 2 requires a plugin release that supports it.

Without a custom catalog, the kiosk shows the bundled Grafana learning catalog. If a selected catalog fails, the plugin tries the configured default, then the generic online catalog, and finally a bundled fallback. Loading guide content can still require a network connection.

## Optional sandbox terminals and live sessions

These features depend on additional services and might not be available on your instance.

- **Sandbox terminals:** Require the separate Coda app plugin, configured and registered by an administrator. If available, **Enable Coda terminal in sidebar** on the **Configuration** tab exposes sandbox steps. Grafana Cloud can also enable terminals remotely; in that case the setting is read-only. Sandbox availability and permitted roles depend on the Coda configuration.
- **Live sessions:** Allow a presenter to share guide actions with attendees. They are experimental, off by default, and require a PeerJS signalling server. An administrator must turn them on. The **Configuration** tab shows the live session settings only when dev mode is on.

For changes affecting existing sandbox installations, refer to [Upgrade notes](../upgrade-notes/).
