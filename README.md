# pi-flow

`/flow <task>` for the [pi coding agent](https://github.com/earendil-works/pi): the main session becomes an orchestrator that runs a fixed workflow of subagents, each in its own multiplexer pane, with a live sidebar.

```
scout (haiku) → [designer (opus), only for UI work] → brief → builder(s) (opus or sonnet) → reviewer (opus) ⟲ fixes → commit (haiku)
```

The order is enforced by the extension, not just asked in a prompt: no builder before the scout (and, when used, the designer) has finished, no review while builders run, no commit without `VERDICT: APPROVED`, and after 3 rejected review rounds the flow stops and asks you. The orchestrator cannot edit files itself.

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
/flow <task>      start a flow and open the sidebar
/flow stop        end the flow and close the sidebar
/flow continue    allow 3 more review rounds after the flow blocked
/flow sidebar     reopen the sidebar
```

Without an active flow the extension is dormant: it registers `/flow` and nothing else, no tools, widgets or context.

The sidebar shows the phase, review rounds, every agent with model, time, tokens and cost, the orchestrator's own usage, the total, and which gates have passed.

## Agents

| Agent | Model | Role |
|---|---|---|
| `flow-scout` | claude-haiku-5-5 | explores the codebase, changes nothing |
| `flow-designer` | claude-opus-5-5 | designs UI work, delivers a spec for the builder brief, changes nothing |
| `flow-builder-opus` | claude-opus-5-5 | implements a brief, complex work |
| `flow-builder-sonnet` | claude-sonnet-5-5 | implements a brief, simple work |
| `flow-reviewer` | claude-opus-5-5 | reviews the uncommitted diff, ends with a verdict |
| `flow-git` | claude-haiku-5-5 | creates the commit, no push |

## Limits

- Only tmux gets a fixed sidebar width (44 columns); other multiplexers keep their default split size.
- `/reload` or a new session ends a running flow.

## Test

```bash
npm test
```
