---
title: Block editor
menuTitle: Block editor
description: Create interactive guides with the block editor in Grafana, record steps, save drafts, publish content for your organization, and import or export guide JSON.
weight: 20
review_date: 2026-11-26
keywords:
  - block editor
  - custom guide
  - authoring
  - interactive
---

# Block editor

The block editor is a visual authoring tool built into Interactive learning. You can use it to compose your own interactive guides without writing any JSON, save them as drafts, publish them to your Grafana organization, and update them as your processes change.

This page walks you through:

- [Who can use the block editor](#who-can-use-the-block-editor)
- [Open the block editor](#open-the-block-editor)
- [Anatomy of the editor](#anatomy-of-the-editor)
- [Create your first guide](#create-your-first-guide)
- [Copy a built-in guide](#copy-a-built-in-guide)
- [The block types](#the-block-types)
- [Record interactive steps](#record-interactive-steps)
- [Save, publish, and update](#save-publish-and-update)
- [Keep earlier versions](#keep-earlier-versions)
- [The guide library](#the-guide-library)
- [View modes](#view-modes)
- [The pop out button](#the-pop-out-button)
- [Troubleshooting](#troubleshooting)

## Who can use the block editor

The block editor is available to users with the Editor or Admin organization role, and to Grafana server administrators. Other Viewers cannot use **Create guide**. Published guides are visible to users in the same Grafana organization, regardless of role.

Saving and publishing use guide storage, the Interactive learning App Platform backend. Guide storage keeps each guide as an `InteractiveGuide` resource in the current Grafana organization. Grafana Cloud needs no setup. Self-managed Grafana, both open source and Enterprise, needs an administrator to turn it on. Refer to [Set up guide storage](../administrators-reference/#set-up-guide-storage).

The **Save** and **Publish** controls show when guide storage is available. Saving and publishing also need permission to write guides, which the Editor and Admin roles include. If you see a permission error, ask your administrator to check your guide-write access. Other authors with the required access can load saved guides from the library. When guide storage is unavailable, you can still author guides in this browser and transfer their JSON.

## Open the block editor

The block editor lives inside the Interactive learning sidebar.

1. Click the **Help** icon in the top navigation bar to open the Interactive learning sidebar.
1. Open **More options** (the three-dot menu) and select **Create guide**.

If **Create guide** is missing, check [who can use the block editor](#who-can-use-the-block-editor).

## Create your first guide with a lesson

The authoring lesson is off by default and appears only on stacks with the feature enabled. The editor remains available without it.

Authors can select **Create your first guide** in an empty sidebar editor. They can also open it from the Grafana home recommendation. This action opens only the bundled authoring lesson beside the current draft. Other guides cannot use this layout.

The lesson covers Markdown, recording, selector checks, show-only highlights, Preview, and draft storage. It does not publish the practice guide.

Move or resize the lesson window to see the editor controls. Opening the lesson does not replace the draft or saved tab workspace. Closing the lesson leaves the editor open. A page refresh closes the lesson window.

The normal **Pop out** action still moves the whole panel between surfaces.

## Anatomy of the editor

When you open the editor for a new guide, you see the empty canvas:

![Block editor with a new guide, Edit, Preview, and JSON views, the Save button, and Add block control.](/media/docs/pathfinder/2026-09-30/block-editor.jpg)

| Area                                 | What it does                                                                                                |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| Title                                | Name the guide. The editor generates an ID from its title; saved guides retain their identity when renamed. |
| Status badge                         | Shows whether the guide is a draft or published and whether it has local changes.                           |
| View mode toggle                     | Switch between **Edit**, **Preview**, and **JSON**.                                                         |
| **Save**, **Publish**, or **Update** | Save a draft or publish changes when guide storage is available.                                            |
| More actions                         | Open the menu described in [The More actions menu](#the-more-actions-menu).                                 |
| **Undo** and **Redo**                | Reverse or reapply changes during your editing session.                                                     |
| Add block                            | Open the palette to add content or interactive steps.                                                       |

### The More actions menu

Open **More actions** (the three-dot button in the header) for these items:

| Menu item                                | What it does                                                                                                         |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| **New guide**                            | Start an empty guide. The editor asks before it discards unsaved work.                                               |
| **Select blocks**                        | Turn on selection mode to delete or group several blocks. The item shows in **Edit** view when the guide has blocks. |
| **Library**                              | Load or delete a saved guide. Requires guide storage.                                                                |
| **Guide details**                        | Set the author and team. Requires guide storage.                                                                     |
| **Publish** or **Unpublish**             | Publish a guide that is not yet published, or return a published guide to draft. Requires guide storage.             |
| **Pop out** or **Dock**, **Full screen** | Change where the editor displays.                                                                                    |
| **Import**                               | Load guide JSON into the editor.                                                                                     |
| **Copy JSON**, **Download JSON**         | Copy the guide JSON to the clipboard or download it as a file.                                                       |
| **Create GitHub PR**                     | Prepare a contribution to Grafana’s public guide catalog.                                                            |
| **Take tour**                            | Walk through the editor controls.                                                                                    |

## Create your first guide

Create a guide with an introduction and an interactive step, then preview and publish it.

### 1. Name your guide

Click the title at the top and type a name. Press **Enter** or click away to confirm. You can rename a saved guide later without creating a separate guide.

### 2. Add your first block

Click **Add block** at the bottom of the editor. The block palette opens with the block types available on this instance:

Pick **Markdown** for a plain text introduction. Each block type opens its own form:

Fill in the content and click **Add block**. The form closes and your block appears in the canvas.

### 3. Add interactive steps

To teach a user how to do something in Grafana, add an **Interactive** block. The form has an **Action Type** dropdown and, for actions that target an element, a **Target selector** field with a built-in **Pick element** button:

Click **Pick element**, then click the Grafana element you want the guide to target. The editor fills in a selector, which identifies that element. Check the selector health badge, then click **Test** to highlight the match and confirm that it is the intended element.

For automated sequences, use a **Multistep** block (the system performs each step in order when the user clicks **Do it**). For sequences the user must perform themselves, use a **Guided** block (the system highlights each step and waits for the user to act). A guided block's step actions are narrower than a multistep's: `navigate` and `popout` aren't offered, because neither gives the reader anything to do.

To limit a step to some users, enter a condition in its **Requirements** field, such as `is-admin` or `has-role:editor`. The step stays blocked for users who don't meet it. If you mark the step as skippable, they can skip it.

HTML in a guide is sanitized before display. Scripts are removed, so you can't add your own JavaScript.

### 4. Group steps with sections

When you have several related steps, wrap them in a **Section** block. Sections give the user a single **Do section** button that runs the entire sequence and adds clear visual structure to your guide.

If you turn on **Add and start recording**, the editor immediately enters [recording mode](#record-interactive-steps) and captures every interaction you perform in Grafana as steps inside the new section.

### 5. Build out the guide

Keep adding blocks until your guide tells a complete story. The canvas shows each block in order with quick edit, duplicate, and delete buttons:

You can drag blocks by their handle to reorder them, or open **More actions** and use **Select blocks** to choose any root or nested block. The selection toolbar can delete one or more blocks in a single confirmed, undoable change; when at least two mergeable steps are selected, it also offers multistep or guided grouping.

### 6. Save and publish

Click **Save** to save a draft, then **Publish** when the guide is ready for readers. Refer to [Save, publish, and update](#save-publish-and-update) for details.

## Copy a built-in guide

If you have the Admin role, you can start from a single built-in guide instead of an empty one:

1. Open the guide in the sidebar.
1. Open **More options** (the three-dot menu at the top of the sidebar) and select **Edit as private guide**.
1. If the editor already holds a draft, select **Replace draft** to continue, or **Cancel** to keep your draft.

The copy opens in the block editor with a new ID. The built-in guide doesn't change. Save and publish the copy like any other guide.

The menu item isn't offered for learning journeys, learning paths, or guides published in your own organization. To change your own guides, use the [guide library](#the-guide-library).

## The block types

| Block       | Use it for                                                                                                                                                                                     |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Markdown    | Formatted text—headings, lists, code blocks, tables, links.                                                                                                                                    |
| Divider     | A visual separator between parts of your guide.                                                                                                                                                |
| Callout     | A labeled box that highlights a message.                                                                                                                                                       |
| Image       | An embedded image with optional dimensions.                                                                                                                                                    |
| Video       | A YouTube or Vimeo embed, or a native HTML5 video.                                                                                                                                             |
| Section     | A container that groups related steps and adds a **Do section** button.                                                                                                                        |
| Collapsible | A container that hides its content behind a toggle the user expands.                                                                                                                           |
| Conditional | Two branches of content—show one branch when conditions pass, the other when they fail. Conditions use the same syntax as requirements (for example, `has-datasource:prometheus`, `is-admin`). |
| Interactive | A single step with **Show me** and **Do it** buttons that highlight or perform an action in Grafana.                                                                                           |
| Multistep   | A sequence of actions that runs automatically when the user clicks **Do it**.                                                                                                                  |
| Guided      | A sequence the user performs themselves—the guide highlights each step and waits for the user to act.                                                                                          |
| Quiz        | A knowledge-check with single or multiple-choice answers.                                                                                                                                      |
| Input       | A prompt that collects a value from the user (text, checkbox, or data source picker) and stores it as a variable for later steps to reference.                                                 |
| Code block  | A code snippet with copy-to-clipboard and, in supported contexts, an **Insert** button that inserts the code into a supported Grafana code editor.                                             |
| Challenge   | A hands-on task the user has to solve, with progressive hints and a **Check my work** button that evaluates a success condition. Runs against the user's own Grafana or in a sandbox VM.       |
| Grot guide  | A choose-your-own-adventure decision tree where each screen offers options that branch to other screens.                                                                                       |
| Snippet     | A reference to a published snippet—the guide always renders the latest version of the snippet's content.                                                                                       |

The palette shows **Terminal** (a runnable shell command) and **Terminal connect** (a button that provisions a sandbox VM and opens a terminal panel) only when your administrator has configured the Coda integration. If those blocks are missing, ask your administrator to set up Coda. Refer to [Optional sandbox terminals and live sessions](../administrators-reference/#optional-sandbox-terminals-and-live-sessions). The **Challenge** block has no such requirement. It needs Coda only when it runs in sandbox VM mode.

## Record interactive steps

You don't have to write selectors by hand. Click **Add and start recording** on a section block, or **Record** on an empty multistep or guided block, to enter recording mode. A banner appears at the bottom of the screen and the editor watches what you do in Grafana:

- A click on a button is recorded as a `button` action.
- Typing in an input is recorded as a `formfill` action when you leave the field.
- Hold **Shift** while clicking to record a `hover` step instead of a click—handy for menus and rows that only show their actions on hover.
- Hold **Alt** while clicking to force a `formfill` capture on any element.

If you navigate away while recording, click **Return to start** in the banner to go back to the page where recording started. The button is unavailable when you're already on that page.

Click **Stop** in the banner when you're done. Each recorded action becomes a step inside the active block. You can then edit individual steps (drag to reorder, change action type, tweak target, add tooltips) just like manually created ones.

## Save, publish, and update

The editor saves your work in two places:

- **This browser**: Automatically saves your working copy in this browser. Clearing browser storage removes that copy, so download important work or save it to guide storage. The **Saved** or **Saving** indicator in the header reflects this browser copy.
- **Guide storage**: Saves drafts and published guides as `InteractiveGuide` resources in the current Grafana organization when guide storage is available. The status badge shows whether the guide is a draft or published.

### Lifecycle

| Current state              | Primary button | What it does                                                            |
| -------------------------- | -------------- | ----------------------------------------------------------------------- |
| Not saved                  | Save           | Saves to guide storage as a draft. Assigns a guide ID if one isn't set. |
| Draft, no changes          | Publish        | Makes the guide live in the Interactive learning sidebar for all users. |
| Draft, unsaved changes     | Save           | Saves your latest changes to the draft without publishing.              |
| Published, no changes      | Update         | Saves the guide while keeping it published.                             |
| Published, unsaved changes | Update         | Pushes your latest changes to the live guide.                           |

Open **More actions** for other available actions, such as **Publish** for a draft or **Unpublish** for a published guide. These items need guide storage.

### Edit a published guide

1. Open **More actions** > **Library** in the editor.
1. Click **Load** on the guide's card.
1. Make your changes—the badge changes to **Published (modified)**.
1. Click **Update** to push the changes live. Users see the new version on their next refresh.

### Author and team

When you save a guide that has no author, the editor attributes it to your Grafana name, or your login if you have no name. A notice shows the name it used and why. Select **Change author** to edit it, or dismiss the notice. Saving never waits on it.

To set the author or a team yourself, open **More actions** > **Guide details**. The name and team you enter are written the next time you save or publish, and the editor shows them as unsaved changes until then. Clear the name to go back to the default. A guide that already has an author keeps it, unless that author is a placeholder name such as `pathfinder-mcp`, which your name replaces.

### If the saved copy is deleted

If someone deletes the saved copy of the guide you have open, for example from the library, the editor keeps your local draft and shows a notice. The primary button then reads **Save as new**. Select it to save the draft to guide storage as a new guide.

### Unpublish

Open **More actions** and select **Unpublish**. The guide returns to draft status and is removed from the published catalog. It stays in guide storage so you can publish it again. Readers might need to refresh to see the updated catalog.

### Keep earlier versions

The block editor has no version history, and you can't roll a guide back to an earlier saved version. **Undo** and **Redo** cover only the current editing session.

To keep versions yourself, select **More actions** > **Download JSON** before you change a guide, or keep the guide in git and [publish it with the API](../automate/#publish-guides-with-the-api).

## The guide library

Open **More actions** > **Library** to see the drafts and published guides saved in guide storage for the current Grafana organization. The library needs guide storage.

![Editor More actions menu with Library, Publish, display options, Import, and Download JSON.](/media/docs/pathfinder/2026-09-30/editor-actions.jpg)

The menu item appears when guide storage is available. It is hidden once guide storage confirms there are no saved guides. From the library you can:

- **Search** by title, description, category, or resource name, and filter by status, format, or topic. The filters reset each time you open the library.
- **Load** a guide into the editor for editing. Loading can fail if the stored copy was deleted or is invalid. Use **Refresh** to update the list.
- **Delete** a guide permanently. Refer to [Delete a guide](#delete-a-guide).
- **Refresh** the list to pick up changes made by other authors.

Drafts appear only in the library, not in the Interactive learning sidebar. A draft isn't private, though: anyone in the organization who has a link to it can open it.

### Delete a guide

You can delete a draft or a published guide in either of these ways:

- **One guide at a time:** open **More actions** > **Library**, select **Delete** next to the guide, and confirm.
- **Many guides, or from a script:** send `DELETE` requests to the [guide API](../automate/#publish-guides-with-the-api).

You can't undo a deletion. If you delete the guide you have open, the editor keeps your local draft.

## View modes

The view mode toggle in the header switches between three views of the same guide.

### Edit

The default authoring view. The block palette and per-block edit/delete buttons are all available.

### Preview

A preview of how the guide looks to readers. Use it to check formatting, conditional branches, and overall flow before you publish.

### JSON

The guide in JSON format. You can edit it directly or paste in a guide someone shared with you.

Fix invalid JSON or validation errors before returning to **Edit**. Avoid starting a new guide with a heading that repeats the guide title. Existing guides with a duplicate opening heading can still return to the visual editor so you can repair them.

Guided blocks do not support `navigate` or `popout` actions. If you import an older guide that includes them, change those steps in **Edit** mode before exporting the guide or opening a pull request.

## The pop out button

Open **More actions** > **Pop out** to move the editor into a floating window. Drag or resize the window while recording steps or comparing your guide with Grafana. Select **Dock** to return it to the sidebar. **Pop out** is not offered when the browser window is narrower than 480 pixels or shorter than 600 pixels, unless another app is using the sidebar.

Select **More actions** > **Full screen** for a larger authoring workspace. Use the back control to leave full screen.

You can also add an interactive `popout` action to move the reader's guide between the sidebar and a floating window during a guide.

## Troubleshooting

### Create guide is missing

Check [who can use the block editor](#who-can-use-the-block-editor). If you lack access, ask an administrator to update your role.

### Selector health badge is yellow or red

The badge measures how stable the selector is likely to be across Grafana versions. Yellow usually means the selector is too generic (matches several elements). Red typically means it depends on auto-generated CSS class names that are likely to change. Use **Pick element** again, or click **Show alternatives** in the form to see other candidates with their stability scores.

### A guide step cannot find a field on self-managed Grafana

Check whether the guide uses a Cloud-only feature and whether the field is available on your page with your permissions. For an internal guide, open the target page on your own instance and use **Pick element**, then **Test**, to confirm the match. You can also [record the steps](#record-interactive-steps) as you perform them. You can author and test these steps while your administrator sets up guide storage.

### Recording captured the wrong step

Stop recording, edit or delete the unwanted step from the canvas, and start a new recording. Steps captured during recording are otherwise identical to manually created ones, so any post-recording cleanup happens in the same forms.

### Save and publish controls are missing

If you see **Save** on a new guide, select it to save a draft. **Publish** becomes the primary button once the draft is saved and has no pending edits. Publishing shares this guide with your Grafana organization.

If neither control appears, check guide storage, the Interactive learning App Platform backend. On Grafana Cloud, Grafana manages guide storage. If you can open the editor but see no save controls after a reload, contact Grafana Cloud Support.

On self-managed Grafana 13.2.x or earlier, you need to upgrade Grafana to publish guides. On 13.3.0 or later, ask your administrator to check the plugin version, feature toggles, and backend health. Refer to [Set up guide storage](../administrators-reference/#set-up-guide-storage).

Until guide storage is available, the editor saves your working copy in this browser. Use **More actions** > **Download JSON** to keep a separate copy. To bring it into another editor, use **More actions** > **Import**.

If **Save** appears but reports a permission error, ask your Grafana administrator to check your guide-write access. For another error, keep a JSON copy and share the error message with your administrator. A browser auto-save does not mean that the draft or published guide was updated in guide storage.

### My guide doesn't appear in the Interactive learning sidebar after publishing

Refresh the page. The Interactive learning sidebar reads the list of published custom guides on load.

## Import markdown

To reuse existing CommonMark text, select **More actions** > **Import markdown**, then paste the text or select **Choose file** to load a `.md` file. Each heading starts a new markdown block, and the blocks are added after your existing content. Nothing in the current guide is replaced. The option is available in the edit and preview views. In JSON view, switch back to edit view first.

Before inserting, the editor warns you about content that does not import cleanly, such as front matter, raw HTML, tables, task lists, images, Hugo shortcodes, footnotes, and reference-style links that span several blocks. Select **Import anyway** to continue or **Cancel** to leave the guide unchanged. The import does not fetch URLs or convert text into interactive blocks.

## Share or move a guide

To share an internal guide, select **Publish**. The published guide stays within the current Grafana organization on this instance.

To make a guide available to every Grafana user, contribute it to the public catalog. Select **More actions** > **Create GitHub PR** and follow the [contribution instructions for grafana/interactive-tutorials](https://github.com/grafana/interactive-tutorials/blob/main/CONTRIBUTING.md). The pull request and its contents are public as soon as you submit it. The guide joins the catalog after Grafana reviews and merges it.

To use a guide on another stack, or to move work between browsers when guide storage is unavailable, select **More actions** > **Download JSON**, then open the editor on the destination stack and select **More actions** > **Import**. Check selectors, data source names, and links in the destination Grafana before publishing.

For advanced authoring details, refer to the repository references for [interactive actions](https://github.com/grafana/grafana-pathfinder-app/blob/main/docs/developer/interactive-examples/interactive-types.md), [JSON guide format](https://github.com/grafana/grafana-pathfinder-app/blob/main/docs/developer/interactive-examples/json-guide-format.md), and [selectors](https://github.com/grafana/grafana-pathfinder-app/blob/main/docs/developer/interactive-examples/selectors-reference.md).
