---
title: Interactive learning architecture
menuTitle: Architecture
description: Understand where Interactive learning gets guides, how actions run in Grafana, what contextual data recommendations use, and how guides and progress are stored.
weight: 40
review_date: 2026-11-26
---

# Interactive learning architecture

The **Interactive learning** plugin displays Grafana Learn guides and documentation alongside your work in Grafana. This page explains its content sources, permissions, and storage so you can decide how to use it in your organization.

## Where content comes from

| Content source                 | What it provides                                                                         | Availability                                                                                                                           |
| ------------------------------ | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Bundled content                | Guides included with the plugin.                                                         | Available through other learning surfaces without recommendations. Explore requires consent and a successful eligible catalog request. |
| Grafana's public guide catalog | Additional guides, learning paths, and journeys from Grafana's content delivery network. | Explore requires enabled recommendations and access to the recommendation and content services.                                        |
| Context-aware recommendations  | Suggestions based on the Grafana page and features you are using.                        | Enabled by default in Grafana Cloud; requires administrator opt-in on self-managed Grafana.                                            |
| Custom guides                  | Content your organization's authors save and publish.                                    | Requires guide storage and appropriate permissions.                                                                                    |
| Grafana documentation          | Reference documentation and tutorials opened in the panel.                               | Requires access to the documentation site.                                                                                             |

