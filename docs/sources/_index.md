---
title: Interactive learning
description: Use Grafana Learn on the web or open interactive guides in Grafana. Find a guide, onboard your team, publish guides, or automate them with CI and AI agents.
keywords:
  - Grafana Learn
  - interactive learning
  - learn
  - help
  - Grafana Cloud
  - Grafana OSS
  - guides
  - tutorials
  - onboarding
  - automation
  - AI agents
weight: 1
cards:
  items:
    - title: Get started
      description: Open the sidebar in Grafana and follow your first guide.
      href: getting-started/
      height: 24
    - title: Block editor
      description: Author and publish your own interactive guides directly inside Grafana.
      href: block-editor/
      height: 24
    - title: Automate guides and connect AI agents
      description: Publish guides from CI or Terraform, link straight to a guide, and let AI agents find and author guides.
      href: automate/
      height: 24
    - title: Administrator reference
      description: Configure interactive learning, recommendations, and guide behavior for your organization.
      href: administrators-reference/
      height: 24
    - title: Architecture
      description: Understand content sources, permissions, data usage, and storage.
      href: architecture/
      height: 24
    - title: Terms and conditions
      description: Data usage notice for context-aware recommendations.
      href: terms-and-conditions/
      height: 24
    - title: Upgrade notes
      description: Important information about upgrading, including breaking changes.
      href: upgrade-notes/
      height: 24
  title_class: pt-0 lh-1
review_date: 2026-12-21
hero:
  description: Get help on the page you're using, follow an interactive guide, or create guides for your team.
  height: 110
  image: /media/docs/pathfinder/img_3.png?w=1920
  level: 1
  title: Interactive learning
  width: 110
---

{{< docs/hero-simple key="hero" >}}

---

