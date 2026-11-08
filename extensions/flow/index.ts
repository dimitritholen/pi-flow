// /flow <task>: scout → builder(s) → [e2e] → review loop → commit, orchestrated by the main session.
// Dormant until /flow runs: no tools, no widgets, and every hook returns at once without an active flow.
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type FlowState, gate, kindOf, MAX_ROUNDS, modelFor, newState, onResult, onStart, phaseOf, summaryOf, withChildExtension, withModel } from "./state.ts";

const here = dirname(fileURLToPath(import.meta.url));
// Same mux layer pi-interactive-subagents uses, so the sidebar lands in whatever multiplexer the subagents use.
const MUX = "pi-terminal-mux";

// pi-interactive-subagents only reads agent definitions from <agent dir>/agents, so the package keeps its
// flow-*.md copies there in sync. Edit the agents in the repo; a local edit is overwritten on the next start.
const agentsSrc = join(here, "../../agents");
const agentDir = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");

function syncAgents() {
  const src = agentsSrc;
  const dst = join(agentDir, "agents");
  mkdirSync(dst, { recursive: true });
  for (const f of readdirSync(src)) {
    if (!f.startsWith("flow-") || !f.endsWith(".md")) continue;
    const body = readFileSync(join(src, f), "utf8");
    const target = join(dst, f);
    if (!existsSync(target) || readFileSync(target, "utf8") !== body) writeFileSync(target, body);
  }
}

// Subagents start with --no-extensions, which also drops pi's built-in MCP. child-mcp.ts brings it back; it only
// loads in children when pi-interactive-subagents lists it in subagentExtensions, so keep it listed there.
const childMcp = join(here, "../child-mcp.ts");
function registerChildMcp() {
  const path = join(agentDir, "extensions", "pi-interactive-subagents", "config.json");
  // Parse first: a malformed config is left for its owner to report, never overwritten.
  const config = existsSync(path) ? JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, "")) : {};
  const next = withChildExtension(config, childMcp);
  if (!next) return;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(next, null, 2) + "\n");
}

/** Each flow agent with its frontmatter model, the default when settings name none. */
function agentDefaults(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of readdirSync(agentsSrc).sort()) {
    if (!f.startsWith("flow-") || !f.endsWith(".md")) continue;
    out[f.slice(0, -3)] = /^model:\s*(.+)$/m.exec(readFileSync(join(agentsSrc, f), "utf8"))?.[1].trim() ?? "session model";
  }
  return out;
}

type Scope = "project" | "global";
const settingsFile = (ctx: ExtensionContext, scope: Scope) =>
  scope === "global" ? join(agentDir, "settings.json") : join(ctx.cwd, ".pi", "settings.json");
const readSettings = (path: string): Record<string, any> =>
  existsSync(path) ? JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, "")) : {};
// Highest priority first. Project settings only count in a trusted project.
const scopes = (ctx: ExtensionContext): Scope[] => (ctx.isProjectTrusted() ? ["project", "global"] : ["global"]);

// Read from disk, not pi.getSettings(): that copy only refreshes on /reload, and /flow models edits the files.
function overrideOf(ctx: ExtensionContext, agent?: string): { model: string; scope: Scope } | undefined {
  for (const scope of scopes(ctx)) {
    let model: string | undefined;
    try { model = modelFor(readSettings(settingsFile(ctx, scope)), agent); } catch { continue; } // malformed file: pi reports it
    if (model) return { model, scope };
  }
}

async function configureModels(ctx: ExtensionContext) {
  if (!ctx.hasUI) return ctx.ui.notify("flow: /flow models needs the interactive UI.", "warning");
  const defaults = agentDefaults();
  const agents = Object.keys(defaults);
  for (;;) {
    const rows = agents.map((a) => {
      const o = overrideOf(ctx, a);
      return `${a.padEnd(20)} ${o ? `${o.model}  [${o.scope}]` : `${defaults[a]}  (default)`}`;
    });
    const row = await ctx.ui.select("flow: model per agent (Esc closes)", rows);
    if (!row) return;
    const agent = agents[rows.indexOf(row)];
    const usable = ctx.scopedModels.length ? ctx.scopedModels.map((s) => s.model) : ctx.modelRegistry.getAvailable();
    const reset = `default (${defaults[agent]})`;
    const model = await ctx.ui.select(`flow: model for ${agent}`, [reset, ...new Set(usable.map((m) => `${m.provider}/${m.id}`))]);
    if (!model) continue;
    const options = scopes(ctx);
    const scope = options.length > 1 ? (await ctx.ui.select("flow: save in", options)) as Scope | undefined : options[0];
    if (!scope) continue;
    const path = settingsFile(ctx, scope);
    try {
      // Parse first: a malformed settings file is reported, never overwritten.
      const next = withModel(readSettings(path), agent, model === reset ? undefined : model);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, JSON.stringify(next, null, 2) + "\n");
    } catch (err) {
      ctx.ui.notify(`flow: could not save ${path}: ${(err as Error).message}`, "error");
    }
  }
}

