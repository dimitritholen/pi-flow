> **Archived.** Built in November 2026 as a `/flow` command for the Pi coding agent: scout, builders, a review loop and a commit, each as a subagent in its own terminal pane, with the order enforced in code. No longer maintained.

# pi-flow

`/flow <task>` for the [pi coding agent](https://github.com/earendil-works/pi): the main session becomes an orchestrator that runs a fixed workflow of subagents, each in its own multiplexer pane, with a live sidebar.

```
scout (haiku) → [designer (opus), only for UI work] → brief → builder(s) (opus or sonnet) → [e2e (sonnet), only for user-facing work] → reviewer (opus) ⟲ fixes → commit (haiku)
```

The order is enforced by the extension, not just asked in a prompt: no builder before the scout (and, when used, the designer) has finished, no review while builders or the e2e test run, no building while the e2e test runs, no commit without `VERDICT: APPROVED`, and after 3 rejected review rounds the flow stops and asks you. The orchestrator cannot edit files itself.

## Install

Requires [pi-interactive-subagents](https://www.npmjs.com/package/@maplezzk/pi-interactive-subagents), which runs the subagents in panes:

```bash
pi install npm:@maplezzk/pi-interactive-subagents
pi install git:github.com/dimitritholen/pi-flow
```

Start pi inside a multiplexer (tmux, cmux, zellij, WezTerm or herdr), e.g. `tmux new -A -s pi pi`.

On start the extension copies its agent definitions (`agents/flow-*.md`) to `~/.pi/agent/agents/`, where pi-interactive-subagents looks for them. Change agents in this repo: local edits to those copies are overwritten on the next start.

## Use

```
/flow <task>      start a flow
/flow next        pick the next task from the project's tracker and run it, start to finish
/flow stop        end the flow and close the sidebar
/flow continue    allow 3 more review rounds after the flow blocked
/flow sidebar     open the full sidebar pane
/flow models      choose the model per agent
```

`/flow next` needs no extra tool. The orchestrator reads AGENTS.md and CLAUDE.md for where tasks live (a file such as `BACKLOG.md`, or a tracker like Linear or GitHub Issues that its tools reach) and stops if they name none. It takes the first open task in the order those files or the tracker set that it can finish without you. It skips `needs-user`, `needs-machine`, `parked`, `paid`, blocked and too-large tasks, and stops if none fits. It marks the task in progress where the tracker allows, branches from main and runs the flow with the task's text as the task. After the commit it follows the project's AGENTS.md or CLAUDE.md for the gate, push, PR and merge (where they say nothing, it stops at the commit). Then it records what was delivered on the task and closes it; a check it could not prove keeps the task open.

Without an active flow the extension is dormant: it registers `/flow` and nothing else, no tools, widgets or context.

While a flow runs, the footer shows its phase and a two-line widget under the editor lists the agents, gates and review rounds. The optional sidebar pane (`/flow sidebar`) shows the phase, review rounds, every agent with model, time, tokens and cost, the orchestrator's own usage, the total, and which gates have passed.

## /design

`/design <what to design> [output dir]` is a prompt template that ships with this package. It runs in your own session (not as a flow agent), so it can ask you up to 5 questions with defaults before it starts. It writes a design system as tokens, static HTML/CSS mockups with realistic data, and a spec to `design/` (or the directory you name), and touches nothing outside it. When a `design/` folder exists, `flow-designer` follows it as the agreed direction for feature work.

## MCP in subagents

pi-interactive-subagents starts every child with `--no-extensions`, which also turns off pi's built-in MCP and codemode. On start, pi-flow adds `extensions/child-mcp.ts` to that package's `subagentExtensions` (in `~/.pi/agent/extensions/pi-interactive-subagents/config.json`, other entries untouched). The shim loads MCP and codemode back into a child, but only when the child's tool list includes `codemode` or has no allowlist at all, so other children don't start every MCP server for nothing. `flow-scout`, `flow-e2e` and `flow-reviewer` have `codemode`. With it, the e2e tester drives native desktop apps through computer-use.

## Agents

| Agent | Default model | Role |
|---|---|---|
| `flow-scout` | claude-haiku-5-5 | explores the codebase, changes nothing |
| `flow-designer` | claude-opus-5-5 | designs UI work, delivers a spec for the builder brief, changes nothing |
| `flow-builder-opus` | claude-opus-5-5 | implements a brief, complex work |
| `flow-builder-sonnet` | claude-sonnet-5-5 | implements a brief, simple work |
| `flow-e2e` | claude-sonnet-5-5 | tests the built change end to end as personas through real scenarios, reports bugs and UX friction, changes nothing |
| `flow-reviewer` | claude-opus-5-5 | reviews the uncommitted diff, ends with a verdict |
| `flow-git` | claude-haiku-5-5 | creates the commit, no push |

### Choose the model per agent

Run `/flow models`: pick an agent, pick a model (or `default` to go back to the table above), and choose whether to save it globally or for this project. The list stays open until you press Esc, so you can set several agents in one go. The model list is the same one `/model` shows: your `enabledModels` when set, otherwise every model with configured auth, so providers mix freely.

The choice lands in pi's `settings.json`, globally (`~/.pi/agent/settings.json`) or per project (`.pi/settings.json`, which wins and only counts in a trusted project). You can also edit it by hand:

```json
"flow": {
  "agents": {
    "flow-reviewer": { "model": "openrouter/openai/gpt-6.1-sol" },
    "flow-builder-sonnet": { "model": "openrouter/z-ai/glm-5.3" }
  }
}
```

Agents you leave out keep the default above. The setting is read from disk at every spawn, so a change applies to the next agent, also in a running flow, without `/reload`. A resumed agent keeps the model it started with. The orchestrator runs on the session's own model.

## Limits

- Only tmux gets a fixed sidebar width (44 columns); other multiplexers keep their default split size.
- `/reload` or a new session ends a running flow.

## Test

```bash
npm test
```
