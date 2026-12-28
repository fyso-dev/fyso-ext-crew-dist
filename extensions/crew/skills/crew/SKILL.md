---
name: crew
description: Check the project's Crew task flows and start a saved flow when a person asks for work to be developed, reviewed and tested.
---

# Crew

Crew runs a task through stages (by default development, review and QA), each done by its own agent.
You have two tools from the `crew` MCP server.

## `crew_flows`

Read this first: the saved flows, their stages and roles, and the runs with their status, stage and
reason. Pass `task` to look at one task. Use it to answer "how is it going?". Report only what it
returns. A `completed` run is not a merge, a release or a closed issue.

## `crew_start_flow`

Starts a saved flow. Use it only when a person in this conversation asks for that work to start.

- `flow`: a name that `crew_flows` listed (usually `delivery`).
- `task`: a short key such as `app-42`. Each key runs once; check `crew_flows` before starting.
- `prompt`: what to do and how to know it is done, in at most 1800 bytes. Never include
  credentials, tokens or personal data.
- `model`: optional; leave it out unless the person names one.

The project accepts at most 3 unfinished flows started by outside agents. If a start is refused,
report the reason and do not retry it under another task key.

## People decide approvals

You cannot approve, reject, retry or stop anything, and there is no tool for it. People decide
approvals and retries in the Crew page or in their own terminal. When a run waits or is blocked, say
so, give its reason and point the person to the Crew tile in the panel. Never describe an approval as
given.