const orchestratorPrompt = (task: string) => `You are the orchestrator of a strict flow. You plan, brief, delegate and judge; you never implement.
Edits and writes from you are blocked, and the flow extension refuses subagent calls that are out of order and tells you why.

Task: ${task}

Steps (spawn every agent with the \`subagent\` tool and the given \`agent\` name; give each a short \`name\`):
1. Spawn \`flow-scout\` with the task. Wait for its result.
   Only when the task adds or changes user interface (screens, components, layout, interaction, visual style):
   spawn \`flow-designer\` with the task and the scout's findings, and wait for its design spec. Skip it otherwise.
2. Write one complete, self-contained brief per builder: goal, scope and non-goals, exact files and symbols,
   the conventions found, acceptance criteria, which tests to add or run, and the designer's spec in full when there
   is one. Subagents do not see this conversation,
   so everything they need goes into the brief. Use \`flow-builder-opus\` for complex or risky work and
   \`flow-builder-sonnet\` for simple, well-defined work; say in one line which you chose and why.
   Split into several builders only when the parts touch separate files.
3. When all builders have finished, and only when the task changes something a user can exercise end to end (a web or
   app flow, a CLI or terminal UI): spawn \`flow-e2e\` with a brief that names the application and how to start it or its
   URL, the personas (role, goals, tech savviness, device), the scenarios to cover with the change at the centre, and the
   environment, test accounts and tools you know of. Wait for its report. Skip it otherwise.
   Then spawn \`flow-reviewer\` with the brief(s), the design spec if any, the builders' reports, the e2e report if any and the
   instruction to review the uncommitted diff (\`git diff\`, \`git status\`).
4. On \`VERDICT: CHANGES\`: send the numbered issues back to the builder with \`subagent_resume\` (its session path),
   then resume the e2e tester if there was one, and resume or spawn the reviewer again. After ${MAX_ROUNDS} rejected rounds the flow blocks: stop and ask the user.
5. On \`VERDICT: APPROVED\`: spawn \`flow-git\` to create the commit.
6. Report done: what was built, the commit hash, and what was not checked.`;

// /flow next: the orchestrator picks the task itself from the project's own tracker and wraps the flow in the project's routine.
const nextTask = `the next task from this repository's tracker (pick it in step 0 below)`;
const nextPrompt = () => `${orchestratorPrompt(nextTask)}

Before step 1 and after step 6, do this yourself (you have the project's instruction files and tools;
the subagents do not see this conversation):
0. Pick the task. Read AGENTS.md and CLAUDE.md (this folder and its parents) for where tasks live: a file in the repo
   (e.g. BACKLOG.md), or a tracker such as Linear or GitHub Issues that your tools can reach. If they name none, or you
   cannot reach it, stop and say so. Take the order the instruction files or the tracker set (a written working order
   beats priority, priority beats age), and take the first open task you can finish without the user: skip tasks marked
   needs-user, needs-machine, parked or paid, blocked tasks, and tasks too big for one reviewable change (say so; do not
   split them yourself). If none fits, stop and say why. Otherwise state the pick in one line with its id, and mark it
   in progress where the tracker allows it. The task's text (goal, acceptance checks, notes and decisions recorded on
   it) and the conventions in the instruction files are the task for every brief you write below; name the project's
   skills and instruction files that apply in each brief.
   Create a branch for it from an up-to-date main branch, following the project's naming if it has one.
7. Finish the way the project's instruction files say: their verification gate, push, pull request and merge rules.
   Where they say nothing, stop after the commit. Then record on the task what was decided and delivered (files,
   symbols, commit and PR) and which acceptance checks were proved, and close it in the tracker. A check you could not
   prove stays open: note why and leave the task open instead of closing it.`;