Grafana maintains the source for its public guide catalog in the [grafana/interactive-tutorials repository](https://github.com/grafana/interactive-tutorials). Community contributions are welcome.

Recommendations use a bundled guide’s platform setting (`targetPlatform`), when present, to select guides for Grafana Cloud or self-managed Grafana. For example, the plugin includes separate versions of the first dashboard guide for these deployments. Opening a guide runs the steps its author recorded. A step that looks for a Cloud-only page or field can find a match only on an instance that provides it.

You can [create interactive steps](../block-editor/#3-add-interactive-steps) for your own self-managed instance. Pick and test the controls in the Grafana interface your readers use. Guide storage lets you share the result with your organization.

Turning off recommendations stops requests to the recommendation service, including public discovery in Explore. It does not turn off Interactive learning. Guides and documentation can still load from their own sources.

### Explore catalog

Explore gets its public catalog from a separate recommendation-service endpoint. The service filters packages by source, platform, and package health. It does not restrict the catalog to the current page or the top recommendation results. The plugin does not read the package-health feed directly.

Explore hides public guides, bundled copies, and curated paths while recommendation consent is off or unresolved. Recommendations are off by default on open source Grafana (OSS). Explore initially shows “Enable recommendations to browse public guides and learning paths.” plus any available organization guides. Organization guides load independently of the recommendation service.

Other learning surfaces still provide access to bundled guides without recommendations. Individual guide assets or steps can still need a network connection.

The plugin caches eligible public catalogs in browser memory for five minutes. If the first catalog request fails, Explore hides public guides, bundled copies, and curated paths, and shows Retry. If a refresh fails, Explore silently keeps the last valid public catalog. It does not substitute the unfiltered public catalog. Bundled copies and curated paths cannot restore guides absent from the eligible catalog.

For the controls, refer to [Administrator reference](../administrators-reference/).

## How interactive actions work

Guides render inside Grafana and interact with the page you are viewing. They can include explanations, images, code, questions, interactive steps, and hands-on challenges.

- **Show me** highlights the relevant part of the interface.
- **Do it** performs the described action, such as clicking a button, filling a field, or navigating.
- **Guided steps** wait for you to perform actions yourself.
- **Challenges and quizzes** let you practice and check your understanding.

Actions use your existing Grafana session and permissions. A guide does not grant access to a data source, dashboard, or administrative action that you cannot otherwise use. Review steps before running them: actions can change resources in your Grafana instance.

A step can check prerequisites such as the current page, a required data source, or a visible control. If a prerequisite is missing, the guide explains what is needed. Some failures offer **Fix this** to help recover. Where enabled and available, Grafana Assistant can suggest a repair for a missing target; accepting a suggestion changes the current session's guide, not the published source.

## What recommendation requests contain

The recommendation service receives a selected set of context, rather than the complete page or dashboard:

| Context                                        | Purpose                                                                                           |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Current page path and contextual tags          | Identify the Grafana feature and activity.                                                        |
| Data source types                              | Suggest relevant data source content.                                                             |
| Grafana role, platform, and interface language | Select suitable recommendations.                                                                  |
| User identifier and email                      | Use hashed values in Grafana Cloud and generic values on self-managed Grafana.                    |
| Instance source                                | Identify the Grafana Cloud hostname; self-managed instances generally use a generic source value. |

Dashboard metadata is processed locally and is not included as dashboard content in the recommendation request. The request sends data source types, not data source credentials or query results.

The [Terms and conditions](../terms-and-conditions/) page reproduces the recommendation data usage notice shown in Grafana. An administrator can stop context-aware requests on the **Recommendations** tab.

## Where custom guides are stored

The block editor keeps a working copy in the browser. Saving a draft or publishing a guide writes to guide storage, the Interactive learning App Platform backend. The editor sends the save to the plugin's route in the Grafana API server, and the plugin writes it as an `InteractiveGuide` resource in the current Grafana organization, using the signed-in user's permissions. Saving needs permission to write guides, which the Editor role includes.

Guide storage is available on Grafana Cloud without setup. On self-managed Grafana, an administrator must enable guide storage on a supported Grafana and plugin version. Refer to [Set up guide storage](../administrators-reference/#set-up-guide-storage).

| Guide state        | Who can use it                                                                                                |
| ------------------ | ------------------------------------------------------------------------------------------------------------- |
| Local working copy | The author in that browser. Download a copy to protect against cleared browser storage.                       |
| Saved draft        | Authors with the required access can load it from the guide library. It is absent from the published catalog. |
| Published guide    | Users in the same Grafana organization can open it from the custom guide catalog.                             |

Custom guides are scoped to their Grafana organization. Publishing a guide does not publish it on Grafana's public documentation site or copy it to other stacks. To move a guide, download its JSON and import it on the destination instance.

For procedures and storage limitations, refer to the [Block editor guide](../block-editor/).

## Learning progress and display preferences

The plugin tracks step progress, guide completion, and learning-path milestones. **My learning** brings together learning paths, completed content, and earned badges. Paths can offer alternative tracks and a sequence of milestones.

Progress, including finished steps in an unfinished guide, is written to the browser first and then to Grafana user storage. It syncs to another browser when you sign in as the same user. If user storage isn't available, progress stays in the browser. Open tabs, panel layout, and local guide drafts stay in the browser where you created them, so clearing browser storage removes them. Installations with the completion service can also save completion records on the server.

Closing the sidebar does not reset learning progress. The **Enable interactive learning** administrator setting also preserves existing progress when disabled. To repeat a guide from the beginning, select **More actions** > **Reset guide** next to the guide's title. This clears the guide's interactive steps.

Guides can appear in the sidebar, a floating panel, or full screen. The optional **Open in interactive window** feature uses a paired browser tab to control the original Grafana tab. It requires administrator enablement and explicit pairing.

## Optional services

### Sandbox terminals

Some guides use a temporary sandbox instead of your own infrastructure. Sandbox terminals require the separate Coda app plugin and its service configuration. Interactive learning provides the guide and terminal interface; Coda provides the sandbox. The terminal shows its remaining lifetime. Availability, templates, and permitted user roles depend on the instance configuration.

### Live sessions

Experimental live sessions let a presenter share guide actions with attendees. They require a signalling service to connect participants' browsers. Each attendee's guide actions run with that attendee's Grafana permissions.

### Grafana Assistant

Some guides offer customization or repair through Grafana Assistant. These controls depend on Assistant availability and the applicable settings. Reading guides and using their standard interactive actions does not require Assistant.