[Grafana Learn](https://grafana.com/docs/learning-hub/) lets you read learning journeys on the web without signing in. To learn while you work in Grafana, select **Help** to open the sidebar. A guide can highlight a control with **Show me** or perform a step with **Do it**.

- **Grafana Cloud** users can [check availability](getting-started/#grafana-cloud) if **Help** opens the classic menu.
- **Self-managed Grafana** users can [install the plugin](getting-started/#self-managed-grafana). Search for **Interactive learning** in the plugin catalog.

## What you can do with interactive learning

### Learn Grafana on the page you're using

| Result                                                        | Where to start                                                                              | What you need                                                                                                   |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Get documentation and guides that match the page you're using | [Open a guide](getting-started/#open-a-guide)                                               | Recommendations send page context to a Grafana service. Refer to [Terms and conditions](terms-and-conditions/). |
| Find a control on the page without searching for it           | [Find a control with Show me](getting-started/#find-a-control-with-show-me)                 | Nothing extra.                                                                                                  |
| Have a guide do a step for you                                | [Run an action with Do it](getting-started/#run-an-action-with-do-it)                       | **Do it** uses your own permissions. It can't do anything you can't do yourself.                                |
| Resume a learning path or check your progress                 | [My learning](getting-started/#use-learning-paths-in-learn)                                 | Use the Grafana account and instance where you started.                                                         |
| Find more guides and learning paths                           | [Explore learning](getting-started/#use-learning-paths-in-learn)                            | Public catalog results depend on your organization's recommendation settings.                                   |
| Keep a guide open beside your work, floating, or full screen  | [Give a guide more space](getting-started/#give-a-guide-more-space)                         | Nothing extra.                                                                                                  |
| Recover when a step can't find its control                    | [If a step cannot run](getting-started/#if-a-step-cannot-run)                               | **Fix this** suggestions need Grafana Assistant. An administrator can turn them off.                            |
| Practice commands in a sandbox terminal                       | [Optional services](administrators-reference/#optional-sandbox-terminals-and-live-sessions) | The separate Coda app plugin, set up by an administrator.                                                       |

### Run learning for a team or event

| Result                                                       | Where to start                                                                                               | What you need                                                                                  |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| Open the same guide for everyone, for onboarding or demos    | [Auto-launch a guide](administrators-reference/#auto-launch-a-guide)                                         | Administrator access. Takes one guide or documentation URL.                                    |
| Run a booth or workshop screen with a catalog of guides      | [Kiosk mode](administrators-reference/#kiosk-mode)                                                           | A kiosk catalog. A kiosk link works even when the kiosk setting is off.                        |
| Present a guide live to attendees                            | [Live sessions](administrators-reference/#optional-sandbox-terminals-and-live-sessions)                      | Experimental. Needs a configured signalling service.                                           |
| Open documentation links in the sidebar instead of a new tab | [Open documentation links in the sidebar](administrators-reference/#open-documentation-links-in-the-sidebar) | Administrator access. Experimental. The setting is **Intercept documentation links globally**. |
| Turn off recommendations or disable interactive learning     | [Administrator reference](administrators-reference/#disable-interactive-learning-in-grafana-cloud)           | Learning progress is kept.                                                                     |

### Write guides for your organization

| Result                                              | Where to start                                                     | What you need                                                                                                                    |
| --------------------------------------------------- | ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| Write a guide without JSON by recording your clicks | [Record interactive steps](block-editor/#record-interactive-steps) | Editor or Admin role.                                                                                                            |
| Publish a guide to everyone in your organization    | [Save, publish, and update](block-editor/#save-publish-and-update) | Guide storage. Grafana Cloud needs no setup. Self-managed Grafana needs [setup](administrators-reference/#set-up-guide-storage). |
| Turn existing Markdown into a guide                 | [Import markdown](block-editor/#import-markdown)                   | Editor or Admin role.                                                                                                            |
| Move a guide to another stack, or share it publicly | [Share or move a guide](block-editor/#share-or-move-a-guide)       | Public contributions go through a GitHub pull request.                                                                           |

### Automate guides and connect AI agents

| Result                                                           | Where to start                                                                           | What you need                                                             |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Publish guides from CI or a script                               | [Publish guides with the API](automate/#publish-guides-with-the-api)                     | Guide storage and a service account token with the Editor role.           |
| Manage guides with Terraform                                     | [Manage guides with Terraform](automate/#manage-guides-with-terraform)                   | The Grafana Terraform provider.                                           |
| Send someone straight to a guide                                 | [Link to a guide](automate/#link-to-a-guide)                                             | The guide's ID.                                                           |
| Have an AI agent write and check a guide                         | [Author guides with an AI agent](automate/#author-guides-with-an-ai-agent)               | An MCP client and Docker. Experimental.                                   |
| Let an AI agent find a guide, or tested steps for a Grafana task | [Find guides and steps for an AI agent](automate/#find-guides-and-steps-for-an-ai-agent) | An MCP client and Docker. Searches the public catalog only. Experimental. |

## What interactive learning doesn't do

- It doesn't give anyone more permissions. **Do it** acts as the signed-in user.
- It doesn't share custom guides between stacks or organizations. A guide published in one organization isn't visible anywhere else.
- It doesn't publish your custom guides to the public documentation site.
- It doesn't run on Grafana versions before 13.3.0.

## Check that it worked

| You did this                        | Check this                                                                                         |
| ----------------------------------- | -------------------------------------------------------------------------------------------------- |
| Installed or enabled the plugin     | **Help** in the top bar opens the sidebar with **My learning**.                                    |
| Set up guide storage                | The block editor shows save controls, and a saved draft appears in **More actions** > **Library**. |
| Published a guide                   | The guide appears in the custom guide catalog in the sidebar.                                      |
| Published with the API or Terraform | A `GET` request for the guide returns it, and a link to the guide opens it.                        |

## Availability

The **Interactive learning** plugin is in public preview for Grafana Cloud and self-managed Grafana. Availability depends on the instance configuration and Cloud rollout. The current plugin requires Grafana 13.3.0 or later.

To follow your first guide, refer to [Get started](getting-started/).

## Explore next steps

{{< card-grid key="cards" type="simple" >}}
