# Crew for Fyso

Crew runs a task through development, independent review and QA on your project's Dagu. Each stage uses a separate Claude Code session.

## Requirements

Use a new Git-backed Fyso project with the official extension catalog, department templates and a running project stack. Fyso Desktop includes Dagu `2.25.2`. The host needs Node.js 22 or later, Copier 9.19.1 or later and Claude Code on `PATH`, signed in under the account running Fyso. Use HTTPS, `localhost` or a `.localhost` domain.

Crew supports macOS and Linux. This beta was tested on macOS. Native Windows is unsupported.

## Install from the panel

1. Sign in as the project administrator. Open **Apps → Extensions**, refresh **Catalog**, find **Crew** and choose **Install**.
2. Open **Agents → Add department → Crew**. Choose **Review and apply** and confirm one department and three agents.
3. Open **Apps → Open → Crew**. In **Flows** (*Flujos*), look for `delivery` with three stages. The saved roles sync automatically. The built-in `tool-maker` role is separate.

## Start and follow a task

Enable the `crew` skill on a trusted project agent and ask it to start `delivery` with a new task key, a goal and acceptance criteria. A project MCP client can also call `crew_flows`, then `crew_start_flow` with `flow`, `task` and `prompt`.

Follow progress in **Flows**. Open the task and select **QA** to read the evidence. Each summary reflects its own stage. A completed flow leaves task closure, merging and release to you.

## Access and permissions

Only the project administrator has access by default. Grant Crew access only to people you trust with shell access. The operator chat can run commands as the host account.

Stage commands and browser approvals start disabled. Running tests requires an explicit command prefix in `crew_agent_commands`. Even a test can execute arbitrary project code with the host account's privileges. Check the active policy with `mise run crew:doctor`. Keep browser approvals disabled unless you trust every process sharing that account.

To list pending actions without approving them, run these commands in a terminal at the project root.

```sh
crew=".data/ext/crew/$(node -p 'require("./extensions/crew/vendor/crew.json").sha256')/crew.mjs"
node "$crew" actions list
```

## Versions

The `v0.1.0` tag identifies the Fyso extension. It bundles Crew runtime `0.5.2`. The public package edits documentation only. The commit in [the runtime manifest](extensions/crew/vendor/crew.json) identifies the source revision, and the SHA-256 identifies the exact bundled archive.

## v0.1.1

Open **Primeros pasos** from the Crew sidebar or an empty **Sesiones** view. The guide shows where to enable the skill, how to prepare a first request from an idea or ticket, what repository details to include, and where to check the resulting flow. Existing Fyso projects can update Crew under **Apps → Extensiones**.
