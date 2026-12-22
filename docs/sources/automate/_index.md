---
title: Automate guides and connect AI agents
menuTitle: Automate and agents
description: Publish interactive guides from CI or scripts, manage guides with Terraform, and connect AI agents that find and write guides.
keywords:
  - API
  - Terraform
  - CI
  - MCP
  - AI agents
  - deep link
weight: 25
review_date: 2026-12-21
---

# Automate guides and connect AI agents

You don't have to use the block editor for every guide. This page covers the results you can get from outside the Grafana UI: from a script, a CI pipeline, Terraform, or an AI agent.

| Result                                                    | Section                                                                         | Status                         |
| --------------------------------------------------------- | ------------------------------------------------------------------------------- | ------------------------------ |
| Publish, update, or delete guides from CI or a script     | [Publish guides with the API](#publish-guides-with-the-api)                     | Grafana Cloud and self-managed |
| Keep guides in Terraform with the rest of your stack      | [Manage guides with Terraform](#manage-guides-with-terraform)                   | Grafana Cloud and self-managed |
| Send someone straight to a guide                          | [Link to a guide](#link-to-a-guide)                                             | Wherever the plugin runs       |
| Have an AI agent write and check a guide                  | [Author guides with an AI agent](#author-guides-with-an-ai-agent)               | Experimental                   |
| Let an AI agent find a guide, or get click-by-click steps | [Find guides and steps for an AI agent](#find-guides-and-steps-for-an-ai-agent) | Experimental                   |

## Publish guides with the API

Custom guides are stored as `InteractiveGuide` resources. The block editor uses the same API when you save or publish, so a guide written through the API looks the same as one made in the editor.

Use the API to publish guides from git on every merge, to import many guides at once, or to delete guides in bulk. To delete a single guide by hand, use **More actions** > **Library** in the [block editor](../block-editor/#the-guide-library).

**What you need:**

- Guide storage. Grafana Cloud has it without setup. Self-managed Grafana needs Grafana 13.3.0 or later, plugin 3.2.0 or later, and three feature toggles. Refer to [Set up guide storage](../administrators-reference/#set-up-guide-storage).
- A service account token. Reading needs the Viewer role. Creating, updating, and deleting need the Editor role.
- The namespace. The `/api/frontend/settings` endpoint returns it as `namespace`. On Grafana Cloud it's `stacks-<STACK_ID>`. On self-managed Grafana it's `default` for the main organization and `org-<ORG_ID>` for other organizations.

**Endpoint:**

```text
<GRAFANA_URL>/apis/pathfinderbackend.ext.grafana.app/v1alpha1/namespaces/<NAMESPACE>/interactiveguides
```

| Operation | Method   | Path                           |
| --------- | -------- | ------------------------------ |
| List      | `GET`    | `.../interactiveguides`        |
| Create    | `POST`   | `.../interactiveguides`        |
| Get       | `GET`    | `.../interactiveguides/<NAME>` |
| Update    | `PUT`    | `.../interactiveguides/<NAME>` |
| Delete    | `DELETE` | `.../interactiveguides/<NAME>` |

An update must include the guide's current `metadata.resourceVersion`, which a `GET` request returns.

Send the token in an `Authorization: Bearer <TOKEN>` header. A `401` response means Grafana rejected the token. A `403` response means the token's role is too low.

`<NAME>` is a slug made from the guide ID: lowercase, with every character outside `a-z`, `0-9`, and `-` replaced by `-`, repeated `-` collapsed to one, and leading or trailing `-` removed. Use the same rule if a guide from the API should replace one saved in the editor.

The repository includes [`upsert-guide.sh`](https://github.com/grafana/grafana-pathfinder-app/blob/main/scripts/upsert-guide.sh), which creates or updates a guide from a JSON file. It finds the namespace, fills in missing fields, and chooses between create and update for you. The script connects over HTTPS only. For the full resource shape and error codes, refer to the [guide import API reference](https://github.com/grafana/grafana-pathfinder-app/blob/main/docs/developer/EXTERNAL_API.md).

**Check that it worked:** a `GET` request for `<NAME>` returns the guide. A published guide also appears in the custom guide catalog in the sidebar.

### Check guide files in CI

The `pathfinder-cli validate` command checks guide JSON files without a Grafana instance. Run it before you publish:

```bash
docker run --rm --platform linux/amd64 -v "$PWD:/guides" ghcr.io/grafana/pathfinder-cli:latest validate /guides/intro-to-loki.json
```

The command exits with an error if a guide isn't valid.

## Manage guides with Terraform

The Grafana Terraform provider's `grafana_apps_generic_resource` resource can manage `InteractiveGuide` resources on Grafana Cloud, and on self-managed Grafana with [guide storage set up](../administrators-reference/#set-up-guide-storage). Use version 4.46 or later of the provider, and a service account token with the Editor role.

Keep the guide JSON in a file. This is the same JSON that **More actions** > **Download JSON** produces in the block editor, plus a `status` field set to `draft` or `published`. Terraform adds no defaults, so set `id`, `title`, `schemaVersion`, and `status` yourself. A guide without `status` set to `published` stays out of the sidebar's **Custom guides** list.

```hcl
resource "grafana_apps_generic_resource" "intro_to_loki" {
  manifest = {
    apiVersion = "pathfinderbackend.ext.grafana.app/v1alpha1"
    kind       = "InteractiveGuide"
    metadata = {
      name = "intro-to-loki"
    }
    spec = jsondecode(file("${path.module}/intro-to-loki.json"))
  }
}
```

Don't set `metadata.namespace`. The provider finds the namespace from your Grafana instance.

**Check that it worked:** `terraform apply` reports the resource as added. A second `terraform plan` reports no changes. If `apply` rejects a block field, or the plan keeps showing the same change, the guide uses a field that guide storage doesn't keep. Remove that field from the JSON.

For a complete example, refer to [Provisioning guides with Terraform](https://github.com/grafana/grafana-pathfinder-app/blob/main/docs/developer/TERRAFORM.md).

## Link to a guide

A link can open a guide in the sidebar of a specific Grafana instance. Use links in onboarding emails, runbooks, dashboards, or replies from an AI agent.

| Guide                               | Link path                                                      |
| ----------------------------------- | -------------------------------------------------------------- |
| A custom guide in your organization | `/a/grafana-pathfinder-app?doc=api%3A<NAME>`                   |
| A guide from the public catalog     | `/a/grafana-pathfinder-app?doc=<URL-ENCODED CONTENT.JSON URL>` |

Add the path to your Grafana address, for example `https://<STACK>.grafana.net/a/grafana-pathfinder-app?doc=api%3Aintro-to-loki`. To choose where the guide opens, add `&panelMode=` with one of these values:

| Value        | Where the guide opens                                 |
| ------------ | ----------------------------------------------------- |
| `sidebar`    | The sidebar on the right of the page.                 |
| `floating`   | A floating panel that the reader can move and resize. |
| `fullscreen` | The full-screen view.                                 |

Without `panelMode`, the guide opens in the layout the reader last chose, or in the sidebar if they never chose one. The layout you set stays the reader's layout in that browser until they change it.

For a public guide, use the link that the [agent tools](#find-guides-and-steps-for-an-ai-agent) return instead of building it yourself, because learning paths need extra parameters.

To open a kiosk with a catalog of guides instead, refer to [Open a kiosk from a link](../administrators-reference/#open-a-kiosk-from-a-link).

**Check that it worked:** the link opens the guide in the layout you chose. The person who opens it needs access to the guide's organization.

## Author guides with an AI agent

{{< admonition type="caution" >}}
The authoring MCP server is experimental. Its tools, their names, and their responses can change between releases.
{{< /admonition >}}

The `pathfinder-cli` image includes a Model Context Protocol (MCP) server. An MCP client, such as Cursor or Claude Desktop, can use it to write a guide through tool calls and check it against the guide schema. The server doesn't connect to Grafana and holds no credentials. It returns the validated guide, ready for the API, and a local export you can save as a file. Your agent then publishes the guide itself, for example with the [API](#publish-guides-with-the-api).

**What you need:** Docker and an MCP client that can start a local server. The image is built for `linux/amd64` only. On an ARM computer, such as a Mac with Apple silicon, add `--platform linux/amd64` after `docker run`, or as two more `args` after `"run"`.

Add the server to your MCP client's configuration:

```json
{
  "mcpServers": {
    "interactive-learning": {
      "command": "docker",
      "args": ["run", "--rm", "-i", "ghcr.io/grafana/pathfinder-cli:latest", "mcp"]
    }
  }
}
```

Then tell your agent what the guide should teach. The agent starts with the `pathfinder_authoring_start` tool, which explains the rest of the workflow, including how to check the finished guide.

**Check that it worked:** the server's final check reports the guide as ready to publish.

The server can also run over HTTP with `mcp --transport http`. The HTTP server has no authentication: it doesn't check a password or token. It listens only on localhost by default, so add your own protection before you expose it to a network.

## Find guides and steps for an AI agent

{{< admonition type="caution" >}}
These tools are experimental. Their names and responses can change between releases.
{{< /admonition >}}

The same MCP server, and the `pathfinder-cli` command line, can search the public guide catalog. Agents can use them even when they aren't writing a guide. They can:

- Find guides and learning paths that match a question, or the Grafana page the user is on, with a link that opens each one.
- Get click-by-click steps for a Grafana task, such as creating an alert rule: which page, which control, and what value. This is the `pathfinder_find_steps` tool, or the `find-steps` command. Steps come only from guides that currently pass automated end-to-end tests.
- Build a link that opens a public guide. Only the MCP server does this, not the command line.

The searches cover the public catalog only. They don't search custom guides in your organization.

To try a guide search from the command line:

```bash
docker run --rm --platform linux/amd64 ghcr.io/grafana/pathfinder-cli:latest find-guides --queries "create alert rule"
```

**Check that it worked:** each result includes an `open:` link. Add it to your Grafana address, as described in [Link to a guide](#link-to-a-guide).

## Get the current list of tools and commands

This page describes what the tools can do, not every tool. The server and the command line describe themselves, so ask them for the current list instead of relying on a copy:

- **MCP tools:** your MCP client lists the server's tools and their descriptions when it connects. The descriptions are the reference for each tool's inputs.
- **Command options:** the `pathfinder_help` tool describes the options for each command that a tool runs.
- **Command line:** run `docker run --rm ghcr.io/grafana/pathfinder-cli:latest --help`, or add `--help` after any command.

For background on how the server works, refer to the [MCP server reference](https://github.com/grafana/grafana-pathfinder-app/blob/main/docs/developer/MCP_SERVER.md).