export default function flow(pi: ExtensionAPI) {
  try { syncAgents(); } catch (err) { console.error(`pi-flow: could not install agent definitions: ${(err as Error).message}`); }
  try { registerChildMcp(); } catch (err) { console.error(`pi-flow: could not give subagents MCP: ${(err as Error).message}`); }
  let state: FlowState | undefined;
  let stateFile: string | undefined;
  let pane: string | undefined;
  let tmuxPane = false;
  // shortcut: only tmux gets a fixed sidebar width; other muxes keep their default split size.
  const fixWidth = () => {
    if (pane && tmuxPane) try { execFileSync("tmux", ["resize-pane", "-t", pane, "-x", "44"]); } catch { /* pane gone */ }
  };

  const save = (ctx?: ExtensionContext) => {
    if (!state || !stateFile) return;
    writeFileSync(stateFile + ".tmp", JSON.stringify({ ...state, phase: phaseOf(state) }));
    renameSync(stateFile + ".tmp", stateFile); // atomic swap; the sidebar never reads half a file
    ctx?.ui.setStatus("flow", `flow ▸ ${phaseOf(state)}`);
    ctx?.ui.setWidget("flow", summaryOf(state), { placement: "belowEditor" });
    fixWidth(); // subagent panes opening and closing next to it resize the sidebar
  };

  async function openSidebar(ctx: ExtensionContext) {
    if (!stateFile) return;
    try {
      const mux = await import(MUX);
      if (!mux.isMuxAvailable()) {
        ctx.ui.notify("flow: no multiplexer found, sidebar off (status stays under the editor).", "warning");
        return;
      }
      pane = mux.createSurfaceSplit("flow", "right");
      mux.sendCommand(pane, `node ${mux.shellEscape(join(here, "sidebar.mjs"))} ${mux.shellEscape(stateFile)}`);
      tmuxPane = mux.getMuxBackend() === "tmux";
      fixWidth();
    } catch (err) {
      ctx.ui.notify(`flow: sidebar failed: ${(err as Error).message}`, "warning");
    }
  }

  async function closeSidebar() {
    if (!pane) return;
    try { (await import(MUX)).closeSurface(pane); } catch { /* pane already gone */ }
    pane = undefined;
  }

  async function stop(ctx?: ExtensionContext) {
    await closeSidebar();
    if (stateFile) rmSync(stateFile, { force: true }); // also ends a sidebar we could not close
    state = stateFile = undefined;
    ctx?.ui.setStatus("flow", undefined);
    ctx?.ui.setWidget("flow", undefined);
  }

  pi.registerCommand("flow", {
    description: "Run a task through scout → builder → review → commit (also: next, stop, continue, sidebar, models)",
    handler: async (args, ctx) => {
      const arg = (args ?? "").trim();
      if (arg === "stop") return stop(ctx);
      if (arg === "models") return configureModels(ctx);
      if (arg === "sidebar") { await closeSidebar(); return openSidebar(ctx); }
      if (arg === "continue") {
        if (!state) return ctx.ui.notify("flow: no active flow.", "warning");
        state.maxRounds += MAX_ROUNDS;
        save(ctx);
        return pi.sendUserMessage(`The user allows ${MAX_ROUNDS} more review rounds. Continue the flow.`);
      }
      if (!arg) return ctx.ui.notify("Usage: /flow <task> | next | stop | continue | sidebar | models", "warning");
      if (state && !state.done) return ctx.ui.notify("flow: a flow is running; /flow stop first.", "warning");
      await stop();
      const dir = join(tmpdir(), "pi-flow");
      mkdirSync(dir, { recursive: true });
      stateFile = join(dir, `${process.pid}-${Date.now()}.json`);
      const next = arg === "next";
      state = newState(next ? "next task from the tracker" : arg, Date.now(), ctx.sessionManager.getSessionFile());
      save(ctx); // compact widget; the full sidebar pane is opt-in via /flow sidebar
      pi.sendUserMessage(next ? nextPrompt() : orchestratorPrompt(arg));
    },
  });

  pi.on("tool_call", async (event, ctx) => {
    if (!state || state.done) return;
    if (event.toolName === "edit" || event.toolName === "write")
      return { block: true, reason: "flow: the orchestrator does not edit files; put the change in a builder brief." };
    const input = event.input as { agent?: string; sessionPath?: string; model?: string };
    const kind =
      event.toolName === "subagent" ? kindOf(input.agent)
      : event.toolName === "subagent_resume" ? state.runs.find((r) => r.sessionFile === input.sessionPath)?.kind
      : undefined;
    const why = kind && gate(state, kind);
    if (why) return { block: true, reason: `flow: ${why}` };
    // The user's settings beat both the frontmatter default and whatever model the orchestrator passed.
    const model = event.toolName === "subagent" ? overrideOf(ctx, input.agent)?.model : undefined;
    if (model) input.model = model;
  });

  pi.on("tool_result", async (event, ctx) => {
    if (!state || event.isError) return;
    const d = (event.details ?? {}) as { sessionFile?: string; name?: string; agent?: string; error?: string };
    const input = event.input as { name?: string; agent?: string; sessionPath?: string };
    if (event.toolName === "subagent" && d.sessionFile && !d.error)
      onStart(state, { sessionFile: d.sessionFile, name: d.name ?? input.name ?? "agent", agent: d.agent ?? input.agent, now: Date.now() });
    else if (event.toolName === "subagent_resume" && input.sessionPath)
      onStart(state, { sessionFile: input.sessionPath, name: input.name ?? "resume", now: Date.now() });
    else return;
    save(ctx);
  });

  pi.on("message_end", async (event, ctx) => {
    const m = event.message as { role?: string; customType?: string; content?: unknown; details?: Record<string, any> };
    if (!state || m.role !== "custom" || m.customType !== "subagent_result") return;
    const content = typeof m.content === "string" ? m.content
      : Array.isArray(m.content) ? m.content.map((c: any) => c?.text ?? "").join("\n") : "";
    const d = m.details ?? {};
    onResult(state, { sessionFile: d.sessionFile, name: d.name, exitCode: d.error ? 1 : d.exitCode, content, now: Date.now() });
    save(ctx);
  });

  pi.on("session_shutdown", async () => { await stop(); });
}
