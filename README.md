# Company Workbench for DSH

Company Workbench is a Windows plugin for DeepSeek Harness (DSH) Desktop. It adds an organization workspace for assigning tasks, configuring employees and models, and reviewing conversations, meetings, and model usage. A local Node.js service runs at `http://127.0.0.1:3847` and DSH displays the workspace in its sidebar.

## Origins and design references / 项目来源与参考

- **Genesis AI Studio and Quorum.** Company grew out of Genesis AI Studio, a local client originally built around a Quorum organization. The organization roles, reporting relationships, and organization-state format carry over. The current release runs the task engine and SQLite graph locally, with compatibility for legacy `QUORUM.md` model bindings. [Original project README](https://github.com/allm999/dsh-company/blob/0c497c5/README.md)
- **ATX Workbench.** ATX informed the organization navigation, task-session layout, and execution timeline. Its task workflow also inspired the planner–worker loop. See [the workbench UI](studio.html) and [the task engine](engine.mjs).
- **ARTEX graph model.** The local goal graph draws on the `exploration_nodes` data model. Company applies that structure to its own goals, tasks, and execution records. See [the SQLite graph implementation](graph.mjs).
- **DeepSeek Harness (DSH).** DSH Desktop provides the plugin host and sidebar integration. The DSH CLI also serves as the default local execution backend. See [the plugin manifest](package.json), [sidebar integration](client.js), and [harness launcher](harness.mjs).

## Features

| Workspace | What you can do |
| --- | --- |
| Organization | Review the goal tree, task board, and organization status. |
| Employees | Edit roles and reporting relationships, bind model profiles, and view assigned tasks. |
| Tasks and task sessions | Create and filter tasks, switch between task conversations, and inspect execution progress. |
| Independent chat | Switch between available execution backends, API models, or employees. Attach text files and revisit conversations. |
| Meetings and handoffs | Hold discussions between employees with usable model bindings and review handoff records. |
| Usage | Review model calls and filter usage by task or meeting. |

## Install in DSH Desktop

1. Install DSH Desktop and Node.js 22.19 or later.
2. Download `dsh-company.zip` from [Releases](https://github.com/allm999/dsh-company/releases) and extract it under `%USERPROFILE%\.dsh\plugins`. If you use a custom `DSH_HOME`, extract it under that directory's `plugins` instead.
3. Run `npm ci` inside the extracted `dsh-company` directory.
4. Register `dsh-company` as a local package in your active DSH Desktop profile. For a pnpm-based profile, add a dependency named `dsh-company` to its `package.json` using `"link:../../plugins/dsh-company"` when the profile is at `<DSH_HOME>/profiles/desktop`. Run `pnpm install` in that profile directory to resolve the link.
5. Add this entry to the active profile's `cordis.patch.yml`, restart DSH Desktop, and open **Company Workbench** in the sidebar.

```yaml
- insert:
    - id: dsh-company
      name: dsh-company
      config:
        enabled: true
```

If DSH Desktop cannot find `node` on its PATH, set `config.node` to the absolute path of `node.exe`. The default execution backend uses DSH's `headless` profile under `DSH_HOME` (default `%USERPROFILE%\.dsh`). If your DSH CLI is installed outside the standard Windows npm directory, set `DSH_BIN` to its `lib/bin.js` before starting DSH Desktop.

For a browser preview, run `npm start` from the plugin directory and open `http://127.0.0.1:3847/#organization`. Add your API profiles in **Settings**. Local DSH execution requires a configured DeepSeek API profile. The default local data directory is `%LOCALAPPDATA%\GenesisAIStudio\codex`.

## Screenshots

The screenshots show the standalone workbench with a clean local data directory.

### Organization overview

![Organization overview with goal tree and task board](docs/images/overview.png)

### Employee configuration

![Employee list with roles and model bindings](docs/images/employees.png)

### Task workspace

![Task list with status and assignee filters](docs/images/tasks.png)

### Independent chat

![Independent chat with history, execution backend selector, and message composer](docs/images/chat.png)

### Employee meetings

![Employee meeting setup and meeting history](docs/images/meetings.png)
